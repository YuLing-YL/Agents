import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import {
  computeEffectivePermissionTier,
  type AgentProfile,
  type Artifact,
  type ChatMember,
  type ChatSummary,
  type ForwardMessageRequest,
  type HandoffStatus,
  type MemberActivityState,
  type Message,
  type MessageBlock,
  type PermissionTier,
  type PluginRecord,
  type PluginTrustPolicy,
  type ResolvedMcpServer,
  type SaveArtifactRequest,
  type SendMessageRequest,
  type ToolCallBlock,
  type UnifiedEvent,
} from '@weagent/shared';
import {
  McpClientPool,
  shouldRequirePluginApproval,
  type AgentHubToolDeps,
  type McpProxyDeps,
} from '@weagent/mcp-hub';
import type { Repositories, SecretStore } from '@weagent/storage';
import {
  parseSkillMarkdown,
  resolveAgentPluginsForSession,
} from '@weagent/plugin-host';
import type { AdapterRegistry, ApprovalRequestInput } from '@weagent/adapters';
import { ApprovalGate } from './approval-gate.js';
import { extractFileChangesArtifact } from './artifact-extractor.js';
import {
  buildAgentPromptAndHistory,
  CONTEXT_RESET_MARKER,
  type HandoffTurnContext,
} from './context-builder.js';
import { ExternalHandoffGate } from './external-handoff-gate.js';
import {
  detectReciprocalLoop,
  detectSequentialHandoff,
  findAutoHandoffTargets,
  findOrderedMentions,
} from './group-routing.js';
import { HandoffGate } from './handoff-gate.js';
import { ProjectWriteLock } from './worktree.js';

export type EventListener = (event: UnifiedEvent) => void;

interface ActiveRun {
  runId: string;
  pipelineId?: string;
  chatId: string;
  agentProfileId: string;
  messageId: string;
  controller: AbortController;
  effectiveTier?: PermissionTier;
  requestApproval?: (
    req: ApprovalRequestInput,
  ) => Promise<'approved' | 'rejected'>;
}

interface TurnExecutionOutcome {
  status: 'done' | 'aborted' | 'error';
  message: Message | null;
  finalText: string;
}

interface QueuedStructuredHandoff {
  toAgentId: string;
  summary: string;
  artifactIds: string[];
  nextPrompt: string;
}

interface PipelineStepHandoff extends HandoffTurnContext {
  fromAgentId: string;
  fromRunId: string;
  fromRequiresApproval: boolean;
  summary: string;
}

export class ChatOrchestrator {
  private readonly listeners = new Set<EventListener>();
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly abortedPipelines = new Set<string>();
  private readonly structuredHandoffsByRun = new Map<
    string,
    QueuedStructuredHandoff[]
  >();
  private readonly activeProxyUpstreams = new Map<
    string,
    { server: ResolvedMcpServer; effectiveTier: PermissionTier; runId: string }
  >();
  private readonly mcpClientPool = new McpClientPool();
  private readonly sessionApprovedPlugins = new Set<string>();
  private readonly lastCatalogHashBySession = new Map<string, string>();
  private readonly lastInterruptedAgentByChat = new Map<string, string>();
  private readonly pendingInterruptNoticeBySession = new Set<string>();
  private readonly writeLock = new ProjectWriteLock();
  private agentHubBaseUrl: string | null = null;
  readonly approvalGate = new ApprovalGate();
  readonly externalHandoffGate = new ExternalHandoffGate();
  readonly handoffGate = new HandoffGate();

  constructor(
    private readonly repos: Repositories,
    private readonly secretStore: SecretStore,
    private readonly adapters: AdapterRegistry,
    private readonly dataDir: string,
  ) {}

  setAgentHubBaseUrl(url: string): void {
    this.agentHubBaseUrl = url.replace(/\/+$/, '');
  }

  async dispose(): Promise<void> {
    await this.mcpClientPool.disposeAll();
  }

  getMcpProxyDeps(): McpProxyDeps {
    return {
      resolveUpstream: (ctx) => {
        const key = `${ctx.chatId}:${ctx.agentProfileId}:${ctx.pluginId}`;
        const entry = this.activeProxyUpstreams.get(key);
        if (!entry) return null;
        return {
          server: entry.server,
          effectiveTier: entry.effectiveTier,
        };
      },
      requestPluginApproval: async (input) => {
        if (
          this.sessionApprovedPlugins.has(
            `${input.chatId}:${input.agentProfileId}:${input.pluginId}`,
          )
        ) {
          return 'approved';
        }
        let active: ActiveRun | undefined = input.runId
          ? this.activeRuns.get(input.runId)
          : undefined;
        if (!active) {
          for (const run of this.activeRuns.values()) {
            if (
              run.chatId === input.chatId &&
              run.agentProfileId === input.agentProfileId
            ) {
              active = run;
              break;
            }
          }
        }
        if (!active?.requestApproval) {
          return 'rejected';
        }
        const decision = await active.requestApproval({
          title: `调用插件「${input.pluginName}」工具：${input.toolName}`,
          kind: 'mcp_tool',
          riskLevel: 'high',
          reason: '该 MCP 插件已配置为「每次询问审批（always_ask）」',
          input: {
            pluginId: input.pluginId,
            pluginName: input.pluginName,
            toolName: input.toolName,
            arguments: input.toolArgs,
          },
        });
        this.setMemberStatus(input.chatId, input.agentProfileId, 'running');
        return decision;
      },
    };
  }

