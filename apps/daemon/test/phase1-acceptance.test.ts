import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AdapterHealth,
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '@weagent/adapters';
import type { ProviderType } from '@weagent/shared';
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

class MockAgentAdapter implements AgentAdapter {
  readonly isStatefulSession: boolean;
  public calls: AdapterRunContext[] = [];

  constructor(
    public readonly providerType: ProviderType,
    isStateful = false,
    private readonly handler: (
      ctx: AdapterRunContext,
    ) => Promise<AdapterTurnResult>,
  ) {
    this.isStatefulSession = isStateful;
  }

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    this.calls.push(ctx);
    return this.handler(ctx);
  }

  async disposeAll(): Promise<void> {}

  async healthCheck(): Promise<AdapterHealth> {
    return {
      providerType: this.providerType,
      available: true,
      message: 'mock ok',
      defaultModels: [],
    };
  }
}

async function waitFor(
  fn: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('Timed out waiting for condition');
}

describe('Phase 1 Acceptance Criteria (Daemon E2E)', () => {
  it('AC1: concurrent chats stream independently with isolated external sessions and no cross-talk', async () => {
    const dataDir = makeTempDir('weagent-ac1-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const mockAgy = new MockAgentAdapter('antigravity', true, async (ctx) => {
      const sid = ctx.externalSessionId || `ext_${ctx.chatId}_${ctx.agentProfile.id}`;
      ctx.emit({
        type: 'session_bound',
        runId: ctx.runId,
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfile.id,
        externalSessionId: sid,
      });
      await new Promise((r) => setTimeout(r, 50));
      const text = `Reply for ${ctx.chatId}: ${ctx.prompt}`;
      ctx.emit({
        type: 'text_delta',
        runId: ctx.runId,
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfile.id,
        messageId: ctx.messageId,
        delta: text,
      });
      return { externalSessionId: sid, finalText: text };
    });

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { antigravity: mockAgy },
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    const agentRes = await fetch(`${addr}/api/agents`).then((r) => r.json());
    const agyAgent = agentRes.agents.find(
      (a: { providerType: string }) => a.providerType === 'antigravity',
    );

    const chat1 = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: '并发会话1',
          memberAgentIds: [agyAgent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    const chat2 = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: '并发会话2',
          memberAgentIds: [agyAgent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await Promise.all([
      fetch(`${addr}/api/chats/${chat1.id}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'Task Alpha' }),
      }),
      fetch(`${addr}/api/chats/${chat2.id}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'Task Beta' }),
      }),
    ]);

    await waitFor(async () => {
      const m1 = (await fetch(`${addr}/api/chats/${chat1.id}/messages`).then((r) => r.json())).messages;
      const m2 = (await fetch(`${addr}/api/chats/${chat2.id}/messages`).then((r) => r.json())).messages;
      return (
        m1.some((m: { senderType: string; status: string }) => m.senderType === 'agent' && m.status === 'done') &&
        m2.some((m: { senderType: string; status: string }) => m.senderType === 'agent' && m.status === 'done')
      );
    });

    const updated1 = (await fetch(`${addr}/api/chats/${chat1.id}`).then((r) => r.json())).chat;
    const updated2 = (await fetch(`${addr}/api/chats/${chat2.id}`).then((r) => r.json())).chat;
    expect(updated1.members[0].externalSessionId).not.toBe(
      updated2.members[0].externalSessionId,
    );

    const msgs1 = (await fetch(`${addr}/api/chats/${chat1.id}/messages`).then((r) => r.json())).messages;
    const msgs2 = (await fetch(`${addr}/api/chats/${chat2.id}/messages`).then((r) => r.json())).messages;
    expect(JSON.stringify(msgs1)).toContain('Task Alpha');
    expect(JSON.stringify(msgs1)).not.toContain('Task Beta');
    expect(JSON.stringify(msgs2)).toContain('Task Beta');
    expect(JSON.stringify(msgs2)).not.toContain('Task Alpha');
  });

  it('AC2 & AC3: forward Gemini reply to Antigravity in bound project, auto-create file_list artifact, and share across chats', async () => {
    const dataDir = makeTempDir('weagent-ac2-data-');
    const projectDir = makeTempDir('weagent-ac2-proj-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const mockGemini = new MockAgentAdapter('gemini', false, async (ctx) => {
      const text = '建议采用 LRU + TTL 双层缓存策略实现 cache.ts。';
      ctx.emit({
        type: 'text_delta',
        runId: ctx.runId,
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfile.id,
        messageId: ctx.messageId,
        delta: text,
      });
      return { externalSessionId: null, finalText: text };
    });

    const mockAgy = new MockAgentAdapter('antigravity', true, async (ctx) => {
      const targetFile = path.join(ctx.cwd, 'cache.ts');
      fs.writeFileSync(targetFile, 'export const cache = new Map();\n');
      ctx.emit({
        type: 'tool_call_start',
        runId: ctx.runId,
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfile.id,
        messageId: ctx.messageId,
        toolCall: {
          type: 'tool_call',
          toolCallId: 'tc_write_1',
          title: 'Write cache.ts',
          kind: 'edit',
          status: 'running',
          locations: [targetFile],
        },
      });
      ctx.emit({
        type: 'tool_call_end',
        runId: ctx.runId,
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfile.id,
        messageId: ctx.messageId,
        toolCallId: 'tc_write_1',
        status: 'completed',
        locations: [targetFile],
      });
      const text = '已根据方案生成 cache.ts';
      ctx.emit({
        type: 'text_delta',
        runId: ctx.runId,
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfile.id,
        messageId: ctx.messageId,
        delta: text,
      });
      return { externalSessionId: 'agy_sess_1', finalText: text };
    });

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { gemini: mockGemini, antigravity: mockAgy },
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    const proj = (
      await fetch(`${addr}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rootPath: projectDir, name: 'DemoProj' }),
      }).then((r) => r.json())
    ).project;

    const agents = (await fetch(`${addr}/api/agents`).then((r) => r.json())).agents;
    const geminiAgent = agents.find((a: { providerType: string }) => a.providerType === 'gemini');
    const agyAgent = agents.find((a: { providerType: string }) => a.providerType === 'antigravity');

    const geminiChat = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: 'Gemini 咨询',
          projectId: proj.id,
          memberAgentIds: [geminiAgent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${addr}/api/chats/${geminiChat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '对比缓存方案' }),
    });

    let geminiReplyId = '';
    await waitFor(async () => {
      const msgs = (await fetch(`${addr}/api/chats/${geminiChat.id}/messages`).then((r) => r.json())).messages;
      const done = msgs.find((m: { senderType: string; status: string }) => m.senderType === 'agent' && m.status === 'done');
      if (done) {
        geminiReplyId = done.id;
        return true;
      }
      return false;
    });

    // Forward Gemini reply to Antigravity bound to same project
    const forwardRes = await fetch(`${addr}/api/messages/${geminiReplyId}/forward`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        targetAgentProfileId: agyAgent.id,
        targetProjectId: proj.id,
        extraPrompt: '请按推荐方案落地实现',
      }),
    }).then((r) => r.json());

    const agyChatId = forwardRes.targetChat.id;

    await waitFor(async () => {
      const msgs = (await fetch(`${addr}/api/chats/${agyChatId}/messages`).then((r) => r.json())).messages;
      return msgs.some((m: { senderType: string; status: string }) => m.senderType === 'agent' && m.status === 'done');
    });

    expect(fs.existsSync(path.join(projectDir, 'cache.ts'))).toBe(true);

    // AC3: Both chats bound to proj.id see the shared quote + file_list artifacts
    const artifactsRes = await fetch(`${addr}/api/projects/${proj.id}/artifacts`).then((r) => r.json());
    const types = artifactsRes.artifacts.map((a: { type: string }) => a.type);
    expect(types).toContain('quote');
    expect(types).toContain('file_list');
  });

  it('AC4: two same-provider Antigravity profiles isolate plugins without touching ~/.gemini', async () => {
    const dataDir = makeTempDir('weagent-ac4-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const realMcpPath = path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
    const beforeRealHash = fs.existsSync(realMcpPath)
      ? crypto.createHash('sha256').update(fs.readFileSync(realMcpPath)).digest('hex')
      : null;

    const capturedPluginsByAgent = new Map<string, { mcp: string[]; skills: string }>();
    const mockAgy = new MockAgentAdapter('antigravity', true, async (ctx) => {
      capturedPluginsByAgent.set(ctx.agentProfile.id, {
        mcp: ctx.resolvedPlugins.mcpServers
          .filter((m) => m.pluginId !== 'builtin_agent_hub')
          .map((m) => m.name),
        skills: ctx.resolvedPlugins.skillsPromptAppend,
      });
      return { externalSessionId: `s_${ctx.agentProfile.id}`, finalText: 'ok' };
    });

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { antigravity: mockAgy },
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    // Create two plugins
    const mcpPlugin = (
      await fetch(`${addr}/api/plugins`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'isolated-mcp-alpha',
          kind: 'mcp_server',
          manifest: { mcp: { transport: 'http', url: 'https://example.com/mcp' } },
        }),
      }).then((r) => r.json())
    ).plugin;

    const skillPlugin = (
      await fetch(`${addr}/api/plugins`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'isolated-skill-beta',
          kind: 'skill',
          manifest: {
            skill: {
              skillName: 'isolated-skill-beta',
              inlineContent: 'SECRET_SKILL_RULE_BETA',
            },
          },
        }),
      }).then((r) => r.json())
    ).plugin;

    const agents = (await fetch(`${addr}/api/agents`).then((r) => r.json())).agents;
    const agy1 = agents[0];
    const agy2 = agents[1];

    await fetch(`${addr}/api/agents/${agy1.id}/plugins`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bindings: [{ pluginId: mcpPlugin.id, enabled: true }] }),
    });
    await fetch(`${addr}/api/agents/${agy2.id}/plugins`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bindings: [{ pluginId: skillPlugin.id, enabled: true }] }),
    });

    const group = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'group',
          title: '同源双实例隔离群',
          memberAgentIds: [agy1.id, agy2.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${addr}/api/chats/${group.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: `@${agy1.name} @${agy2.name} check plugins`,
        mentionedAgentIds: [agy1.id, agy2.id],
      }),
    });

    await waitFor(() => capturedPluginsByAgent.size === 2);

    expect(capturedPluginsByAgent.get(agy1.id)?.mcp).toEqual(['isolated-mcp-alpha']);
    expect(capturedPluginsByAgent.get(agy1.id)?.skills).toBe('');
    expect(capturedPluginsByAgent.get(agy2.id)?.mcp).toEqual([]);
    expect(capturedPluginsByAgent.get(agy2.id)?.skills).toContain('SECRET_SKILL_RULE_BETA');

    if (beforeRealHash !== null) {
      const afterRealHash = crypto
        .createHash('sha256')
        .update(fs.readFileSync(realMcpPath))
        .digest('hex');
      expect(afterRealHash).toBe(beforeRealHash);
    }
  });

  it('Approval card flow pauses on ask_all_writes and resumes after UI approval', async () => {
    const dataDir = makeTempDir('weagent-apr-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const mockAgy = new MockAgentAdapter('antigravity', true, async (ctx) => {
      const decision = await ctx.requestApproval({
        toolCallId: 'tc_apr_1',
        title: '修改 package.json',
        kind: 'edit',
        riskLevel: 'medium',
        reason: '修改项目文件',
      });
      const text = decision === 'approved' ? '已获批并执行' : '用户已拒绝';
      ctx.emit({
        type: 'text_delta',
        runId: ctx.runId,
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfile.id,
        messageId: ctx.messageId,
        delta: text,
      });
      return { externalSessionId: 's_apr', finalText: text };
    });

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { antigravity: mockAgy },
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    const agent = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '全审开发',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon-high',
          permissionTier: 'ask_all_writes',
        }),
      }).then((r) => r.json())
    ).agent;

    const chat = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          memberAgentIds: [agent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '帮我改下配置' }),
    });

    let approvalId = '';
    await waitFor(async () => {
      const msgs = (await fetch(`${addr}/api/chats/${chat.id}/messages`).then((r) => r.json())).messages;
      for (const m of msgs) {
        for (const b of m.blocks || []) {
          if (b.type === 'approval_card' && b.status === 'pending') {
            approvalId = b.approvalId;
            return true;
          }
        }
      }
      return false;
    });

    await fetch(`${addr}/api/approvals/${approvalId}/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approved' }),
    });

    await waitFor(async () => {
      const msgs = (await fetch(`${addr}/api/chats/${chat.id}/messages`).then((r) => r.json())).messages;
      const done = msgs.find((m: { senderType: string; status: string }) => m.senderType === 'agent' && m.status === 'done');
      return Boolean(done && JSON.stringify(done.blocks).includes('已获批并执行'));
    });
  });
});
