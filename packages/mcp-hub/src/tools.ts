import { z } from 'zod';
import type { Artifact, ChatMember } from '@weagent/shared';

export interface AgentHubRequestContext {
  chatId: string;
  agentProfileId: string;
  runId?: string;
}

export interface ScheduleHandoffResult {
  accepted: boolean;
  handoffId?: string;
  toAgentId: string;
  toAgentName: string;
  requiresApproval: boolean;
  message: string;
}

export interface PostHubMessageResult {
  messageId: string;
  createdAt: number;
}

export interface AvailablePluginSummary {
  id: string;
  name: string;
  kind: 'skill' | 'mcp_server';
  description: string;
  mounted: boolean;
  sourceClient?: string;
}

export interface MountPluginResult {
  mounted: boolean;
  kind?: 'skill' | 'mcp_server';
  pluginId?: string;
  name?: string;
  content?: string;
  tools?: Array<{
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
  }>;
  status?: 'mounted' | 'rejected' | 'not_found' | 'disabled';
  message: string;
}

export interface CallMountedMcpToolResult {
  ok: boolean;
  contentText: string;
}

export interface AgentHubToolDeps {
  getChatMembers: (chatId: string) => ChatMember[];
  scheduleHandoff: (input: {
    chatId: string;
    fromAgentId: string;
    runId?: string;
    toAgentId: string;
    summary: string;
    artifactIds: string[];
    nextPrompt: string;
  }) => Promise<ScheduleHandoffResult> | ScheduleHandoffResult;
  postMessage: (input: {
    chatId: string;
    senderAgentId: string;
    content: string;
    artifactIds: string[];
  }) => Promise<PostHubMessageResult> | PostHubMessageResult;
  listProjectArtifacts: (
    chatId: string,
    limit?: number,
  ) => Promise<Artifact[]> | Artifact[];
  readArtifact: (
    chatId: string,
    artifactId: string,
  ) => Promise<Artifact | null> | Artifact | null;
  getChatType?: (chatId: string) => 'direct' | 'group';
  isSelfMountAllowed?: (agentProfileId: string) => boolean;
  listAvailablePlugins?: (input: {
    chatId: string;
    agentProfileId: string;
    query?: string;
    kind?: 'skill' | 'mcp_server';
  }) => Promise<AvailablePluginSummary[]> | AvailablePluginSummary[];
  mountPlugin?: (input: {
    chatId: string;
    agentProfileId: string;
    runId?: string;
    pluginIdOrName: string;
    reason?: string;
  }) => Promise<MountPluginResult>;
  callMountedMcpTool?: (input: {
    chatId: string;
    agentProfileId: string;
    runId?: string;
    pluginIdOrName: string;
    toolName: string;
    args: Record<string, unknown>;
  }) => Promise<CallMountedMcpToolResult>;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const AGENT_HUB_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'list_chat_members',
    description:
      '获取当前会话内所有成员联系人（ID、昵称、引擎、专长与权限等级），用于决定向谁交接任务。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'handoff_task',
    description:
      '在当前回合结束后，把阶段成果、引用产物和下一步指令正式结构化交接给群内指定目标成员执行。',
    inputSchema: {
      type: 'object',
      properties: {
        to_agent_id: {
          type: 'string',
          description:
            '目标成员的 agentProfileId（或精确成员昵称），可通过 list_chat_members 获取。',
        },
        summary: {
          type: 'string',
          description: '本阶段已完成工作的精简摘要（将展示在交接单卡片中）。',
        },
        artifact_ids: {
          type: 'array',
          items: { type: 'string' },
          description: '附带传递的项目产物 ID 列表（可选）。',
        },
        next_prompt: {
          type: 'string',
          description: '交接给目标成员的明确下一步执行指令。',
        },
      },
      required: ['to_agent_id', 'summary', 'next_prompt'],
    },
  },
  {
    name: 'post_message',
    description:
      '向当前群聊发送一条阶段性进展消息（适用于长任务中间汇报，不会提前结束当前回合）。',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: '要发送到群聊中的正文内容。',
        },
        artifact_ids: {
          type: 'array',
          items: { type: 'string' },
          description: '可选引用的项目产物 ID 列表。',
        },
      },
      required: ['content'],
    },
  },
  {
    name: 'list_project_artifacts',
    description:
      '列出当前项目（或当前会话）共享产物库中的近期产物卡片，便于引用跨对话结果。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: '最多返回条数，默认 20。',
        },
      },
    },
  },
  {
    name: 'read_artifact',
    description: '读取指定产物 ID 的完整文本内容或变更文件列表。',
    inputSchema: {
      type: 'object',
      properties: {
        artifact_id: {
          type: 'string',
          description: '产物 ID（可通过 list_project_artifacts 获取）。',
        },
      },
      required: ['artifact_id'],
    },
  },
];

