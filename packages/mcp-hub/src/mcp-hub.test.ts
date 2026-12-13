import { describe, expect, it } from 'vitest';
import type { Artifact, ChatMember } from '@weagent/shared';
import { handleMcpJsonRpcRequest } from './server.js';
import type { AgentHubToolDeps } from './tools.js';

describe('@weagent/mcp-hub', () => {
  const members: ChatMember[] = [
    {
      chatId: 'chat_1',
      agentProfileId: 'agent_codex',
      externalSessionId: null,
      lastSeenMessageId: null,
      worktreePath: null,
      pluginOverrides: {},
      joinedAt: 1,
      profile: {
        id: 'agent_codex',
        name: 'Codex-开发',
        avatar: 'CX',
        kind: 'agent',
        providerType: 'codex',
        modelId: 'gpt-5-codex',
        systemPrompt: '负责实现功能',
        permissionTier: 'full_auto',
        handoffRequiresApproval: false,
        config: {},
        createdAt: 1,
      },
    },
    {
      chatId: 'chat_1',
      agentProfileId: 'agent_agy',
      externalSessionId: null,
      lastSeenMessageId: null,
      worktreePath: null,
      pluginOverrides: {},
      joinedAt: 2,
      profile: {
        id: 'agent_agy',
        name: 'Antigravity-审查',
        avatar: 'AG',
        kind: 'agent',
        providerType: 'antigravity',
        modelId: 'gemini-4-neon',
        systemPrompt: '负责代码审查',
        permissionTier: 'ask_all_writes',
        handoffRequiresApproval: true,
        config: {},
        createdAt: 2,
      },
    },
  ];

  const sampleArtifact: Artifact = {
    id: 'art_1',
    projectId: 'proj_1',
    sourceChatId: 'chat_0',
    creatorAgentId: 'agent_codex',
    type: 'markdown_doc',
    title: '架构设计说明',
    payload: { content: '详细设计文档' },
    visibility: 'project',
    createdAt: 100,
    creatorName: 'Codex-开发',
    sourceChatTitle: '需求讨论',
  };

  it('handles initialize, tools/list, and all 5 agent-hub tool calls', async () => {
    const scheduled: unknown[] = [];
    const posted: unknown[] = [];

    const deps: AgentHubToolDeps = {
      getChatMembers: () => members,
      scheduleHandoff: (input) => {
        scheduled.push(input);
        return {
          accepted: true,
          toAgentId: input.toAgentId,
          toAgentName: 'Antigravity-审查',
          requiresApproval: false,
          message: '已排入交接队列',
        };
      },
      postMessage: (input) => {
        posted.push(input);
        return { messageId: 'msg_posted', createdAt: 123 };
      },
      listProjectArtifacts: () => [sampleArtifact],
      readArtifact: (_chatId, artifactId) =>
        artifactId === 'art_1' ? sampleArtifact : null,
    };

    const ctx = {
      chatId: 'chat_1',
      agentProfileId: 'agent_codex',
      runId: 'run_1',
    };

    const initRes = await handleMcpJsonRpcRequest(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      ctx,
      deps,
    );
    expect(initRes.statusCode).toBe(200);
    expect((initRes.body?.result as { serverInfo: { name: string } }).serverInfo.name).toBe(
      'agent-hub-mcp',
    );

    const listRes = await handleMcpJsonRpcRequest(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      ctx,
      deps,
    );
    const tools = (listRes.body?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual([
      'list_chat_members',
      'handoff_task',
      'post_message',
      'list_project_artifacts',
      'read_artifact',
    ]);

    const membersRes = await handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'list_chat_members', arguments: {} },
      },
      ctx,
      deps,
    );
    const membersPayload = JSON.parse(
      (membersRes.body?.result as { content: Array<{ text: string }> }).content[0].text,
    );
    expect(membersPayload.members).toHaveLength(2);
    expect(membersPayload.members[0].isSelf).toBe(true);

    const artRes = await handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'read_artifact', arguments: { artifact_id: 'art_1' } },
      },
      ctx,
      deps,
    );
    const artPayload = JSON.parse(
      (artRes.body?.result as { content: Array<{ text: string }> }).content[0].text,
    );
    expect(artPayload.artifact.payload.content).toBe('详细设计文档');

    await handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'post_message',
          arguments: { content: '代码已编写完成，准备交接审查', artifact_ids: ['art_1'] },
        },
      },
      ctx,
      deps,
    );
    expect(posted).toHaveLength(1);

    await handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'handoff_task',
          arguments: {
            to_agent_id: 'agent_agy',
            summary: '已完成核心实现',
            artifact_ids: ['art_1'],
            next_prompt: '请审查代码并运行测试',
          },
        },
      },
      ctx,
      deps,
    );
    expect(scheduled).toHaveLength(1);
  });
});
