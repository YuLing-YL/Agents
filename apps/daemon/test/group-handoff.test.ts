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

describe('Group Chat Sequential Handoff & Context Passing E2E', () => {
  it('runs sequential @A ... @B strictly in mention order, passes exact A output to B, and avoids double-triggering', async () => {
    const dataDir = makeTempDir('weagent-grp-seq-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const timeline: string[] = [];
    const promptsReceived: Array<{ provider: string; prompt: string }> = [];
    let wbCallCount = 0;

    const mockAgy: AgentAdapter = {
      providerType: 'antigravity',
      isStatefulSession: true,
      async runTurn(ctx) {
        timeline.push('agy:start');
        promptsReceived.push({ provider: 'antigravity', prompt: ctx.prompt });
        await new Promise((r) => setTimeout(r, 40));
        const riddle =
          '@WorkBuddy CLI 来接招！请猜一个谜语：我有城市却没有房子，有山脉却没有树木，请问我是什么？';
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: riddle,
        });
        timeline.push('agy:end');
        return { externalSessionId: 'agy_sess_1', finalText: riddle };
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
        wbCallCount += 1;
        timeline.push('wb:start');
        promptsReceived.push({ provider: 'workbuddy', prompt: ctx.prompt });
        const answer = '谜底是：地图！';
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: answer,
        });
        timeline.push('wb:end');
        return { externalSessionId: 'wb_sess_1', finalText: answer };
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
    const addr = await daemon.start(0, '127.0.0.1');

    // Create WorkBuddy BEFORE Antigravity so member join order is [wb, agy]
    const wbAgent = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'WorkBuddy CLI',
          providerType: 'workbuddy',
          modelId: 'auto',
          permissionTier: 'ask_high_risk',
        }),
      }).then((r) => r.json())
    ).agent;

    const agyAgent = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Antigravity',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'ask_high_risk',
        }),
      }).then((r) => r.json())
    ).agent;

    const chat = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'group',
          title: '谜语接力群',
          memberAgentIds: [wbAgent.id, agyAgent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: '@Antigravity 出个谜语然后发给@WorkBuddy CLI 让他回答',
        mentionedAgentIds: [wbAgent.id, agyAgent.id],
      }),
    });

    await waitFor(async () => {
      const msgs = (
        await fetch(`${addr}/api/chats/${chat.id}/messages`).then((r) =>
          r.json(),
        )
      ).messages;
      return (
        msgs.length === 3 &&
        msgs.every((m: { status: string }) => m.status === 'done')
      );
    });

    // Give a short tick to ensure no accidental duplicate second WorkBuddy turn starts
    await new Promise((r) => setTimeout(r, 80));

    // 1. Strict sequential order: Antigravity finishes BEFORE WorkBuddy starts
    expect(timeline).toEqual(['agy:start', 'agy:end', 'wb:start', 'wb:end']);
    expect(wbCallCount).toBe(1);

    // 2. Message list order matches execution order: [User, Antigravity, WorkBuddy CLI]
    const msgs = (
      await fetch(`${addr}/api/chats/${chat.id}/messages`).then((r) => r.json())
    ).messages;
    expect(msgs.map((m: { senderAgentId: string | null }) => m.senderAgentId)).toEqual([
      null,
      agyAgent.id,
      wbAgent.id,
    ]);

    // 3. WorkBuddy received Antigravity's exact map riddle
    const wbPrompt = promptsReceived.find((p) => p.provider === 'workbuddy')?.prompt || '';
    expect(wbPrompt).toContain('我有城市却没有房子');
    expect(wbPrompt).toContain('<group_chat_rules>');
  }, 15000);

  it('auto-handoffs when Agent A mentions Agent B and stops at maxHops loop limit', async () => {
    const dataDir = makeTempDir('weagent-grp-hops-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    let agyCount = 0;
    let wbCount = 0;

    const mockAgy: AgentAdapter = {
      providerType: 'antigravity',
      isStatefulSession: true,
      async runTurn(ctx) {
        agyCount += 1;
        const reply = `第${agyCount}棒完成，交给 @WorkBuddy CLI 处理`;
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: reply,
        });
        return { externalSessionId: 's1', finalText: reply };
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
        wbCount += 1;
        const reply = `WB第${wbCount}棒反馈给 @Antigravity 继续`;
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: reply,
        });
        return { externalSessionId: 's2', finalText: reply };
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
    const addr = await daemon.start(0, '127.0.0.1');

    const agyAgent = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Antigravity',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'read_only',
        }),
      }).then((r) => r.json())
    ).agent;

    const wbAgent = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'WorkBuddy CLI',
          providerType: 'workbuddy',
          modelId: 'auto',
          permissionTier: 'read_only',
        }),
      }).then((r) => r.json())
    ).agent;

    const chat = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'group',
          title: '循环保护群',
          memberAgentIds: [agyAgent.id, wbAgent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    // Lower maxHops to 3 so we verify clean pause without spinning forever
    await fetch(`${addr}/api/chats/${chat.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ maxHops: 3 }),
    });

    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '@Antigravity 开始乒乓协作' }),
    });

    await waitFor(async () => {
      const msgs = (
        await fetch(`${addr}/api/chats/${chat.id}/messages`).then((r) =>
          r.json(),
        )
      ).messages;
      return msgs.some(
        (m: { senderType: string; blocks: Array<{ text?: string }> }) =>
          m.senderType === 'system' &&
          JSON.stringify(m.blocks).includes('最大自动接力轮次'),
      );
    });

    // Total turns = 3 (agy -> wb -> agy), then stopped by maxHops=3
    expect(agyCount + wbCount).toBe(3);
  }, 15000);

  it('supports adding, creating, and removing group members after chat creation while guarding last member', async () => {
    const dataDir = makeTempDir('weagent-grp-members-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const daemon = await createDaemonServer({
      dataDir,
      skipSeed: true,
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    const a1 = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Member-1',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'ask_high_risk',
        }),
      }).then((r) => r.json())
    ).agent;

    const a2 = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Member-2',
          providerType: 'doubao_cli',
          modelId: 'seed-lite-7b',
          permissionTier: 'ask_high_risk',
        }),
      }).then((r) => r.json())
    ).agent;

    const chat = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'group',
          title: '动态成员管理群',
          memberAgentIds: [a1.id, a2.id],
        }),
      }).then((r) => r.json())
    ).chat;
    expect(chat.members).toHaveLength(2);

    // Create a brand new 3rd agent inline & add to existing group chat
    const a3 = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Member-3-New',
          providerType: 'workbuddy',
          modelId: 'auto',
          permissionTier: 'full_auto',
        }),
      }).then((r) => r.json())
    ).agent;

    const addRes = await fetch(`${addr}/api/chats/${chat.id}/members`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentProfileId: a3.id }),
    });
    expect(addRes.status).toBe(200);
    const afterAdd = (await addRes.json()) as {
      chat: { members: Array<{ agentProfileId: string }> };
    };
    expect(afterAdd.chat.members.map((m) => m.agentProfileId)).toEqual([
      a1.id,
      a2.id,
      a3.id,
    ]);

    // Remove Member-2 and Member-3
    const rm2 = await fetch(`${addr}/api/chats/${chat.id}/members/${a2.id}`, {
      method: 'DELETE',
    });
    expect(rm2.status).toBe(200);
    const rm3 = await fetch(`${addr}/api/chats/${chat.id}/members/${a3.id}`, {
      method: 'DELETE',
    });
    expect(rm3.status).toBe(200);
    const afterRm = (await rm3.json()) as {
      chat: { members: Array<{ agentProfileId: string }> };
    };
    expect(afterRm.chat.members.map((m) => m.agentProfileId)).toEqual([a1.id]);

    // Deleting the last remaining member must fail with 400
    const rmLast = await fetch(`${addr}/api/chats/${chat.id}/members/${a1.id}`, {
      method: 'DELETE',
    });
    expect(rmLast.status).toBe(400);
  });

  it('clears member externalSessionId when chat switches bound projectId', async () => {
    const dataDir = makeTempDir('weagent-grp-proj-switch-');
    const projDir = makeTempDir('weagent-proj-root-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const daemon = await createDaemonServer({
      dataDir,
      skipSeed: true,
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    const proj = (
      await fetch(`${addr}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'P1', rootPath: projDir }),
      }).then((r) => r.json())
    ).project;

    const agent = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'WB',
          providerType: 'workbuddy',
          modelId: 'auto',
          permissionTier: 'ask_high_risk',
        }),
      }).then((r) => r.json())
    ).agent;

    const chat = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'group',
          title: '项目切换测试群',
          memberAgentIds: [agent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    daemon.ctx.repos.chats.setMemberSessionId(chat.id, agent.id, 'old-wb-sess-1');
    expect(
      daemon.ctx.repos.chats.getMember(chat.id, agent.id)?.externalSessionId,
    ).toBe('old-wb-sess-1');

    const patchRes = await fetch(`${addr}/api/chats/${chat.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: proj.id }),
    });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as {
      chat: { projectId: string | null; members: Array<{ externalSessionId: string | null }> };
    };
    expect(updated.chat.projectId).toBe(proj.id);
    expect(updated.chat.members[0].externalSessionId).toBeNull();
  });

  it('executes @A @B reciprocal quiz/answer strictly in sequential loop A->B->A->B up to maxHops, supports parallel toggle, and aborts cleanly via /api/chats/:id/abort', async () => {
    const dataDir = makeTempDir('weagent-grp-reciprocal-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const timeline: string[] = [];
    let inflightCount = 0;
    let maxConcurrentSeen = 0;

    const makeMock = (
      providerType: 'antigravity' | 'workbuddy',
      tag: string,
    ): AgentAdapter => ({
      providerType,
      isStatefulSession: true,
      async runTurn(ctx) {
        inflightCount += 1;
        if (inflightCount > maxConcurrentSeen) maxConcurrentSeen = inflightCount;
        timeline.push(`${tag}:start`);
        await new Promise((r) => setTimeout(r, 35));
        const reply = `${tag} 回合回复（无主动@提及）`;
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: reply,
        });
        timeline.push(`${tag}:end`);
        inflightCount -= 1;
        return { externalSessionId: `${tag}_sess`, finalText: reply };
      },
      async disposeAll() {},
      async healthCheck() {
        return {
          providerType,
          available: true,
          message: 'ok',
          defaultModels: [],
        };
      },
    });

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: {
        antigravity: makeMock('antigravity', 'a'),
        workbuddy: makeMock('workbuddy', 'b'),
      },
      skipSeed: true,
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    const agentA = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'AgentA',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'read_only',
        }),
      }).then((r) => r.json())
    ).agent;

    const agentB = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'AgentB',
          providerType: 'workbuddy',
          modelId: 'auto',
          permissionTier: 'read_only',
        }),
      }).then((r) => r.json())
    ).agent;

    const chat = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'group',
          title: '互答接力群',
          memberAgentIds: [agentA.id, agentB.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${addr}/api/chats/${chat.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ maxHops: 4 }),
    });

    // 1. Adjacent "@AgentA @AgentB 相互出题并回答" -> sequential loop A->B->A->B (4 turns)
    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: '@AgentA @AgentB 相互出题并回答',
        mentionedAgentIds: [agentA.id, agentB.id],
      }),
    });

    await waitFor(async () => {
      const msgs = (
        await fetch(`${addr}/api/chats/${chat.id}/messages`).then((r) => r.json())
      ).messages;
      return msgs.some(
        (m: { senderType: string; blocks: Array<{ text?: string }> }) =>
          m.senderType === 'system' &&
          JSON.stringify(m.blocks).includes('多轮互答接力已完成（共 4 轮）'),
      );
    });

    expect(maxConcurrentSeen).toBe(1);
    expect(timeline).toEqual([
      'a:start',
      'a:end',
      'b:start',
      'b:end',
      'a:start',
      'a:end',
      'b:start',
      'b:end',
    ]);

    // 2. Explicit dispatchMode='parallel' runs both concurrently
    maxConcurrentSeen = 0;
    timeline.length = 0;
    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: '@AgentA @AgentB 分别简答这个问题',
        mentionedAgentIds: [agentA.id, agentB.id],
        dispatchMode: 'parallel',
      }),
    });

    await waitFor(() => timeline.length === 4);
    expect(maxConcurrentSeen).toBe(2);

    // 3. Aborting mid-loop stops remaining turns and clears activeRunsByChat in /api/health
    timeline.length = 0;
    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: '@AgentA @AgentB 相互出题并回答',
        mentionedAgentIds: [agentA.id, agentB.id],
      }),
    });

    await waitFor(async () => {
      const h = await fetch(`${addr}/api/health`).then((r) => r.json());
      return (h.activeRunsByChat?.[chat.id]?.length ?? 0) > 0;
    });

    const abortRes = await fetch(`${addr}/api/chats/${chat.id}/abort`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    expect(abortRes.ok).toBe(true);

    await waitFor(async () => {
      const h = await fetch(`${addr}/api/health`).then((r) => r.json());
      return (h.activeRunsByChat?.[chat.id]?.length ?? 0) === 0;
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(timeline.length).toBeLessThan(8);
  }, 15000);

  it('continues with last/interrupted agent without @, defaults to group host if configured, isolates interrupted context, and resets context cleanly', async () => {
    const dataDir = makeTempDir('weagent-grp-implicit-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const calls: Array<{
      agentId: string;
      prompt: string;
      historyLen: number;
      externalSessionId: string | null;
    }> = [];
    let stallB = false;

    const makeMock = (
      providerType: 'antigravity' | 'workbuddy',
      tag: string,
    ): AgentAdapter => ({
      providerType,
      isStatefulSession: true,
      async runTurn(ctx) {
        calls.push({
          agentId: ctx.agentProfile.id,
          prompt: ctx.prompt,
          historyLen: ctx.history.length,
          externalSessionId: ctx.externalSessionId,
        });
        if (tag === 'b' && stallB) {
          await new Promise<void>((resolve) => {
            ctx.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return {
            externalSessionId: 'b_sess_1',
            finalText: 'partial stalled work',
            aborted: true,
          };
        }
        const reply = `${tag} replied`;
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: reply,
        });
        return { externalSessionId: `${tag}_sess_1`, finalText: reply };
      },
      async disposeAll() {},
      async healthCheck() {
        return {
          providerType,
          available: true,
          message: 'ok',
          defaultModels: [],
        };
      },
    });

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: {
        antigravity: makeMock('antigravity', 'a'),
        workbuddy: makeMock('workbuddy', 'b'),
      },
      skipSeed: true,
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    const agentA = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'AgentA',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'read_only',
        }),
      }).then((r) => r.json())
    ).agent;

    const agentB = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'AgentB',
          providerType: 'workbuddy',
          modelId: 'auto',
          permissionTier: 'read_only',
        }),
      }).then((r) => r.json())
    ).agent;

    const chat = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'group',
          title: '隐式续聊测试群',
          memberAgentIds: [agentA.id, agentB.id],
        }),
      }).then((r) => r.json())
    ).chat;

    // 1. Reply from @AgentA, then send a message WITHOUT @ -> should route to AgentA
    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: '@AgentA 你好',
        mentionedAgentIds: [agentA.id],
      }),
    });
    await waitFor(() => calls.length === 1);

    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '继续上一个问题' }),
    });
    await waitFor(() => calls.length === 2);
    expect(calls[1].agentId).toBe(agentA.id);

    // 2. Start AgentB with a stalled task, abort it, then send new instruction WITHOUT @
    //    -> must route to AgentB, include <task_interrupted_notice>, and NOT re-inject old aborted task in <group_delta_context>
    stallB = true;
    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: '@AgentB OLD_STALLED_TASK_XYZ',
        mentionedAgentIds: [agentB.id],
      }),
    });
    await waitFor(() => calls.length === 3);
    await fetch(`${addr}/api/chats/${chat.id}/abort`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    await waitFor(async () => {
      const h = await fetch(`${addr}/api/health`).then((r) => r.json());
      return (h.activeRunsByChat?.[chat.id]?.length ?? 0) === 0;
    });

    stallB = false;
    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '改做新任务 NEW_TASK_ABC' }),
    });
    await waitFor(() => calls.length === 4);
    expect(calls[3].agentId).toBe(agentB.id);
    expect(calls[3].prompt).toContain('<task_interrupted_notice>');
    expect(calls[3].prompt).not.toContain('OLD_STALLED_TASK_XYZ');

    // 3. Reset context -> clears externalSessionId and truncates prior history
    const resetRes = await fetch(`${addr}/api/chats/${chat.id}/reset-context`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    expect(resetRes.ok).toBe(true);
    expect(JSON.stringify(resetRes.systemMessage.blocks)).toContain('[上下文已重置]');

    const afterResetChat = (
      await fetch(`${addr}/api/chats/${chat.id}`).then((r) => r.json())
    ).chat;
    expect(
      afterResetChat.members.every(
        (m: { externalSessionId: string | null }) => m.externalSessionId === null,
      ),
    ).toBe(true);

    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: '@AgentA 全新开始 FRESH_START',
        mentionedAgentIds: [agentA.id],
      }),
    });
    await waitFor(() => calls.length === 5);
    expect(calls[4].externalSessionId).toBeNull();
    expect(calls[4].prompt).not.toContain('继续上一个问题');
    expect(calls[4].prompt).not.toContain('OLD_STALLED_TASK_XYZ');

    // 4. Fresh group with orchestratorAgentId routes first unmentioned message to host
    const hostChat = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'group',
          title: '有群主的群',
          memberAgentIds: [agentA.id, agentB.id],
        }),
      }).then((r) => r.json())
    ).chat;
    // Set orchestrator_agent_id = agentB.id via sqlite (simulating future host UI)
    daemon.ctx.repos.chats;
    const dbFile = path.join(dataDir, 'weagent.db');
    expect(fs.existsSync(dbFile)).toBe(true);
    const { openDatabase } = await import('@weagent/storage');
    const dbH = openDatabase(dataDir);
    dbH.sqlite
      .prepare('UPDATE chats SET orchestrator_agent_id = ? WHERE id = ?')
      .run(agentB.id, hostChat.id);
    dbH.close();

    await fetch(`${addr}/api/chats/${hostChat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '群主请直接回答' }),
    });
    await waitFor(() => calls.length === 6);
    expect(calls[5].agentId).toBe(agentB.id);
  }, 15000);
});