export const SELF_MOUNT_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'list_available_plugins',
    description:
      '查询 WeAgent 插件库中可供你按需挂载的 Skill 技能包与 MCP 工具服务列表（含当前会话是否已挂载状态）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '可选关键字过滤（匹配名称或描述）。',
        },
        kind: {
          type: 'string',
          enum: ['skill', 'mcp_server'],
          description: '可选类型过滤：skill 或 mcp_server。',
        },
      },
    },
  },
  {
    name: 'mount_plugin',
    description:
      '按需为自己在当前会话挂载一个未启用的 Skill 或 MCP 插件。Skill 免审批并立即返回全文；MCP 插件会向用户发起确认，获批后返回可用工具列表并可立刻用 call_mounted_mcp_tool 调用。',
    inputSchema: {
      type: 'object',
      properties: {
        plugin_id: {
          type: 'string',
          description: '要挂载的插件 ID 或精确名称（可通过 list_available_plugins 查看）。',
        },
        reason: {
          type: 'string',
          description: '申请挂载的原因说明（展示给用户审批参考，MCP 挂载强烈建议填写）。',
        },
      },
      required: ['plugin_id'],
    },
  },
  {
    name: 'call_mounted_mcp_tool',
    description:
      '当你在本回合刚通过 mount_plugin 审批挂载了一个 MCP 插件后，可直接通过此工具在当前回合调用它的指定工具（无需等待下一轮对话）。',
    inputSchema: {
      type: 'object',
      properties: {
        plugin_id: {
          type: 'string',
          description: '已挂载的 MCP 插件 ID 或名称。',
        },
        tool_name: {
          type: 'string',
          description: '该 MCP 服务提供的工具名称（由 mount_plugin 返回）。',
        },
        arguments: {
          type: 'object',
          description: '传递给该工具的 JSON 参数对象。',
        },
      },
      required: ['plugin_id', 'tool_name'],
    },
  },
];

export function getToolDefinitionsForContext(
  ctx: AgentHubRequestContext,
  deps: AgentHubToolDeps,
): McpToolDefinition[] {
  const tools: McpToolDefinition[] = [];
  const chatType = deps.getChatType ? deps.getChatType(ctx.chatId) : 'group';
  if (chatType !== 'direct') {
    tools.push(...AGENT_HUB_TOOL_DEFINITIONS);
  }
  const allowSelfMount =
    Boolean(deps.mountPlugin) &&
    Boolean(deps.isSelfMountAllowed?.(ctx.agentProfileId));
  if (allowSelfMount) {
    tools.push(...SELF_MOUNT_TOOL_DEFINITIONS);
  }
  return tools;
}

const handoffSchema = z.object({
  to_agent_id: z.string().min(1),
  summary: z.string().min(1),
  artifact_ids: z.array(z.string()).optional(),
  next_prompt: z.string().min(1),
});

const postMessageSchema = z.object({
  content: z.string().min(1),
  artifact_ids: z.array(z.string()).optional(),
});

const listArtifactsSchema = z.object({
  limit: z.number().int().positive().max(100).optional(),
});

const readArtifactSchema = z.object({
  artifact_id: z.string().min(1),
});

const listPluginsSchema = z.object({
  query: z.string().optional(),
  kind: z.enum(['skill', 'mcp_server']).optional(),
});

const mountPluginSchema = z.object({
  plugin_id: z.string().min(1),
  reason: z.string().optional(),
});

const callMountedMcpToolSchema = z.object({
  plugin_id: z.string().min(1),
  tool_name: z.string().min(1),
  arguments: z.record(z.unknown()).optional(),
});

