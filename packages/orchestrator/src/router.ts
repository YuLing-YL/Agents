import crypto from 'node:crypto';
import os from 'node:os';
import {
  computeEffectivePermissionTier,
  type AgentProfile,
  type Artifact,
  type ChatMember,
  type ChatSummary,
  type ForwardMessageRequest,
  type MemberActivityState,
  type Message,
  type MessageBlock,
  type SaveArtifactRequest,
  type SendMessageRequest,
  type ToolCallBlock,
  type UnifiedEvent,
} from '@weagent/shared';
import type { Repositories, SecretStore } from '@weagent/storage';
import { resolveAgentPluginsForSession } from '@weagent/plugin-host';
import type { AdapterRegistry } from '@weagent/adapters';
import { ApprovalGate } from './approval-gate.js';
import { extractFileChangesArtifact } from './artifact-extractor.js';
import { buildAgentPromptAndHistory } from './context-builder.js';
import { ExternalHandoffGate } from './external-handoff-gate.js';
import { ProjectWriteLock } from './worktree.js';

export type EventListener = (event: UnifiedEvent) => void;

interface ActiveRun {
  runId: string;
  chatId: string;
  agentProfileId: string;
  messageId: string;
  controller: AbortController;
}

export class ChatOrchestrator {
  private readonly listeners = new Set<EventListener>();
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly writeLock = new ProjectWriteLock();
  readonly approvalGate = new ApprovalGate();
  readonly externalHandoffGate = new ExternalHandoffGate();

  constructor(
    private readonly repos: Repositories,
    private readonly secretStore: SecretStore,
    private readonly adapters: AdapterRegistry,
    private readonly dataDir: string,
  ) {}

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

    // Resolve target members
    let targets: ChatMember[] = [];
    if (chat.type === 'direct') {
      if (chat.members.length > 0) {
        targets = [chat.members[0]];
      }
    } else {
      const explicitIds = new Set(input.mentionedAgentIds || []);
      const contentLower = input.content.toLowerCase();
      targets = chat.members.filter((m) => {
        if (explicitIds.has(m.agentProfileId)) return true;
        const name = m.profile?.name;
        if (!name) return false;
        return contentLower.includes(`@${name.toLowerCase()}`);
      });

      if (targets.length === 0) {
        const sysMsg = this.repos.messages.create({
          chatId,
          senderType: 'system',
          blocks: [
            {
              type: 'text',
              text: '群聊中请使用 `@成员名` 指定要响应的联系人（支持同时 @ 多个成员并行处理）。',
            },
          ],
          status: 'done',
        });
        this.emit({ type: 'message_created', chatId, message: sysMsg });
        const refreshed = this.repos.chats.getSummaryById(chatId);
        if (refreshed) this.emit({ type: 'chat_updated', chat: refreshed });
        return { userMessage, runIds: [] };
      }
    }

    const runIds: string[] = [];
    for (const member of targets) {
      if (!member.profile) continue;
      const runId = `run_${crypto.randomUUID().slice(0, 10)}`;
      runIds.push(runId);

      // Fire and execute concurrently; individual runs manage per-project write locking when mutating
      void this.executeAgentTurn({
        runId,
        chat,
        member,
        agentProfile: member.profile,
        userMessage,
        quotedArtifacts,
      });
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
    decision: 'approved' | 'rejected',
  ): Promise<boolean> {
    const res = this.approvalGate.resolveApproval(approvalId, decision);
    if (!res.found || !res.entry) return false;

    const msg = this.repos.messages.getById(res.entry.messageId);
    if (msg) {
      const updatedBlocks = msg.blocks.map((b) =>
        b.type === 'approval_card' && b.approvalId === approvalId
          ? { ...b, status: decision, resolvedAt: Date.now() }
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
      status: decision,
    });

    this.setMemberStatus(res.entry.chatId, res.entry.agentProfileId, 'running');
    return true;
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

  async abortRun(runId: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active) return false;
    active.controller.abort();
    this.approvalGate.abortByRunId(runId);
    this.externalHandoffGate.abortByRunId(runId);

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
    return runIds.length;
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

  private async executeAgentTurn(params: {
    runId: string;
    chat: ChatSummary;
    member: ChatMember;
    agentProfile: AgentProfile;
    userMessage: Message;
    quotedArtifacts: Artifact[];
  }): Promise<void> {
    const {
      runId,
      chat,
      member,
      agentProfile,
      userMessage,
      quotedArtifacts,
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

    this.activeRuns.set(runId, {
      runId,
      chatId: chat.id,
      agentProfileId: agentProfile.id,
      messageId: assistantMsg.id,
      controller,
    });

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

      // Acquire serial directory write lock if project-bound & agent has write capability
      if (freshChat.projectId && effectiveTier !== 'read_only') {
        releaseWriteLock = await this.writeLock.acquire(
          freshChat.projectId,
          controller.signal,
        );
      }

      const adapter = this.adapters.get(effectiveProfile.providerType);
      const chatMessages = this.repos.messages.listByChat(chat.id);

      const { prompt, history } = buildAgentPromptAndHistory({
        chat: freshChat,
        member: freshMember,
        agentProfile: effectiveProfile,
        userMessage,
        quotedArtifacts,
        chatMessages,
        isStatefulSession: adapter.isStatefulSession,
      });

      const resolvedPlugins = resolveAgentPluginsForSession({
        agentProfileId: effectiveProfile.id,
        chatId: chat.id,
        pluginsRepo: this.repos.plugins,
        chatMemberOverrides: freshMember.pluginOverrides,
        secretStore: this.secretStore,
        dataDir: this.dataDir,
      });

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
        requestApproval: (req) => {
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
            emit: (ev) => this.emit(ev),
          });
        },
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

      if (result.aborted || controller.signal.aborted) {
        for (const b of blocks) {
          if (b.type === 'approval_card' && b.status === 'pending') {
            b.status = 'aborted';
            b.resolvedAt = Date.now();
          }
          if (
            b.type === 'external_handoff_card' &&
            b.status === 'waiting_reply'
          ) {
            b.status = 'cancelled';
            b.resolvedAt = Date.now();
          }
        }
        flushPersist('aborted');
        this.emit({
          type: 'run_aborted',
          runId,
          chatId: chat.id,
          agentProfileId: agentProfile.id,
          messageId: assistantMsg.id,
        });
        this.setMemberStatus(chat.id, agentProfile.id, 'idle');
        return;
      }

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
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      const authRequired = Boolean(
        (err as { authRequired?: boolean })?.authRequired,
      );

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
    } finally {
      if (releaseWriteLock) releaseWriteLock();
      this.activeRuns.delete(runId);
      const updatedChat = this.repos.chats.getSummaryById(chat.id);
      if (updatedChat) {
        this.emit({ type: 'chat_updated', chat: updatedChat });
      }
    }
  }
}