  getMcpHubDeps(): AgentHubToolDeps {
    return {
      getChatMembers: (chatId) => this.repos.chats.getMembers(chatId),
      scheduleHandoff: (input) => {
        const members = this.repos.chats.getMembers(input.chatId);
        const target =
          members.find((m) => m.agentProfileId === input.toAgentId) ||
          members.find(
            (m) =>
              m.profile?.name?.toLowerCase() ===
              input.toAgentId.trim().toLowerCase(),
          );
        if (!target || !target.profile) {
          return {
            accepted: false,
            toAgentId: input.toAgentId,
            toAgentName: input.toAgentId,
            requiresApproval: false,
            message: `目标成员不存在于当前会话中: ${input.toAgentId}`,
          };
        }
        if (target.agentProfileId === input.fromAgentId) {
          return {
            accepted: false,
            toAgentId: target.agentProfileId,
            toAgentName: target.profile.name,
            requiresApproval: false,
            message: '不能将任务交接给自己',
          };
        }

        let targetRunId = input.runId;
        if (!targetRunId) {
          for (const run of this.activeRuns.values()) {
            if (
              run.chatId === input.chatId &&
              run.agentProfileId === input.fromAgentId
            ) {
              targetRunId = run.runId;
              break;
            }
          }
        }
        if (!targetRunId) {
          return {
            accepted: false,
            toAgentId: target.agentProfileId,
            toAgentName: target.profile.name,
            requiresApproval: false,
            message: '未找到正在执行的发送方回合，无法挂接结构化交接',
          };
        }

        const list = this.structuredHandoffsByRun.get(targetRunId) || [];
        list.push({
          toAgentId: target.agentProfileId,
          summary: input.summary,
          artifactIds: input.artifactIds,
          nextPrompt: input.nextPrompt,
        });
        this.structuredHandoffsByRun.set(targetRunId, list);

        const sender = members.find(
          (m) => m.agentProfileId === input.fromAgentId,
        )?.profile;
        return {
          accepted: true,
          toAgentId: target.agentProfileId,
          toAgentName: target.profile.name,
          requiresApproval: Boolean(sender?.handoffRequiresApproval),
          message: `已登记交接目标「${target.profile.name}」，本轮结束后立即执行交接流程。`,
        };
      },
      postMessage: (input) => {
        const chat = this.repos.chats.getSummaryById(input.chatId);
        const blocks: MessageBlock[] = [];
        for (const aid of input.artifactIds) {
          const art = this.repos.artifacts.getById(aid);
          if (art) {
            blocks.push({
              type: 'artifact_ref',
              artifactId: art.id,
              artifactType: art.type,
              title: art.title,
            });
          }
        }
        blocks.push({ type: 'text', text: input.content });

        const msg = this.repos.messages.create({
          chatId: input.chatId,
          senderType: 'agent',
          senderAgentId: input.senderAgentId,
          blocks,
          status: 'done',
        });
        this.repos.chats.touch(input.chatId);
        this.emit({ type: 'message_created', chatId: input.chatId, message: msg });
        if (chat) {
          const updated = this.repos.chats.getSummaryById(chat.id);
          if (updated) this.emit({ type: 'chat_updated', chat: updated });
        }
        return { messageId: msg.id, createdAt: msg.createdAt };
      },
      listProjectArtifacts: (chatId, limit = 20) => {
        const chat = this.repos.chats.getSummaryById(chatId);
        if (!chat) return [];
        const items = chat.projectId
          ? this.repos.artifacts.listByProject(chat.projectId)
          : this.repos.artifacts.listByChat(chatId);
        return items.slice(0, limit);
      },
      readArtifact: (chatId, artifactId) => {
        const chat = this.repos.chats.getSummaryById(chatId);
        const art = this.repos.artifacts.getById(artifactId);
        if (!chat || !art) return null;
        if (
          art.sourceChatId !== chatId &&
          (!chat.projectId || art.projectId !== chat.projectId)
        ) {
          return null;
        }
        return art;
      },
      getChatType: (chatId) =>
        this.repos.chats.getSummaryById(chatId)?.type || 'group',
      isSelfMountAllowed: (agentProfileId) => {
        const prof = this.repos.agents.getById(agentProfileId);
        return prof?.config.allowSelfMountPlugins !== false;
      },
      listAvailablePlugins: ({ chatId, agentProfileId, query, kind }) => {
        const mountedIds = this.getEffectiveMountedPluginIds(
          chatId,
          agentProfileId,
        );
        const q = query?.trim().toLowerCase();
        return this.repos.plugins
          .list()
          .filter(
            (p) =>
              p.enabled &&
              (p.kind === 'skill' || p.kind === 'mcp_server') &&
              (!kind || p.kind === kind) &&
              (!q ||
                p.name.toLowerCase().includes(q) ||
                (p.manifest.description || '').toLowerCase().includes(q)),
          )
          .map((p) => ({
            id: p.id,
            name: p.name,
            kind: p.kind as 'skill' | 'mcp_server',
            description: p.manifest.description || '',
            mounted: mountedIds.has(p.id),
            sourceClient: (
              p.manifest.metadata as { sourceClient?: string } | undefined
            )?.sourceClient,
          }));
      },
      mountPlugin: async ({
        chatId,
        agentProfileId,
        runId,
        pluginIdOrName,
        reason,
      }) => {
        const agent = this.repos.agents.getById(agentProfileId);
        if (agent?.config.allowSelfMountPlugins === false) {
          return {
            mounted: false,
            status: 'disabled',
            message: '当前联系人已关闭「按需自主挂载插件」权限。',
          };
        }

        const plugin = this.findEnabledMountablePlugin(pluginIdOrName);
        if (!plugin) {
          return {
            mounted: false,
            status: 'not_found',
            message: `插件库中未找到已启用的插件: ${pluginIdOrName}`,
          };
        }

        if (plugin.kind === 'skill' && plugin.manifest.skill) {
          this.persistChatMemberPluginMount(chatId, agentProfileId, plugin.id);
          const content = this.readPluginSkillBody(plugin);
          return {
            mounted: true,
            kind: 'skill',
            pluginId: plugin.id,
            name: plugin.name,
            content,
            status: 'mounted',
            message: `Skill「${plugin.name}」已免审批挂载至当前会话，可直接按下方规范执行。`,
          };
        }

        if (plugin.kind === 'mcp_server' && plugin.manifest.mcp) {
          const active = this.findActiveRun(chatId, agentProfileId, runId);
          if (!active?.requestApproval) {
            return {
              mounted: false,
              kind: 'mcp_server',
              pluginId: plugin.id,
              name: plugin.name,
              status: 'rejected',
              message: '未找到正在进行的会话回合，无法发起 MCP 挂载审批。',
            };
          }

          const decision = await active.requestApproval({
            title: `Agent 申请按需挂载 MCP 插件：${plugin.name}`,
            kind: 'plugin_mount',
            riskLevel: 'high',
            reason:
              reason?.trim() ||
              'Agent 在当前任务中判断需要调用此外部 MCP 工具服务（仅挂载于当前会话）',
            input: {
              pluginId: plugin.id,
              name: plugin.name,
              transport: plugin.manifest.mcp.transport,
              target:
                plugin.manifest.mcp.transport === 'http'
                  ? plugin.manifest.mcp.url
                  : `${plugin.manifest.mcp.command} ${(plugin.manifest.mcp.args || []).join(' ')}`.trim(),
            },
          });
          this.setMemberStatus(chatId, agentProfileId, 'running');

          if (decision === 'rejected') {
            return {
              mounted: false,
              kind: 'mcp_server',
              pluginId: plugin.id,
              name: plugin.name,
              status: 'rejected',
              message: `用户拒绝挂载 MCP 插件「${plugin.name}」。请勿继续尝试挂载该插件，请改用其他方案。`,
            };
          }

          this.persistChatMemberPluginMount(chatId, agentProfileId, plugin.id);
          const server = this.resolvePluginToMcpServer(plugin, 'inherit');
          if (!server) {
            return {
              mounted: true,
              kind: 'mcp_server',
              pluginId: plugin.id,
              name: plugin.name,
              tools: [],
              status: 'mounted',
              message: `MCP「${plugin.name}」已挂载到当前会话，但配置解析失败。`,
            };
          }

          const client = this.mcpClientPool.getOrCreate(
            `${chatId}:${agentProfileId}:${plugin.id}`,
            server,
          );
          try {
            const tools = await client.listTools(active.controller.signal);
            return {
              mounted: true,
              kind: 'mcp_server',
              pluginId: plugin.id,
              name: plugin.name,
              tools,
              status: 'mounted',
              message: `MCP「${plugin.name}」已获批并挂载到当前会话，共发现 ${tools.length} 个工具；可使用 call_mounted_mcp_tool 立即调用。`,
            };
          } catch (err) {
            return {
              mounted: true,
              kind: 'mcp_server',
              pluginId: plugin.id,
              name: plugin.name,
              tools: [],
              status: 'mounted',
              message: `MCP「${plugin.name}」已获批挂载，但拉取工具列表失败：${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }

        return {
          mounted: false,
          status: 'not_found',
          message: `不支持按需挂载的插件类型: ${plugin.kind}`,
        };
      },
      callMountedMcpTool: async ({
        chatId,
        agentProfileId,
        runId,
        pluginIdOrName,
        toolName,
        args,
      }) => {
        const plugin = this.findEnabledMountablePlugin(pluginIdOrName);
        if (!plugin || plugin.kind !== 'mcp_server') {
          return {
            ok: false,
            contentText: `未找到已启用的 MCP 插件: ${pluginIdOrName}`,
          };
        }
        const mountedIds = this.getEffectiveMountedPluginIds(
          chatId,
          agentProfileId,
        );
        if (!mountedIds.has(plugin.id)) {
          return {
            ok: false,
            contentText: `MCP 插件「${plugin.name}」尚未在当前会话挂载，请先调用 mount_plugin。`,
          };
        }

        const bindings = this.repos.plugins.listBindingsForAgent(agentProfileId);
        const policy: PluginTrustPolicy =
          bindings.find((b) => b.pluginId === plugin.id)?.trustPolicy ||
          'inherit';
        const server = this.resolvePluginToMcpServer(plugin, policy);
        if (!server) {
          return {
            ok: false,
            contentText: `MCP 插件「${plugin.name}」配置无效。`,
          };
        }

        const active = this.findActiveRun(chatId, agentProfileId, runId);
        const sessionAllowKey = `${chatId}:${agentProfileId}:${plugin.id}`;
        if (
          !this.sessionApprovedPlugins.has(sessionAllowKey) &&
          shouldRequirePluginApproval(server, active?.effectiveTier) &&
          active?.requestApproval
        ) {
          const decision = await active.requestApproval({
            title: `调用插件「${server.name}」工具：${toolName}`,
            kind: 'mcp_tool',
            riskLevel: 'high',
            reason: '该 MCP 插件已配置为「每次询问审批（always_ask）」',
            input: {
              pluginId: server.pluginId,
              pluginName: server.name,
              toolName,
              arguments: args,
            },
          });
          this.setMemberStatus(chatId, agentProfileId, 'running');
          if (decision === 'rejected') {
            return {
              ok: false,
              contentText: `用户拒绝了插件「${server.name}」的工具调用 (${toolName})`,
            };
          }
        }

        const client = this.mcpClientPool.getOrCreate(
          sessionAllowKey,
          server,
        );
        const outcome = await client.callTool(
          toolName,
          args,
          active?.controller.signal,
        );
        return {
          ok: !outcome.isError,
          contentText: outcome.contentText,
        };
      },
    };
  }

  private findActiveRun(
    chatId: string,
    agentProfileId: string,
    runId?: string,
  ): ActiveRun | undefined {
    if (runId) {
      const exact = this.activeRuns.get(runId);
      if (exact) return exact;
    }
    for (const run of this.activeRuns.values()) {
      if (run.chatId === chatId && run.agentProfileId === agentProfileId) {
        return run;
      }
    }
    return undefined;
  }

  private findEnabledMountablePlugin(idOrName: string): PluginRecord | null {
    const q = idOrName.trim();
    const byId = this.repos.plugins.getById(q);
    if (byId && byId.enabled) return byId;
    const lower = q.toLowerCase();
    return (
      this.repos.plugins
        .list()
        .find((p) => p.enabled && p.name.toLowerCase() === lower) || null
    );
  }

  private getEffectiveMountedPluginIds(
    chatId: string,
    agentProfileId: string,
  ): Set<string> {
    const set = new Set<string>();
    for (const b of this.repos.plugins.listBindingsForAgent(agentProfileId)) {
      if (b.enabled && b.plugin?.enabled) {
        set.add(b.pluginId);
      }
    }
    const member = this.repos.chats.getMember(chatId, agentProfileId);
    for (const d of member?.pluginOverrides.disabledPluginIds || []) {
      set.delete(d);
    }
    for (const e of member?.pluginOverrides.enabledPluginIds || []) {
      const p = this.repos.plugins.getById(e);
      if (p?.enabled) set.add(e);
    }
    return set;
  }

  private persistChatMemberPluginMount(
    chatId: string,
    agentProfileId: string,
    pluginId: string,
  ): void {
    const member = this.repos.chats.getMember(chatId, agentProfileId);
    if (!member) return;
    const enabled = new Set(member.pluginOverrides.enabledPluginIds || []);
    enabled.add(pluginId);
    const disabled = (member.pluginOverrides.disabledPluginIds || []).filter(
      (id) => id !== pluginId,
    );
    this.repos.chats.setMemberPluginOverrides(chatId, agentProfileId, {
      enabledPluginIds: Array.from(enabled),
      disabledPluginIds: disabled,
    });
    const updatedChat = this.repos.chats.getSummaryById(chatId);
    if (updatedChat) {
      this.emit({ type: 'chat_updated', chat: updatedChat });
    }
  }

  private readPluginSkillBody(plugin: PluginRecord): string {
    const skillMeta = plugin.manifest.skill;
    if (!skillMeta) return '';
    if (skillMeta.inlineContent) return skillMeta.inlineContent;
    if (skillMeta.entryFilePath && fs.existsSync(skillMeta.entryFilePath)) {
      try {
        const raw = fs.readFileSync(skillMeta.entryFilePath, 'utf8');
        return parseSkillMarkdown(raw, skillMeta.entryFilePath).body;
      } catch {
        return '';
      }
    }
    return '';
  }

  private resolvePluginToMcpServer(
    plugin: PluginRecord,
    trustPolicy: PluginTrustPolicy = 'inherit',
  ): ResolvedMcpServer | null {
    const mcp = plugin.manifest.mcp;
    if (!mcp) return null;
    const resolvedSecrets: Record<string, string> = {};
    for (const [k, ref] of Object.entries(plugin.secretRefs || {})) {
      const val = this.secretStore.get(ref);
      if (val !== null) resolvedSecrets[k] = val;
    }
    if (mcp.transport === 'stdio') {
      return {
        pluginId: plugin.id,
        name: plugin.name,
        trustPolicy,
        transport: 'stdio',
        command: mcp.command,
        args: mcp.args || [],
        env: { ...(mcp.env || {}), ...resolvedSecrets },
      };
    }
    return {
      pluginId: plugin.id,
      name: plugin.name,
      trustPolicy,
      transport: 'http',
      url: mcp.url,
      headers: { ...(mcp.headers || {}), ...resolvedSecrets },
    };
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: UnifiedEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  getActiveRunCount(): number {
    return this.activeRuns.size;
  }

  getActiveRunIdsByChat(): Record<string, string[]> {
    const byChat: Record<string, string[]> = {};
    for (const run of this.activeRuns.values()) {
      if (!byChat[run.chatId]) {
        byChat[run.chatId] = [];
      }
      byChat[run.chatId].push(run.runId);
    }
    return byChat;
  }

  async abortChatRuns(chatId: string): Promise<number> {
    const runIds = Array.from(this.activeRuns.values())
      .filter((r) => r.chatId === chatId)
      .map((r) => r.runId);
    await Promise.all(runIds.map((id) => this.abortRun(id)));

    const abortedHandoffs = this.handoffGate.abortByChatId(chatId);
    for (const h of abortedHandoffs) {
      if (h.pipelineId) {
        this.abortedPipelines.add(h.pipelineId);
      }
      this.repos.handoffs.updateStatusAndPrompt(h.handoffId, 'aborted');
      this.updateHandoffCardOnMessage(h.messageId, h.handoffId, 'aborted');
      this.emit({
        type: 'handoff_resolved',
        runId: h.runId,
        chatId: h.chatId,
        agentProfileId: h.fromAgentId,
        messageId: h.messageId,
        handoffId: h.handoffId,
        status: 'aborted',
      });
    }
    return runIds.length + abortedHandoffs.length;
  }

  private resolveImplicitGroupTarget(chat: ChatSummary): ChatMember | null {
    const interruptedId = this.lastInterruptedAgentByChat.get(chat.id);
    if (interruptedId) {
      const m = chat.members.find(
        (cm) => cm.agentProfileId === interruptedId && Boolean(cm.profile),
      );
      if (m) return m;
    }

    const messages = this.repos.messages.listByChat(chat.id);
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg.senderType === 'agent' && msg.senderAgentId) {
        const m = chat.members.find(
          (cm) =>
            cm.agentProfileId === msg.senderAgentId && Boolean(cm.profile),
        );
        if (m) return m;
      }
    }

    if (chat.orchestratorAgentId) {
      const host = chat.members.find(
        (cm) =>
          cm.agentProfileId === chat.orchestratorAgentId &&
          Boolean(cm.profile),
      );
      if (host) return host;
    }

    return null;
  }

  async resetChatContext(
    chatId: string,
  ): Promise<{ ok: boolean; systemMessage: Message }> {
    const chat = this.repos.chats.getSummaryById(chatId);
    if (!chat) {
      throw new Error(`会话不存在: ${chatId}`);
    }

    await this.abortChatRuns(chatId);
    this.lastInterruptedAgentByChat.delete(chatId);

    const sysMsg = this.repos.messages.create({
      chatId,
      senderType: 'system',
      blocks: [
        {
          type: 'text',
          text: `${CONTEXT_RESET_MARKER} 以下开始全新对话上下文，忽略此前的历史任务。`,
        },
      ],
      status: 'done',
    });
    this.emit({ type: 'message_created', chatId, message: sysMsg });

    for (const member of chat.members) {
      const key = `${chatId}:${member.agentProfileId}`;
      this.pendingInterruptNoticeBySession.delete(key);
      this.lastCatalogHashBySession.delete(key);
      if (member.profile) {
        try {
          const adapter = this.adapters.get(member.profile.providerType);
          await adapter.disposeSession?.(chatId, member.agentProfileId);
        } catch {
          // best-effort cleanup
        }
      }
      this.repos.chats.setMemberSessionId(chatId, member.agentProfileId, null);
      this.repos.chats.setMemberLastSeenMessageId(
        chatId,
        member.agentProfileId,
        sysMsg.id,
      );
    }

    const updatedChat = this.repos.chats.getSummaryById(chatId);
    if (updatedChat) {
      this.emit({ type: 'chat_updated', chat: updatedChat });
    }
    return { ok: true, systemMessage: sysMsg };
  }

  async sendUserMessage(
    chatId: string,
    input: SendMessageRequest,
  ): Promise<{ userMessage: Message; runIds: string[] }> {
    const chat = this.repos.chats.getSummaryById(chatId);
    if (!chat) {
      throw new Error(`会话不存在: ${chatId}`);
    }

    const quotedArtifactIds = Array.from(new Set(input.quotedArtifactIds || []));
    const quotedArtifacts: Artifact[] = quotedArtifactIds
      .map((id) => this.repos.artifacts.getById(id))
      .filter((a): a is Artifact => a !== null);

    const userBlocks: MessageBlock[] = [
      ...quotedArtifacts.map((a) => ({
        type: 'artifact_ref' as const,
        artifactId: a.id,
        artifactType: a.type,
        title: a.title,
      })),
      { type: 'text', text: input.content },
    ];

    const userMessage = this.repos.messages.create({
      chatId,
      senderType: 'user',
      replyToId: input.replyToId ?? null,
      blocks: userBlocks,
      status: 'done',
    });

    this.repos.chats.touch(chatId);
    this.emit({ type: 'message_created', chatId, message: userMessage });

    // Resolve target members & detect sequential handoff vs parallel dispatch
    const runIds: string[] = [];

    if (chat.type === 'direct') {
      const target = chat.members[0];
      if (target?.profile) {
        const runId = `run_${crypto.randomUUID().slice(0, 10)}`;
        runIds.push(runId);
        void this.executeAgentTurn({
          runId,
          chat,
          member: target,
          agentProfile: target.profile,
          userMessage,
          quotedArtifacts,
        });
      }
    } else {
      const orderedMentions = findOrderedMentions(
        input.content,
        chat.members,
        input.mentionedAgentIds,
      );

      if (orderedMentions.length === 0) {
        const implicitTarget = this.resolveImplicitGroupTarget(chat);
        if (implicitTarget?.profile) {
          this.lastInterruptedAgentByChat.delete(chatId);
          const runId = `run_${crypto.randomUUID().slice(0, 10)}`;
          runIds.push(runId);
          void this.runSingleAndAutoHandoff({
            runId,
            chat,
            member: implicitTarget,
            userMessage,
            quotedArtifacts,
            originalUserRequest: input.content,
            skipInitialBatchIds: new Set([implicitTarget.agentProfileId]),
          });
        } else {
          const sysMsg = this.repos.messages.create({
            chatId,
            senderType: 'system',
            blocks: [
              {
                type: 'text',
                text: '群聊中请先使用 `@成员名` 指定首位发言者（若已配置群主则默认由群主回答；之后不写 `@` 会自动延续当前对话对象）。',
              },
            ],
            status: 'done',
          });
          this.emit({ type: 'message_created', chatId, message: sysMsg });
          const refreshed = this.repos.chats.getSummaryById(chatId);
          if (refreshed) this.emit({ type: 'chat_updated', chat: refreshed });
          return { userMessage, runIds: [] };
        }
      } else {
        this.lastInterruptedAgentByChat.delete(chatId);
        const hasExplicitArrowOrSeq = detectSequentialHandoff(
          input.content,
          orderedMentions,
        );
        const reciprocal = detectReciprocalLoop(input.content, orderedMentions);
        const isParallelRequested =
          input.dispatchMode === 'parallel' &&
          !hasExplicitArrowOrSeq &&
          !reciprocal.enabled;

        if (!isParallelRequested) {
          const pipelineId = `pipe_${crypto.randomUUID().slice(0, 8)}`;
          const firstRunId = `run_${crypto.randomUUID().slice(0, 10)}`;
          runIds.push(firstRunId);
          const participants = orderedMentions.map((m) => m.member);
          const totalTurns = reciprocal.enabled
            ? Math.min(
                reciprocal.requestedTurns ?? Math.max(chat.maxHops, 4),
                Math.max(chat.maxHops, 2),
              )
            : undefined;

          void this.runSequentialPipeline({
            pipelineId,
            firstRunId,
            chat,
            userMessage,
            quotedArtifacts,
            queue: participants.map((member) => ({ member })),
            originalUserRequest: input.content,
            startingHopIndex: 0,
            reciprocalLoop:
              reciprocal.enabled && totalTurns
                ? { participants, totalTurns }
                : undefined,
          });
        } else {
          const batchIds = new Set(
            orderedMentions.map((m) => m.member.agentProfileId),
          );
          for (const { member } of orderedMentions) {
            if (!member.profile) continue;
            const runId = `run_${crypto.randomUUID().slice(0, 10)}`;
            runIds.push(runId);
            void this.runSingleAndAutoHandoff({
              runId,
              chat,
              member,
              userMessage,
              quotedArtifacts,
              originalUserRequest: input.content,
              skipInitialBatchIds: batchIds,
            });
          }
        }
      }
    }

    const updatedChat = this.repos.chats.getSummaryById(chatId);
    if (updatedChat) {
      this.emit({ type: 'chat_updated', chat: updatedChat });
    }

    return { userMessage, runIds };
  }

  async forwardMessage(
    sourceMessageId: string,
    input: ForwardMessageRequest,
  ): Promise<{
    targetChat: ChatSummary;
    quoteArtifact: Artifact;
    userMessage: Message;
    runIds: string[];
  }> {
    const sourceMsg = this.repos.messages.getById(sourceMessageId);
    if (!sourceMsg) {
      throw new Error(`源消息不存在: ${sourceMessageId}`);
    }
    const sourceChat = this.repos.chats.getSummaryById(sourceMsg.chatId);

    let targetChat: ChatSummary | null = null;
    if (input.targetChatId) {
      targetChat = this.repos.chats.getSummaryById(input.targetChatId);
    } else if (input.targetAgentProfileId) {
      const targetProjectId =
        input.targetProjectId !== undefined
          ? input.targetProjectId
          : sourceChat?.projectId ?? null;
      targetChat =
        this.repos.chats.findDirectChat(
          input.targetAgentProfileId,
          targetProjectId,
        ) ||
        this.repos.chats.create({
          type: 'direct',
          projectId: targetProjectId,
          memberAgentIds: [input.targetAgentProfileId],
        });
    }

    if (!targetChat) {
      throw new Error('请指定转发的目标对话或目标联系人');
    }

    const sourceText = sourceMsg.blocks
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n\n')
      .trim();

    const senderName =
      sourceMsg.senderType === 'user'
        ? '用户'
        : sourceChat?.members.find(
            (m) => m.agentProfileId === sourceMsg.senderAgentId,
          )?.profile?.name || 'Agent';

    const artifactProjectId =
      targetChat.projectId ?? sourceChat?.projectId ?? null;

    const quoteArtifact = this.repos.artifacts.create({
      projectId: artifactProjectId,
      sourceChatId: sourceMsg.chatId,
      creatorAgentId: sourceMsg.senderAgentId,
      type: 'quote',
      title: `来自 ${senderName} 的转发`,
      payload: {
        content: sourceText || '(空内容)',
        sourceMessageId: sourceMsg.id,
        sourceChatId: sourceMsg.chatId,
        sourceSenderName: senderName,
      },
      visibility: 'project',
    });

    this.emit({
      type: 'artifact_created',
      projectId: quoteArtifact.projectId,
      chatId: targetChat.id,
      artifact: quoteArtifact,
    });

    const promptText = input.extraPrompt?.trim()
      ? `${input.extraPrompt.trim()}\n\n请结合上方引用的转发内容处理。`
      : `请基于以下来自「${senderName}」的内容继续处理：\n\n${sourceText}`;

    const mentionedIds =
      targetChat.type === 'group' && input.targetAgentProfileId
        ? [input.targetAgentProfileId]
        : undefined;

    const finalPrompt =
      mentionedIds && targetChat.type === 'group'
        ? (() => {
            const targetName = targetChat.members.find(
              (m) => m.agentProfileId === input.targetAgentProfileId,
            )?.profile?.name;
            return targetName ? `@${targetName} ${promptText}` : promptText;
          })()
        : promptText;

    const sent = await this.sendUserMessage(targetChat.id, {
      content: finalPrompt,
      mentionedAgentIds: mentionedIds,
      quotedArtifactIds: [quoteArtifact.id],
    });

    const refreshedTarget =
      this.repos.chats.getSummaryById(targetChat.id) || targetChat;

    return {
      targetChat: refreshedTarget,
      quoteArtifact,
      userMessage: sent.userMessage,
      runIds: sent.runIds,
    };
  }

  saveMessageAsArtifact(
    messageId: string,
    input: SaveArtifactRequest,
  ): Artifact {
    const msg = this.repos.messages.getById(messageId);
    if (!msg) {
      throw new Error(`消息不存在: ${messageId}`);
    }
    const chat = this.repos.chats.getSummaryById(msg.chatId);
    const textContent = msg.blocks
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n\n')
      .trim();

    const senderName =
      msg.senderType === 'user'
        ? '用户'
        : chat?.members.find((m) => m.agentProfileId === msg.senderAgentId)
            ?.profile?.name || 'Agent';

    const artifact = this.repos.artifacts.create({
      projectId: chat?.projectId ?? null,
      sourceChatId: msg.chatId,
      creatorAgentId: msg.senderAgentId,
      type: input.type || 'markdown_doc',
      title:
        input.title?.trim() ||
        `${senderName} 的输出 (${new Date(msg.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })})`,
      payload: {
        content: textContent,
        sourceMessageId: msg.id,
        sourceChatId: msg.chatId,
        sourceSenderName: senderName,
      },
      visibility: input.visibility || 'project',
    });

    this.emit({
      type: 'artifact_created',
      projectId: artifact.projectId,
      chatId: msg.chatId,
      artifact,
    });
    return artifact;
  }

  async resolveApproval(
    approvalId: string,
    decision: 'approved' | 'approved_for_session' | 'rejected',
  ): Promise<{ ok: boolean; staleCleared?: boolean }> {
    const gateDecision: 'approved' | 'rejected' =
      decision === 'rejected' ? 'rejected' : 'approved';
    const res = this.approvalGate.resolveApproval(approvalId, gateDecision);
    if (!res.found || !res.entry) {
      const stale = this.repos.messages.settleApprovalBlockById(
        approvalId,
        'aborted',
      );
      if (stale) {
        this.emit({
          type: 'approval_resolved',
          runId: stale.runId || '',
          chatId: stale.chatId,
          agentProfileId: stale.agentProfileId || '',
          messageId: stale.messageId,
          approvalId,
          status: 'aborted',
        });
        return { ok: true, staleCleared: true };
      }
      return { ok: false };
    }

    if (decision === 'approved_for_session' && res.entry.pluginId) {
      this.sessionApprovedPlugins.add(
        `${res.entry.chatId}:${res.entry.agentProfileId}:${res.entry.pluginId}`,
      );
    }

    const msg = this.repos.messages.getById(res.entry.messageId);
    if (msg) {
      const updatedBlocks = msg.blocks.map((b) =>
        b.type === 'approval_card' && b.approvalId === approvalId
          ? { ...b, status: gateDecision, resolvedAt: Date.now() }
          : b,
      );
      this.repos.messages.updateBlocksAndStatus(msg.id, updatedBlocks);
    }

    this.emit({
      type: 'approval_resolved',
      runId: res.entry.runId,
      chatId: res.entry.chatId,
      agentProfileId: res.entry.agentProfileId,
      messageId: res.entry.messageId,
      approvalId,
      status: gateDecision,
    });

    this.setMemberStatus(res.entry.chatId, res.entry.agentProfileId, 'running');
    return { ok: true };
  }

  async resolveExternalHandoff(
    handoffId: string,
    input: {
      action: 'complete' | 'cancel';
      replyText?: string;
      saveAsArtifact?: boolean;
    },
  ): Promise<{ ok: boolean; artifact?: Artifact }> {
    const res = this.externalHandoffGate.resolveExternalHandoff(handoffId, {
      action: input.action,
      replyText: input.replyText,
    });
    if (!res.found || !res.entry) return { ok: false };

    const nextStatus = input.action === 'complete' ? 'completed' : 'cancelled';
    const msg = this.repos.messages.getById(res.entry.messageId);
    if (msg) {
      const updatedBlocks = msg.blocks.map((b) =>
        b.type === 'external_handoff_card' && b.handoffId === handoffId
          ? { ...b, status: nextStatus as 'completed' | 'cancelled', resolvedAt: Date.now() }
          : b,
      );
      this.repos.messages.updateBlocksAndStatus(msg.id, updatedBlocks);
    }

    this.emit({
      type: 'external_handoff_resolved',
      runId: res.entry.runId,
      chatId: res.entry.chatId,
      agentProfileId: res.entry.agentProfileId,
      messageId: res.entry.messageId,
      handoffId,
      status: nextStatus,
    });

    let artifact: Artifact | undefined;
    if (
      input.action === 'complete' &&
      input.saveAsArtifact &&
      input.replyText?.trim()
    ) {
      const chat = this.repos.chats.getSummaryById(res.entry.chatId);
      const agent = this.repos.agents.getById(res.entry.agentProfileId);
      artifact = this.repos.artifacts.create({
        projectId: chat?.projectId ?? null,
        sourceChatId: res.entry.chatId,
        creatorAgentId: res.entry.agentProfileId,
        type: 'markdown_doc',
        title: `${agent?.name || res.entry.appName} 回流结果`,
        payload: {
          content: input.replyText.trim(),
          sourceChatId: res.entry.chatId,
          sourceSenderName: agent?.name || res.entry.appName,
        },
        visibility: 'project',
      });
      this.emit({
        type: 'artifact_created',
        projectId: artifact.projectId,
        chatId: res.entry.chatId,
        artifact,
      });
    }

    this.setMemberStatus(res.entry.chatId, res.entry.agentProfileId, 'running');
    return { ok: true, artifact };
  }

  private updateHandoffCardOnMessage(
    messageId: string,
    handoffId: string,
    status: HandoffStatus,
    nextPrompt?: string,
  ): void {
    const msg = this.repos.messages.getById(messageId);
    if (!msg) return;
    const updatedBlocks = msg.blocks.map((b) =>
      b.type === 'handoff_card' && b.handoffId === handoffId
        ? {
            ...b,
            status,
            ...(nextPrompt !== undefined ? { nextPrompt } : {}),
            ...(status !== 'running' && status !== 'pending_approval'
              ? { resolvedAt: Date.now() }
              : {}),
          }
        : b,
    );
    this.repos.messages.updateBlocksAndStatus(msg.id, updatedBlocks);
  }

  async resolveHandoff(
    handoffId: string,
    decision: 'approved' | 'rejected',
    editedPrompt?: string,
  ): Promise<boolean> {
    const res = this.handoffGate.resolveHandoff(
      handoffId,
      decision,
      editedPrompt,
    );
    if (!res.found || !res.entry) return false;

    const nextStatus: HandoffStatus =
      decision === 'approved' ? 'running' : 'rejected';
    const cleanPrompt =
      editedPrompt !== undefined && editedPrompt.trim()
        ? editedPrompt.trim()
        : undefined;

    this.repos.handoffs.updateStatusAndPrompt(handoffId, nextStatus, cleanPrompt);
    this.updateHandoffCardOnMessage(
      res.entry.messageId,
      handoffId,
      nextStatus,
      cleanPrompt,
    );

    this.emit({
      type: 'handoff_resolved',
      runId: res.entry.runId,
      chatId: res.entry.chatId,
      agentProfileId: res.entry.fromAgentId,
      messageId: res.entry.messageId,
      handoffId,
      status: nextStatus,
      nextPrompt: cleanPrompt,
    });
    return true;
  }

  async abortRun(runId: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active) return false;
    this.lastInterruptedAgentByChat.set(active.chatId, active.agentProfileId);
    this.pendingInterruptNoticeBySession.add(
      `${active.chatId}:${active.agentProfileId}`,
    );
    if (active.pipelineId) {
      this.abortedPipelines.add(active.pipelineId);
      const abortedHandoffs = this.handoffGate.abortByPipelineId(
        active.pipelineId,
      );
      for (const h of abortedHandoffs) {
        this.repos.handoffs.updateStatusAndPrompt(h.handoffId, 'aborted');
        this.updateHandoffCardOnMessage(h.messageId, h.handoffId, 'aborted');
        this.emit({
          type: 'handoff_resolved',
          runId: h.runId,
          chatId: h.chatId,
          agentProfileId: h.fromAgentId,
          messageId: h.messageId,
          handoffId: h.handoffId,
          status: 'aborted',
        });
      }
    }
    active.controller.abort();
    this.approvalGate.abortByRunId(runId);
    this.externalHandoffGate.abortByRunId(runId);
    this.handoffGate.abortByRunId(runId);

    const member = this.repos.chats.getMember(
      active.chatId,
      active.agentProfileId,
    );
    if (member?.profile) {
      const adapter = this.adapters.get(member.profile.providerType);
      if (adapter.abort) {
        await adapter.abort(runId);
      }
    }
    return true;
  }

  async abortAll(): Promise<number> {
    const runIds = Array.from(this.activeRuns.keys());
    await Promise.all(runIds.map((id) => this.abortRun(id)));
    const abortedHandoffs = this.handoffGate.abortAll();
    for (const h of abortedHandoffs) {
      if (h.pipelineId) {
        this.abortedPipelines.add(h.pipelineId);
      }
      this.repos.handoffs.updateStatusAndPrompt(h.handoffId, 'aborted');
      this.updateHandoffCardOnMessage(h.messageId, h.handoffId, 'aborted');
      this.emit({
        type: 'handoff_resolved',
        runId: h.runId,
        chatId: h.chatId,
        agentProfileId: h.fromAgentId,
        messageId: h.messageId,
        handoffId: h.handoffId,
        status: 'aborted',
      });
    }
    return runIds.length + abortedHandoffs.length;
  }

  private setMemberStatus(
    chatId: string,
    agentProfileId: string,
    state: MemberActivityState,
  ): void {
    this.emit({
      type: 'member_status_changed',
      chatId,
      agentProfileId,
      state,
    });
  }

  private async runSingleAndAutoHandoff(params: {
    runId: string;
    chat: ChatSummary;
    member: ChatMember;
    userMessage: Message;
    quotedArtifacts: Artifact[];
    originalUserRequest: string;
    skipInitialBatchIds: Set<string>;
  }): Promise<void> {
    if (!params.member.profile) return;
    const pipelineId = `pipe_${crypto.randomUUID().slice(0, 8)}`;
    try {
      const outcome = await this.executeAgentTurn({
        runId: params.runId,
        pipelineId,
        chat: params.chat,
        member: params.member,
        agentProfile: params.member.profile,
        userMessage: params.userMessage,
        quotedArtifacts: params.quotedArtifacts,
      });

      if (this.abortedPipelines.has(pipelineId) || outcome.status !== 'done') {
        return;
      }

      const freshChat =
        this.repos.chats.getSummaryById(params.chat.id) || params.chat;
      const structuredList =
        this.structuredHandoffsByRun.get(params.runId) || [];
      this.structuredHandoffsByRun.delete(params.runId);

      const nextQueue: Array<{
        member: ChatMember;
        handoffFrom?: PipelineStepHandoff;
      }> = [];
      const senderName = params.member.profile.name;
      const senderApproval = Boolean(
        params.member.profile.handoffRequiresApproval,
      );

      if (structuredList.length > 0) {
        for (const item of structuredList) {
          const targetMember = freshChat.members.find(
            (m) => m.agentProfileId === item.toAgentId,
          );
          if (targetMember && !params.skipInitialBatchIds.has(item.toAgentId)) {
            nextQueue.push({
              member: targetMember,
              handoffFrom: {
                fromAgentId: params.member.agentProfileId,
                fromAgentName: senderName,
                fromRunId: params.runId,
                fromRequiresApproval: senderApproval,
                fromText: outcome.finalText,
                fromMessageId: outcome.message?.id,
                summary: item.summary,
                nextPrompt: item.nextPrompt,
                artifactIds: item.artifactIds,
                originalUserRequest: params.originalUserRequest,
              },
            });
          }
        }
      } else {
        const autoTargets = findAutoHandoffTargets(
          outcome.finalText,
          params.member.agentProfileId,
          freshChat.members,
        ).filter((t) => !params.skipInitialBatchIds.has(t.agentProfileId));

        for (const t of autoTargets) {
          nextQueue.push({
            member: t,
            handoffFrom: {
              fromAgentId: params.member.agentProfileId,
              fromAgentName: senderName,
              fromRunId: params.runId,
              fromRequiresApproval: senderApproval,
              fromText: outcome.finalText,
              fromMessageId: outcome.message?.id,
              summary:
                outcome.finalText.trim().slice(0, 120) || '自动 @提及 接力交接',
              artifactIds: [],
              originalUserRequest: params.originalUserRequest,
            },
          });
        }
      }

      if (nextQueue.length === 0) return;

      await this.runSequentialPipeline({
        pipelineId,
        firstRunId: '',
        chat: freshChat,
        userMessage: params.userMessage,
        quotedArtifacts: params.quotedArtifacts,
        queue: nextQueue,
        originalUserRequest: params.originalUserRequest,
        startingHopIndex: 1,
      });
    } finally {
      this.structuredHandoffsByRun.delete(params.runId);
      this.abortedPipelines.delete(pipelineId);
    }
  }

  private async runSequentialPipeline(params: {
    pipelineId: string;
    firstRunId: string;
    chat: ChatSummary;
    userMessage: Message;
    quotedArtifacts: Artifact[];
    queue: Array<{ member: ChatMember; handoffFrom?: PipelineStepHandoff }>;
    originalUserRequest: string;
    startingHopIndex: number;
    reciprocalLoop?: {
      participants: ChatMember[];
      totalTurns: number;
    };
  }): Promise<void> {
    const queue = [...params.queue];
    let hopIndex = params.startingHopIndex;
    let isFirst = Boolean(params.firstRunId);

    try {
      while (queue.length > 0) {
        if (this.abortedPipelines.has(params.pipelineId)) break;

        const current = queue.shift()!;
        hopIndex += 1;

        const freshChat =
          this.repos.chats.getSummaryById(params.chat.id) || params.chat;
        const freshMember =
          this.repos.chats.getMember(
            params.chat.id,
            current.member.agentProfileId,
          ) || current.member;
        if (!freshMember.profile) continue;

        if (hopIndex > 1 && hopIndex > freshChat.maxHops) {
          const sysMsg = this.repos.messages.create({
            chatId: freshChat.id,
            senderType: 'system',
            blocks: [
              {
                type: 'text',
                text: `已达到群聊最大自动接力轮次（${freshChat.maxHops} 轮），已自动暂停接力以防死循环。`,
              },
            ],
            status: 'done',
          });
          this.emit({
            type: 'message_created',
            chatId: freshChat.id,
            message: sysMsg,
          });
          break;
        }

        // Handoff gate + HandoffCard creation for every handoff transition (hopIndex >= 2)
        let activeHandoffId: string | null = null;
        if (current.handoffFrom && current.handoffFrom.fromMessageId) {
          const created = this.handoffGate.createAndAwaitHandoff({
            runId: current.handoffFrom.fromRunId,
            pipelineId: params.pipelineId,
            chatId: freshChat.id,
            fromAgentId: current.handoffFrom.fromAgentId,
            fromAgentName: current.handoffFrom.fromAgentName,
            toAgentId: freshMember.agentProfileId,
            toAgentName: freshMember.profile.name,
            messageId: current.handoffFrom.fromMessageId,
            hopIndex,
            summary: current.handoffFrom.summary,
            nextPrompt:
              current.handoffFrom.nextPrompt ||
              current.handoffFrom.originalUserRequest,
            artifactIds: current.handoffFrom.artifactIds || [],
            requiresApproval: current.handoffFrom.fromRequiresApproval,
            handoffsRepo: this.repos.handoffs,
            messagesRepo: this.repos.messages,
            emit: (ev) => this.emit(ev),
          });
          activeHandoffId = created.handoffId;

          if (created.decisionPromise) {
            const decision = await created.decisionPromise;
            if (
              decision.action === 'rejected' ||
              this.abortedPipelines.has(params.pipelineId)
            ) {
              break;
            }
            if (decision.editedPrompt?.trim()) {
              current.handoffFrom.nextPrompt = decision.editedPrompt.trim();
            }
          }
        }

        const runId = isFirst
          ? params.firstRunId
          : `run_${crypto.randomUUID().slice(0, 10)}`;
        isFirst = false;

        const nextTargetName = queue[0]?.member.profile?.name;
        const pipelineNextTargetNames = nextTargetName
          ? [nextTargetName]
          : undefined;

        const handoffArtifactIds = current.handoffFrom?.artifactIds || [];
        const extraArtifacts = handoffArtifactIds
          .map((aid) => this.repos.artifacts.getById(aid))
          .filter((a): a is Artifact => a !== null);

        const outcome = await this.executeAgentTurn({
          runId,
          pipelineId: params.pipelineId,
          chat: freshChat,
          member: freshMember,
          agentProfile: freshMember.profile,
          userMessage: params.userMessage,
          quotedArtifacts: params.quotedArtifacts,
          extraArtifacts,
          handoffContext: current.handoffFrom,
          pipelineNextTargetNames,
        });

        if (activeHandoffId && current.handoffFrom?.fromMessageId) {
          const finalHandoffStatus: HandoffStatus =
            outcome.status === 'done' ? 'completed' : 'aborted';
          this.repos.handoffs.updateStatusAndPrompt(
            activeHandoffId,
            finalHandoffStatus,
          );
          this.updateHandoffCardOnMessage(
            current.handoffFrom.fromMessageId,
            activeHandoffId,
            finalHandoffStatus,
          );
          this.emit({
            type: 'handoff_resolved',
            runId: current.handoffFrom.fromRunId,
            chatId: freshChat.id,
            agentProfileId: current.handoffFrom.fromAgentId,
            messageId: current.handoffFrom.fromMessageId,
            handoffId: activeHandoffId,
            status: finalHandoffStatus,
          });
        }

        if (
          this.abortedPipelines.has(params.pipelineId) ||
          outcome.status !== 'done'
        ) {
          this.structuredHandoffsByRun.delete(runId);
          break;
        }

        const latestChat =
          this.repos.chats.getSummaryById(params.chat.id) || freshChat;
        const structuredList = this.structuredHandoffsByRun.get(runId) || [];
        this.structuredHandoffsByRun.delete(runId);

        const senderRequiresApproval = Boolean(
          freshMember.profile.handoffRequiresApproval,
        );

        const effectiveTotalTurns = params.reciprocalLoop
          ? Math.min(
              params.reciprocalLoop.totalTurns,
              Math.max(latestChat.maxHops, 2),
            )
          : undefined;

        if (queue.length > 0) {
          // If the planned next target matches an explicit MCP handoff_task, enrich it with summary & artifacts
          const matchingStructured = structuredList.find(
            (s) => s.toAgentId === queue[0].member.agentProfileId,
          );
          const nextIdxAfterQueueHead = hopIndex + 1;
          const nextRoundTarget =
            params.reciprocalLoop &&
            effectiveTotalTurns &&
            nextIdxAfterQueueHead < effectiveTotalTurns
              ? params.reciprocalLoop.participants[
                  nextIdxAfterQueueHead % params.reciprocalLoop.participants.length
                ]?.profile?.name
              : undefined;
          queue[0].handoffFrom = {
            fromAgentId: freshMember.agentProfileId,
            fromAgentName: freshMember.profile.name,
            fromRunId: runId,
            fromRequiresApproval: senderRequiresApproval,
            fromText: outcome.finalText,
            fromMessageId: outcome.message?.id,
            summary:
              matchingStructured?.summary ||
              outcome.finalText.trim().slice(0, 120) ||
              '阶段输出已交接',
            nextPrompt: matchingStructured?.nextPrompt,
            artifactIds: matchingStructured?.artifactIds || [],
            originalUserRequest: params.originalUserRequest,
            ...(params.reciprocalLoop && effectiveTotalTurns
              ? {
                  roundInfo: {
                    currentTurn: hopIndex + 1,
                    totalTurns: effectiveTotalTurns,
                    nextTargetName: nextRoundTarget,
                  },
                }
              : {}),
          };
        } else if (structuredList.length > 0) {
          for (const item of structuredList) {
            const target = latestChat.members.find(
              (m) => m.agentProfileId === item.toAgentId,
            );
            if (!target) continue;
            queue.push({
              member: target,
              handoffFrom: {
                fromAgentId: freshMember.agentProfileId,
                fromAgentName: freshMember.profile.name,
                fromRunId: runId,
                fromRequiresApproval: senderRequiresApproval,
                fromText: outcome.finalText,
                fromMessageId: outcome.message?.id,
                summary: item.summary,
                nextPrompt: item.nextPrompt,
                artifactIds: item.artifactIds,
                originalUserRequest: params.originalUserRequest,
              },
            });
          }
        } else if (params.reciprocalLoop && effectiveTotalTurns) {
          if (hopIndex < effectiveTotalTurns) {
            const participants = params.reciprocalLoop.participants;
            const rawNext =
              participants[hopIndex % participants.length] || participants[0];
            const nextMember =
              latestChat.members.find(
                (m) => m.agentProfileId === rawNext.agentProfileId,
              ) || rawNext;
            if (nextMember && nextMember.agentProfileId !== freshMember.agentProfileId) {
              const afterNextName =
                hopIndex + 1 < effectiveTotalTurns
                  ? participants[(hopIndex + 1) % participants.length]?.profile
                      ?.name
                  : undefined;
              queue.push({
                member: nextMember,
                handoffFrom: {
                  fromAgentId: freshMember.agentProfileId,
                  fromAgentName: freshMember.profile.name,
                  fromRunId: runId,
                  fromRequiresApproval: senderRequiresApproval,
                  fromText: outcome.finalText,
                  fromMessageId: outcome.message?.id,
                  summary:
                    outcome.finalText.trim().slice(0, 120) ||
                    `第 ${hopIndex} 轮互答交接`,
                  artifactIds: [],
                  originalUserRequest: params.originalUserRequest,
                  roundInfo: {
                    currentTurn: hopIndex + 1,
                    totalTurns: effectiveTotalTurns,
                    nextTargetName: afterNextName,
                  },
                },
              });
            }
          } else {
            const doneMsg = this.repos.messages.create({
              chatId: latestChat.id,
              senderType: 'system',
              blocks: [
                {
                  type: 'text',
                  text: `多轮互答接力已完成（共 ${hopIndex} 轮）。如需继续，可直接回复或调整右侧「最大自动接力轮次」。`,
                },
              ],
              status: 'done',
            });
            this.emit({
              type: 'message_created',
              chatId: latestChat.id,
              message: doneMsg,
            });
          }
        } else {
          // Check if the finished agent explicitly @mentioned another member to auto-handoff
          const autoTargets = findAutoHandoffTargets(
            outcome.finalText,
            freshMember.agentProfileId,
            latestChat.members,
          );
          for (const target of autoTargets) {
            queue.push({
              member: target,
              handoffFrom: {
                fromAgentId: freshMember.agentProfileId,
                fromAgentName: freshMember.profile.name,
                fromRunId: runId,
                fromRequiresApproval: senderRequiresApproval,
                fromText: outcome.finalText,
                fromMessageId: outcome.message?.id,
                summary:
                  outcome.finalText.trim().slice(0, 120) ||
                  '自动 @提及 接力交接',
                artifactIds: [],
                originalUserRequest: params.originalUserRequest,
              },
            });
          }
        }
      }
    } finally {
      this.abortedPipelines.delete(params.pipelineId);
    }
  }

  private async executeAgentTurn(params: {
    runId: string;
    pipelineId?: string;
    chat: ChatSummary;
    member: ChatMember;
    agentProfile: AgentProfile;
    userMessage: Message;
    quotedArtifacts: Artifact[];
    extraArtifacts?: Artifact[];
    handoffContext?: HandoffTurnContext;
    pipelineNextTargetNames?: string[];
  }): Promise<TurnExecutionOutcome> {
    const {
      runId,
      pipelineId,
      chat,
      member,
      agentProfile,
      userMessage,
      quotedArtifacts,
      extraArtifacts,
      handoffContext,
      pipelineNextTargetNames,
    } = params;

    const controller = new AbortController();
    const assistantMsg = this.repos.messages.create({
      chatId: chat.id,
      senderType: 'agent',
      senderAgentId: agentProfile.id,
      replyToId: userMessage.id,
      runId,
      blocks: [],
      status: 'streaming',
    });

    const activeRunEntry: ActiveRun = {
      runId,
      pipelineId,
      chatId: chat.id,
      agentProfileId: agentProfile.id,
      messageId: assistantMsg.id,
      controller,
    };
    this.activeRuns.set(runId, activeRunEntry);

    this.emit({
      type: 'message_created',
      chatId: chat.id,
      message: assistantMsg,
    });
    this.emit({
      type: 'run_started',
      runId,
      chatId: chat.id,
      agentProfileId: agentProfile.id,
      messageId: assistantMsg.id,
    });
    this.setMemberStatus(chat.id, agentProfile.id, 'running');

    const blocks: MessageBlock[] = [];
    let persistTimer: NodeJS.Timeout | null = null;

    const schedulePersist = () => {
      if (persistTimer) return;
      persistTimer = setTimeout(() => {
        persistTimer = null;
        this.repos.messages.updateBlocksAndStatus(assistantMsg.id, blocks);
      }, 250);
    };

    const flushPersist = (status?: Message['status']) => {
      if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      return this.repos.messages.updateBlocksAndStatus(
        assistantMsg.id,
        blocks,
        status,
      );
    };

    const runRequestApproval = (req: ApprovalRequestInput) => {
      this.setMemberStatus(chat.id, agentProfile.id, 'waiting_approval');
      return this.approvalGate.requestApproval({
        runId,
        chatId: chat.id,
        agentProfileId: agentProfile.id,
        messageId: assistantMsg.id,
        req,
        onCreated: (card) => {
          blocks.push(card);
          flushPersist('streaming');
        },
        onTimeout: (meta) => {
          for (const b of blocks) {
            if (b.type === 'approval_card' && b.approvalId === meta.approvalId) {
              b.status = 'aborted';
              b.resolvedAt = Date.now();
            }
          }
          flushPersist('streaming');
          this.emit({
            type: 'approval_resolved',
            runId,
            chatId: chat.id,
            agentProfileId: agentProfile.id,
            messageId: assistantMsg.id,
            approvalId: meta.approvalId,
            status: 'aborted',
          });
          this.setMemberStatus(chat.id, agentProfile.id, 'running');
          const sysMsg = this.repos.messages.create({
            chatId: chat.id,
            senderType: 'system',
            blocks: [
              {
                type: 'text',
                text: `审批「${meta.title}」已超时自动拒绝并中止等待，已释放当前项目写锁。`,
              },
            ],
            status: 'done',
          });
          this.emit({
            type: 'message_created',
            chatId: chat.id,
            message: sysMsg,
          });
        },
        emit: (ev) => this.emit(ev),
      });
    };
    activeRunEntry.requestApproval = runRequestApproval;

    const appendDeltaBlock = (kind: 'text' | 'thinking', delta: string) => {
      const last = blocks[blocks.length - 1];
      if (last && last.type === kind) {
        last.text += delta;
      } else {
        blocks.push({ type: kind, text: delta });
      }
      schedulePersist();
    };

    let releaseWriteLock: (() => void) | null = null;

    try {
      const freshChat = this.repos.chats.getSummaryById(chat.id) || chat;
      const freshMember =
        this.repos.chats.getMember(chat.id, agentProfile.id) || member;
      const runtimeOverrides = freshMember.runtimeOverrides || {};
      const effectiveProfile: AgentProfile = {
        ...agentProfile,
        modelId: runtimeOverrides.modelId || agentProfile.modelId,
        config: {
          ...agentProfile.config,
          reasoningEffort:
            runtimeOverrides.reasoningEffort ??
            agentProfile.config.reasoningEffort,
        },
      };
      const effectiveTier = computeEffectivePermissionTier(
        effectiveProfile.permissionTier,
        freshChat.permissionCeiling,
      );
      activeRunEntry.effectiveTier = effectiveTier;

      // Acquire serial directory write lock if project-bound & agent has write capability
      if (freshChat.projectId && effectiveTier !== 'read_only') {
        releaseWriteLock = await this.writeLock.acquire(
          freshChat.projectId,
          controller.signal,
        );
      }

      const adapter = this.adapters.get(effectiveProfile.providerType);
      const chatMessages = this.repos.messages.listByChat(chat.id);

      const mergedArtifacts = [
        ...quotedArtifacts,
        ...(extraArtifacts || []).filter(
          (ea) => !quotedArtifacts.some((qa) => qa.id === ea.id),
        ),
      ];

      const resolvedPlugins = resolveAgentPluginsForSession({
        agentProfileId: effectiveProfile.id,
        chatId: chat.id,
        pluginsRepo: this.repos.plugins,
        chatMemberOverrides: freshMember.pluginOverrides,
        secretStore: this.secretStore,
        dataDir: this.dataDir,
      });

      const supportsAgentHubMcp =
        effectiveProfile.providerType !== 'desktop_bridge' &&
        effectiveProfile.providerType !== 'doubao_cli' &&
        !(
          effectiveProfile.providerType === 'gemini' &&
          effectiveProfile.config.authMode === 'cli'
        );

      const allowSelfMount =
        supportsAgentHubMcp &&
        effectiveProfile.config.allowSelfMountPlugins !== false;
      const mountedIds = new Set<string>([
        ...resolvedPlugins.mcpServers.map((s) => s.pluginId),
        ...resolvedPlugins.skills.map((s) => s.pluginId),
      ]);
      const allMountablePlugins = allowSelfMount
        ? this.repos.plugins
            .list()
            .filter(
              (p) =>
                p.enabled &&
                (p.kind === 'skill' || p.kind === 'mcp_server'),
            )
        : [];
      const rawCatalog = allMountablePlugins
        .filter((p) => !mountedIds.has(p.id))
        .map((p) => ({
          id: p.id,
          name: p.name,
          kind: p.kind as 'skill' | 'mcp_server',
          description: p.manifest.description,
        }));

      const catalogSessionKey = `${chat.id}:${effectiveProfile.id}`;
      const catalogHash = rawCatalog
        .map((c) => c.id)
        .sort()
        .join(',');
      const skipRepeatedCatalog =
        adapter.isStatefulSession &&
        Boolean(freshMember.externalSessionId) &&
        this.lastCatalogHashBySession.get(catalogSessionKey) === catalogHash;
      const selfMountCatalog = skipRepeatedCatalog ? [] : rawCatalog;
      this.lastCatalogHashBySession.set(catalogSessionKey, catalogHash);

      const sessionInterruptKey = `${chat.id}:${effectiveProfile.id}`;
      const hadPendingInterrupt =
        this.pendingInterruptNoticeBySession.delete(sessionInterruptKey);
      const lastOwnMsg = [...chatMessages]
        .reverse()
        .find(
          (m) =>
            m.id !== assistantMsg.id &&
            m.senderType === 'agent' &&
            m.senderAgentId === effectiveProfile.id,
        );
      const previousTurnAborted =
        hadPendingInterrupt || lastOwnMsg?.status === 'aborted';

      const { prompt, history } = buildAgentPromptAndHistory({
        chat: freshChat,
        member: freshMember,
        agentProfile: effectiveProfile,
        userMessage,
        quotedArtifacts: mergedArtifacts,
        chatMessages,
        isStatefulSession: adapter.isStatefulSession,
        excludeMessageId: assistantMsg.id,
        handoffContext,
        pipelineNextTargetNames,
        selfMountCatalog,
        previousTurnAborted,
      });

      const shouldInjectAgentHub =
        supportsAgentHubMcp &&
        Boolean(this.agentHubBaseUrl) &&
        (freshChat.type === 'group' ||
          (allowSelfMount && allMountablePlugins.length > 0));

      if (shouldInjectAgentHub && this.agentHubBaseUrl) {
        const hubUrl = new URL('/mcp/agent-hub', this.agentHubBaseUrl);
        hubUrl.searchParams.set('chatId', chat.id);
        hubUrl.searchParams.set('agentId', effectiveProfile.id);
        if (!adapter.isStatefulSession) {
          hubUrl.searchParams.set('runId', runId);
        }
        if (!resolvedPlugins.mcpServers.some((s) => s.name === 'agent-hub')) {
          resolvedPlugins.mcpServers.push({
            pluginId: 'builtin_agent_hub',
            name: 'agent-hub',
            trustPolicy: 'always_allow',
            transport: 'http',
            url: hubUrl.toString(),
          });
          resolvedPlugins.fingerprint = `${resolvedPlugins.fingerprint}_hub`;
        }
      }

      // Register external MCP upstreams & rewrite always_ask servers to Daemon Approval Proxy
      for (const s of resolvedPlugins.mcpServers) {
        if (s.pluginId === 'builtin_agent_hub') continue;
        this.activeProxyUpstreams.set(
          `${chat.id}:${effectiveProfile.id}:${s.pluginId}`,
          { server: s, effectiveTier, runId },
        );
      }
      if (this.agentHubBaseUrl) {
        resolvedPlugins.mcpServers = resolvedPlugins.mcpServers.map((s) => {
          if (
            s.pluginId === 'builtin_agent_hub' ||
            !shouldRequirePluginApproval(s, effectiveTier)
          ) {
            return s;
          }
          const proxyUrl = new URL(
            `/mcp/proxy/${encodeURIComponent(s.pluginId)}`,
            this.agentHubBaseUrl!,
          );
          proxyUrl.searchParams.set('chatId', chat.id);
          proxyUrl.searchParams.set('agentId', effectiveProfile.id);
          if (!adapter.isStatefulSession) {
            proxyUrl.searchParams.set('runId', runId);
          }
          return {
            pluginId: s.pluginId,
            name: s.name,
            trustPolicy: s.trustPolicy,
            transport: 'http',
            url: proxyUrl.toString(),
          };
        });
      }

      const cwd = freshChat.project?.rootPath || os.homedir();
      const apiKey = this.repos.agents.getApiKey(effectiveProfile.id);

      const result = await adapter.runTurn({
        runId,
        chatId: chat.id,
        messageId: assistantMsg.id,
        agentProfile: effectiveProfile,
        effectiveTier,
        cwd,
        externalSessionId: freshMember.externalSessionId,
        prompt,
        history,
        apiKey,
        resolvedPlugins,
        signal: controller.signal,
        emit: (event) => {
          if (event.type === 'session_bound') {
            this.repos.chats.setMemberSessionId(
              chat.id,
              agentProfile.id,
              event.externalSessionId,
            );
          } else if (event.type === 'text_delta') {
            appendDeltaBlock('text', event.delta);
          } else if (event.type === 'thinking_delta') {
            appendDeltaBlock('thinking', event.delta);
          } else if (event.type === 'tool_call_start') {
            blocks.push({ ...event.toolCall, type: 'tool_call' });
            schedulePersist();
          } else if (event.type === 'tool_call_update') {
            const idx = blocks.findIndex(
              (b) =>
                b.type === 'tool_call' && b.toolCallId === event.toolCallId,
            );
            if (idx !== -1) {
              const target = blocks[idx] as ToolCallBlock;
              target.status = event.status;
              if (event.title) target.title = event.title;
              if (event.output !== undefined) target.output = event.output;
              if (event.locations) target.locations = event.locations;
            }
            schedulePersist();
          } else if (event.type === 'tool_call_end') {
            const idx = blocks.findIndex(
              (b) =>
                b.type === 'tool_call' && b.toolCallId === event.toolCallId,
            );
            if (idx !== -1) {
              const target = blocks[idx] as ToolCallBlock;
              target.status = event.status;
              if (event.output !== undefined) target.output = event.output;
              if (event.locations) target.locations = event.locations;
            }
            schedulePersist();
          }
          this.emit(event);
        },
        requestApproval: runRequestApproval,
        requestExternalHandoff: (req) => {
          this.setMemberStatus(chat.id, agentProfile.id, 'waiting_approval');
          return this.externalHandoffGate.requestExternalHandoff({
            runId,
            chatId: chat.id,
            agentProfileId: agentProfile.id,
            messageId: assistantMsg.id,
            req,
            onCreated: (card) => {
              blocks.push(card);
              flushPersist('streaming');
            },
            emit: (ev) => this.emit(ev),
          });
        },
      });

      if (result.externalSessionId) {
        this.repos.chats.setMemberSessionId(
          chat.id,
          agentProfile.id,
          result.externalSessionId,
        );
      }

      const settlePendingCardsInTurn = () => {
        const now = Date.now();
        this.approvalGate.abortByRunId(runId);
        this.externalHandoffGate.abortByRunId(runId);
        for (const b of blocks) {
          if (b.type === 'approval_card' && b.status === 'pending') {
            b.status = 'aborted';
            b.resolvedAt = now;
            this.emit({
              type: 'approval_resolved',
              runId,
              chatId: chat.id,
              agentProfileId: agentProfile.id,
              messageId: assistantMsg.id,
              approvalId: b.approvalId,
              status: 'aborted',
            });
          }
          if (
            b.type === 'external_handoff_card' &&
            b.status === 'waiting_reply'
          ) {
            b.status = 'cancelled';
            b.resolvedAt = now;
          }
        }
      };

      if (result.aborted || controller.signal.aborted) {
        settlePendingCardsInTurn();
        flushPersist('aborted');
        this.lastInterruptedAgentByChat.set(chat.id, agentProfile.id);
        this.pendingInterruptNoticeBySession.add(
          `${chat.id}:${agentProfile.id}`,
        );
        this.repos.chats.setMemberLastSeenMessageId(
          chat.id,
          agentProfile.id,
          userMessage.id,
        );
        this.emit({
          type: 'run_aborted',
          runId,
          chatId: chat.id,
          agentProfileId: agentProfile.id,
          messageId: assistantMsg.id,
        });
        this.setMemberStatus(chat.id, agentProfile.id, 'idle');
        return {
          status: 'aborted',
          message: this.repos.messages.getById(assistantMsg.id),
          finalText: result.finalText,
        };
      }

      settlePendingCardsInTurn();

      // Extract auto file_list artifact if files were modified before marking message done
      const toolCalls = blocks.filter(
        (b): b is ToolCallBlock => b.type === 'tool_call',
      );
      const fileArtifact = extractFileChangesArtifact({
        chat: freshChat,
        agentProfile,
        toolCalls,
        artifactsRepo: this.repos.artifacts,
      });
      if (fileArtifact) {
        this.emit({
          type: 'artifact_created',
          projectId: fileArtifact.projectId,
          chatId: chat.id,
          artifact: fileArtifact,
        });
      }

      const finalMsg =
        flushPersist('done') || this.repos.messages.getById(assistantMsg.id)!;

      this.repos.chats.setMemberLastSeenMessageId(
        chat.id,
        agentProfile.id,
        finalMsg.id,
      );
      this.repos.chats.incrementUnread(chat.id);

      this.emit({
        type: 'message_completed',
        runId,
        chatId: chat.id,
        agentProfileId: agentProfile.id,
        message: finalMsg,
      });
      this.setMemberStatus(chat.id, agentProfile.id, 'idle');

      const extractedText =
        result.finalText ||
        blocks
          .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
          .map((b) => b.text)
          .join('');
      return {
        status: 'done',
        message: finalMsg,
        finalText: extractedText,
      };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      const authRequired = Boolean(
        (err as { authRequired?: boolean })?.authRequired,
      );

      this.approvalGate.abortByRunId(runId);
      this.externalHandoffGate.abortByRunId(runId);
      const errNow = Date.now();
      for (const b of blocks) {
        if (b.type === 'approval_card' && b.status === 'pending') {
          b.status = 'aborted';
          b.resolvedAt = errNow;
          this.emit({
            type: 'approval_resolved',
            runId,
            chatId: chat.id,
            agentProfileId: agentProfile.id,
            messageId: assistantMsg.id,
            approvalId: b.approvalId,
            status: 'aborted',
          });
        }
        if (
          b.type === 'external_handoff_card' &&
          b.status === 'waiting_reply'
        ) {
          b.status = 'cancelled';
          b.resolvedAt = errNow;
        }
      }

      blocks.push({ type: 'text', text: `\n\n[执行出错] ${errorMsg}` });
      flushPersist('error');

      this.emit({
        type: 'run_error',
        runId,
        chatId: chat.id,
        agentProfileId: agentProfile.id,
        messageId: assistantMsg.id,
        error: errorMsg,
        authRequired,
      });
      this.setMemberStatus(chat.id, agentProfile.id, 'error');
      return {
        status: 'error',
        message: this.repos.messages.getById(assistantMsg.id),
        finalText: '',
      };
    } finally {
      if (releaseWriteLock) releaseWriteLock();
      this.activeRuns.delete(runId);
      for (const [k, v] of this.activeProxyUpstreams.entries()) {
        if (v.runId === runId) {
          this.activeProxyUpstreams.delete(k);
        }
      }
      const updatedChat = this.repos.chats.getSummaryById(chat.id);
      if (updatedChat) {
        this.emit({ type: 'chat_updated', chat: updatedChat });
      }
    }
  }
}