export async function executeAgentHubTool(
  ctx: AgentHubRequestContext,
  toolName: string,
  rawArgs: unknown,
  deps: AgentHubToolDeps,
): Promise<{ ok: boolean; data: unknown }> {
  switch (toolName) {
    case 'list_chat_members': {
      const members = deps.getChatMembers(ctx.chatId).map((m) => ({
        agentProfileId: m.agentProfileId,
        name: m.profile?.name || m.agentProfileId,
        kind: m.profile?.kind || 'agent',
        providerType: m.profile?.providerType,
        permissionTier: m.profile?.permissionTier,
        systemPrompt: m.profile?.systemPrompt?.slice(0, 200) || '',
        isSelf: m.agentProfileId === ctx.agentProfileId,
      }));
      return { ok: true, data: { members } };
    }

    case 'handoff_task': {
      const args = handoffSchema.parse(rawArgs || {});
      const result = await deps.scheduleHandoff({
        chatId: ctx.chatId,
        fromAgentId: ctx.agentProfileId,
        runId: ctx.runId,
        toAgentId: args.to_agent_id,
        summary: args.summary,
        artifactIds: args.artifact_ids || [],
        nextPrompt: args.next_prompt,
      });
      return { ok: result.accepted, data: result };
    }

    case 'post_message': {
      const args = postMessageSchema.parse(rawArgs || {});
      const res = await deps.postMessage({
        chatId: ctx.chatId,
        senderAgentId: ctx.agentProfileId,
        content: args.content,
        artifactIds: args.artifact_ids || [],
      });
      return { ok: true, data: res };
    }

    case 'list_project_artifacts': {
      const args = listArtifactsSchema.parse(rawArgs || {});
      const list = await deps.listProjectArtifacts(ctx.chatId, args.limit ?? 20);
      return {
        ok: true,
        data: {
          artifacts: list.map((a) => ({
            id: a.id,
            type: a.type,
            title: a.title,
            creatorName: a.creatorName,
            sourceChatTitle: a.sourceChatTitle,
            createdAt: a.createdAt,
          })),
        },
      };
    }

    case 'read_artifact': {
      const args = readArtifactSchema.parse(rawArgs || {});
      const art = await deps.readArtifact(ctx.chatId, args.artifact_id);
      if (!art) {
        return {
          ok: false,
          data: { error: `未找到产物或无权访问: ${args.artifact_id}` },
        };
      }
      return { ok: true, data: { artifact: art } };
    }

    case 'list_available_plugins': {
      if (!deps.isSelfMountAllowed?.(ctx.agentProfileId) || !deps.listAvailablePlugins) {
        return {
          ok: false,
          data: { error: '当前联系人未开启按需自主挂载插件权限。' },
        };
      }
      const args = listPluginsSchema.parse(rawArgs || {});
      const plugins = await deps.listAvailablePlugins({
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfileId,
        query: args.query,
        kind: args.kind,
      });
      return { ok: true, data: { plugins } };
    }

    case 'mount_plugin': {
      if (!deps.isSelfMountAllowed?.(ctx.agentProfileId) || !deps.mountPlugin) {
        return {
          ok: false,
          data: { error: '当前联系人已关闭「按需自主挂载插件」开关，无法自主挂载。' },
        };
      }
      const args = mountPluginSchema.parse(rawArgs || {});
      const res = await deps.mountPlugin({
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfileId,
        runId: ctx.runId,
        pluginIdOrName: args.plugin_id,
        reason: args.reason,
      });
      return { ok: res.mounted, data: res };
    }

    case 'call_mounted_mcp_tool': {
      if (!deps.isSelfMountAllowed?.(ctx.agentProfileId) || !deps.callMountedMcpTool) {
        return {
          ok: false,
          data: { error: '当前联系人未开启按需自主挂载/桥接调用 MCP 工具权限。' },
        };
      }
      const args = callMountedMcpToolSchema.parse(rawArgs || {});
      const outcome = await deps.callMountedMcpTool({
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfileId,
        runId: ctx.runId,
        pluginIdOrName: args.plugin_id,
        toolName: args.tool_name,
        args: args.arguments || {},
      });
      return {
        ok: outcome.ok,
        data: { output: outcome.contentText },
      };
    }

    default:
      return {
        ok: false,
        data: { error: `未知的 agent-hub 工具: ${toolName}` },
      };
  }
}
