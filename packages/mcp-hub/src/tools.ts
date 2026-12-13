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

    default:
      return {
        ok: false,
        data: { error: `未知的 agent-hub 工具: ${toolName}` },
      };
  }
}
