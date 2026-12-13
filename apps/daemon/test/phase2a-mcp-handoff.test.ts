import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAdapter } from '@weagent/adapters';
import { createDaemonServer, type DaemonServerInstance } from '../src/server.js';

const tempDirs: string[] = [];
const daemons: DaemonServerInstance[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  delete process.env.WEAGENT_DATA_DIR;
  for (const d of daemons.splice(0)) {
    await d.stop();
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function waitFor(
  fn: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition');
}

async function callMcp(
  url: string,
  method: string,
  params?: Record<string, unknown>,
  id: number | null = 1,
) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      ...(id !== null ? { id } : {}),
      method,
      params,
    }),
  });
  return {
    status: res.status,
    json: res.status === 202 ? null : ((await res.json()) as Record<string, any>),
  };
}

describe('Phase 2A: Built-in agent-hub-mcp & Structured HandoffGate E2E', () => {
  it('invokes live POST /mcp/agent-hub JSON-RPC tools and auto-handoffs with artifacts & HandoffCard', async () => {
    const dataDir = makeTempDir('weagent-p2a-auto-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const wbReceivedPrompts: string[] = [];
    let readArtifactResultText = '';
    let listedTools: string[] = [];

    const mockAgy: AgentAdapter = {
      providerType: 'antigravity',
      isStatefulSession: true,
      async runTurn(ctx) {
        const hub = ctx.resolvedPlugins.mcpServers.find(
          (s) => s.name === 'agent-hub',
        );
        expect(hub?.transport).toBe('http');
        expect(hub?.url).toContain('/mcp/agent-hub');

        const hubUrl = hub!.url!;

        // 1. initialize + tools/list
        const initRes = await callMcp(hubUrl, 'initialize', {
          protocolVersion: '2025-03-26',
        });
        expect(initRes.status).toBe(200);
        expect(initRes.json?.result?.serverInfo?.name).toBe('agent-hub-mcp');

        const listRes = await callMcp(hubUrl, 'tools/list', {}, 2);
        listedTools = (listRes.json?.result?.tools || []).map(
          (t: { name: string }) => t.name,
        );
        expect(listedTools).toContain('handoff_task');
        expect(listedTools).toContain('read_artifact');

        // 2. list_chat_members + list_project_artifacts + read_artifact
        const membersRes = await callMcp(
          hubUrl,
          'tools/call',
          { name: 'list_chat_members', arguments: {} },
          3,
        );
        const membersData = JSON.parse(
          membersRes.json!.result.content[0].text,
        ) as { members: Array<{ agentProfileId: string; name: string }> };
        const wbMember = membersData.members.find((m) =>
          m.name.includes('WorkBuddy'),
        );
        expect(wbMember).toBeTruthy();

        const artsRes = await callMcp(
          hubUrl,
          'tools/call',
          { name: 'list_project_artifacts', arguments: {} },
          4,
        );
        const artsData = JSON.parse(artsRes.json!.result.content[0].text) as {
          artifacts: Array<{ id: string; title: string }>;
        };
        expect(artsData.artifacts.length).toBeGreaterThan(0);

        const readArtRes = await callMcp(
          hubUrl,
          'tools/call',
          {
            name: 'read_artifact',
            arguments: { artifact_id: artsData.artifacts[0]!.id },
          },
          5,
        );
        readArtifactResultText = readArtRes.json!.result.content[0].text;

        // 3. post_message + structured handoff_task
        await callMcp(
          hubUrl,
          'tools/call',
          {
            name: 'post_message',
            arguments: { content: '架构方案已经写进项目产物，准备交接。' },
          },
          6,
        );

        await callMcp(
          hubUrl,
          'tools/call',
          {
            name: 'handoff_task',
            arguments: {
              to_agent_id: wbMember!.agentProfileId,
              summary: '已完成需求分析，请审查 API 契约',
              artifact_ids: [artsData.artifacts[0]!.id],
              next_prompt: '请根据架构设计产物检查接口字段',
            },
          },
          7,
        );

        const text = '已完成前置分析，通过 MCP 交接给 WorkBuddy。';
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: text,
        });
        return { externalSessionId: 'agy_p2a_1', finalText: text };
      },
      async disposeAll() {},
      async healthCheck() {
        return {
          providerType: 'antigravity',
          available: true,
          message: 'ok',
          defaultModels: [],
        };
      },
    };

    const mockWb: AgentAdapter = {
      providerType: 'workbuddy',
      isStatefulSession: true,
      async runTurn(ctx) {
        wbReceivedPrompts.push(ctx.prompt);
        const reply = '已收到交接指令与架构产物，接口契约检查通过！';
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: reply,
        });
        return { externalSessionId: 'wb_p2a_1', finalText: reply };
      },
      async disposeAll() {},
      async healthCheck() {
        return {
          providerType: 'workbuddy',
          available: true,
          message: 'ok',
          defaultModels: [],
        };
      },
    };

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { antigravity: mockAgy, workbuddy: mockWb },
      skipSeed: true,
    });
    daemons.push(daemon);
    const baseUrl = await daemon.start(0, '127.0.0.1');

    // Create Antigravity + WorkBuddy contacts
    const agyAgent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Antigravity',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'ask_high_risk',
        }),
      }).then((r) => r.json())
    ).agent;

    const wbAgent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'WorkBuddy CLI',
          providerType: 'workbuddy',
          modelId: 'auto',
          permissionTier: 'ask_high_risk',
        }),
      }).then((r) => r.json())
    ).agent;

    // Bind project + seed a project artifact
    const projectDir = makeTempDir('weagent-p2a-proj-');
    const projRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'MCP Hub Test Project', rootPath: projectDir }),
    });
    const { project } = (await projRes.json()) as { project: { id: string } };

    const groupRes = await fetch(`${baseUrl}/api/chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'group',
        title: 'MCP Handoff Group',
        projectId: project.id,
        memberAgentIds: [agyAgent.id, wbAgent.id],
      }),
    });
    const { chat } = (await groupRes.json()) as { chat: { id: string } };

    daemon.ctx.repos.artifacts.create({
      projectId: project.id,
      sourceChatId: chat.id,
      creatorAgentId: agyAgent.id,
      type: 'markdown_doc',
      title: 'API 架构设计稿',
      payload: {
        content: 'GET /api/handoffs returns all structured handoffs.',
      },
      visibility: 'project',
    });

    await fetch(`${baseUrl}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: '@Antigravity 请先分析然后交接',
        mentionedAgentIds: [agyAgent.id],
      }),
    });

    await waitFor(async () => {
      const msgRes = await fetch(`${baseUrl}/api/chats/${chat.id}/messages`);
      const { messages } = (await msgRes.json()) as {
        messages: Array<{
          status: string;
          blocks: Array<{ type: string; status?: string; text?: string }>;
        }>;
      };
      return (
        wbReceivedPrompts.length === 1 &&
        messages.some(
          (m) =>
            m.status === 'done' &&
            m.blocks.some((b) => b.text?.includes('接口契约检查通过')),
        ) &&
        messages.some((m) =>
          m.blocks.some(
            (b) => b.type === 'handoff_card' && b.status === 'completed',
          ),
        )
      );
    });

    expect(readArtifactResultText).toContain('GET /api/handoffs');
    expect(wbReceivedPrompts[0]).toContain('<handoff_instruction>');
    expect(wbReceivedPrompts[0]).toContain('请根据架构设计产物检查接口字段');
    expect(wbReceivedPrompts[0]).toContain('API 架构设计稿');

    const msgRes = await fetch(`${baseUrl}/api/chats/${chat.id}/messages`);
    const { messages } = (await msgRes.json()) as {
      messages: Array<{
        senderAgentId: string | null;
        blocks: Array<{ type: string; status?: string; text?: string }>;
      }>;
    };

    const agyMsg = messages.find(
      (m) =>
        m.senderAgentId === agyAgent.id &&
        m.blocks.some((b) => b.type === 'handoff_card'),
    );
    const handoffCard = agyMsg?.blocks.find((b) => b.type === 'handoff_card');
    expect(handoffCard).toBeTruthy();
    expect(handoffCard?.status).toBe('completed');

    const hubPostMsg = messages.find((m) =>
      m.blocks.some((b) => b.text?.includes('架构方案已经写进项目产物')),
    );
    expect(hubPostMsg).toBeTruthy();
  }, 15000);

  it('pauses on pending_approval HandoffCard, supports editedPrompt on approve, and blocks target when rejected', async () => {
    const dataDir = makeTempDir('weagent-p2a-gate-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const wbPrompts: string[] = [];

    const mockAgy: AgentAdapter = {
      providerType: 'antigravity',
      isStatefulSession: true,
      async runTurn(ctx) {
        const hub = ctx.resolvedPlugins.mcpServers.find(
          (s) => s.name === 'agent-hub',
        );
        const membersRes = await callMcp(
          hub!.url!,
          'tools/call',
          { name: 'list_chat_members', arguments: {} },
          1,
        );
        const membersData = JSON.parse(
          membersRes.json!.result.content[0].text,
        ) as { members: Array<{ agentProfileId: string; name: string }> };
        const wbMember = membersData.members.find((m) =>
          m.name.includes('WorkBuddy'),
        )!;

        await callMcp(
          hub!.url!,
          'tools/call',
          {
            name: 'handoff_task',
            arguments: {
              to_agent_id: wbMember.agentProfileId,
              summary: '初稿完成，等待用户确认交接给 WorkBuddy',
              next_prompt: '原始交接提示词',
            },
          },
          2,
        );

        const text = '我已完成初稿，等待审批后交接。';
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: text,
        });
        return { externalSessionId: 'agy_gate', finalText: text };
      },
      async disposeAll() {},
      async healthCheck() {
        return {
          providerType: 'antigravity',
          available: true,
          message: 'ok',
          defaultModels: [],
        };
      },
    };

    const mockWb: AgentAdapter = {
      providerType: 'workbuddy',
      isStatefulSession: true,
      async runTurn(ctx) {
        wbPrompts.push(ctx.prompt);
        const reply = '按用户修改后的交接指令执行完毕！';
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: reply,
        });
        return { externalSessionId: 'wb_gate', finalText: reply };
      },
      async disposeAll() {},
      async healthCheck() {
        return {
          providerType: 'workbuddy',
          available: true,
          message: 'ok',
          defaultModels: [],
        };
      },
    };

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { antigravity: mockAgy, workbuddy: mockWb },
      skipSeed: true,
    });
    daemons.push(daemon);
    const baseUrl = await daemon.start(0, '127.0.0.1');

    const agyAgent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Antigravity',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'ask_high_risk',
          handoffRequiresApproval: true,
        }),
      }).then((r) => r.json())
    ).agent;

    const wbAgent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'WorkBuddy CLI',
          providerType: 'workbuddy',
          modelId: 'auto',
          permissionTier: 'ask_high_risk',
        }),
      }).then((r) => r.json())
    ).agent;

    const groupRes = await fetch(`${baseUrl}/api/chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'group',
        title: 'Handoff Gate Approval Group',
        memberAgentIds: [agyAgent.id, wbAgent.id],
      }),
    });
    const { chat } = (await groupRes.json()) as { chat: { id: string } };

    // Case 1: Approve with editedPrompt
    await fetch(`${baseUrl}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: '@Antigravity 起草交接方案',
        mentionedAgentIds: [agyAgent.id],
      }),
    });

    let pendingId = '';
    await waitFor(async () => {
      const res = await fetch(`${baseUrl}/api/chats/${chat.id}/handoffs`);
      const { handoffs } = (await res.json()) as {
        handoffs: Array<{ id: string; status: string }>;
      };
      const pending = handoffs.find((h) => h.status === 'pending_approval');
      if (pending) {
        pendingId = pending.id;
        return true;
      }
      return false;
    });

    // Target agent must still be waiting before approval
    expect(wbPrompts.length).toBe(0);

    const approveRes = await fetch(`${baseUrl}/api/handoffs/${pendingId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        decision: 'approved',
        editedPrompt: '用户修改后的交接指令：只审核安全性',
      }),
    });
    expect(approveRes.status).toBe(200);

    await waitFor(() => wbPrompts.length === 1);
    expect(wbPrompts[0]).toContain('用户修改后的交接指令：只审核安全性');
    expect(wbPrompts[0]).not.toContain('原始交接提示词');

    await waitFor(async () => {
      const res = await fetch(`${baseUrl}/api/chats/${chat.id}/handoffs`);
      const { handoffs } = (await res.json()) as {
        handoffs: Array<{ id: string; status: string }>;
      };
      return handoffs.some((h) => h.id === pendingId && h.status === 'completed');
    });

    // Case 2: Reject second handoff -> WorkBuddy must not run again
    await fetch(`${baseUrl}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: '@Antigravity 第二次起草交接方案',
        mentionedAgentIds: [agyAgent.id],
      }),
    });

    let secondPendingId = '';
    await waitFor(async () => {
      const res = await fetch(`${baseUrl}/api/chats/${chat.id}/handoffs`);
      const { handoffs } = (await res.json()) as {
        handoffs: Array<{ id: string; status: string }>;
      };
      const pending = handoffs.find((h) => h.status === 'pending_approval');
      if (pending) {
        secondPendingId = pending.id;
        return true;
      }
      return false;
    });

    const rejectRes = await fetch(
      `${baseUrl}/api/handoffs/${secondPendingId}/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'rejected' }),
      },
    );
    expect(rejectRes.status).toBe(200);

    await waitFor(async () => {
      const res = await fetch(`${baseUrl}/api/chats/${chat.id}/handoffs`);
      const { handoffs } = (await res.json()) as {
        handoffs: Array<{ id: string; status: string }>;
      };
      return handoffs.some(
        (h) => h.id === secondPendingId && h.status === 'rejected',
      );
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(wbPrompts.length).toBe(1);
  }, 15000);
});
