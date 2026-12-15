import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentProfile, CliAuthStatusItem } from '@weagent/shared';
import { DesktopBridgeAdapter, type AgentAdapter } from '@weagent/adapters';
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
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('Timed out waiting for condition');
}

describe('Local AI Discovery & Desktop Bridge E2E', () => {
  it('scans local AI without auto-creating contacts, allows zero-key creation, and completes desktop bridge handoff', async () => {
    const dataDir = makeTempDir('weagent-disc-data-');
    const projectDir = makeTempDir('weagent-disc-proj-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const copiedPrompts: string[] = [];
    const openedApps: string[] = [];
    const mockBridge = new DesktopBridgeAdapter({
      copyToClipboard: (text) => copiedPrompts.push(text),
      openApp: (target) => openedApps.push(target),
    });

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { desktop_bridge: mockBridge },
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    const agentsBefore = (
      await fetch(`${addr}/api/agents`).then((r) => r.json())
    ).agents;

    // 1. Scan local AI — must NOT auto-create any contacts
    const discRes = await fetch(`${addr}/api/discovery/local-ai`).then((r) =>
      r.json(),
    );
    expect(Array.isArray(discRes.items)).toBe(true);
    expect(discRes.items.length).toBeGreaterThan(0);

    const agentsAfterScan = (
      await fetch(`${addr}/api/agents`).then((r) => r.json())
    ).agents;
    expect(agentsAfterScan).toHaveLength(agentsBefore.length);

    // 2. Create DeepSeek Harness & Doubao desktop bridge contacts with zero API key
    const dshAgent = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'DeepSeek Harness-开发',
          providerType: 'deepseek_harness',
          modelId: 'deepseek-chat',
          permissionTier: 'ask_high_risk',
          config: { authMode: 'cli', dshProfile: 'headless' },
        }),
      }).then((r) => r.json())
    ).agent;
    expect(dshAgent.providerType).toBe('deepseek_harness');
    expect(dshAgent.config.hasApiKey).toBe(false);

    const doubaoAgent = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: '豆包工作',
          providerType: 'desktop_bridge',
          modelId: 'doubao-desktop-work',
          permissionTier: 'read_only',
          config: {
            authMode: 'desktop_bridge',
            appName: 'Doubao',
            appPath: '/Applications/Doubao.app',
          },
        }),
      }).then((r) => r.json())
    ).agent;
    expect(doubaoAgent.providerType).toBe('desktop_bridge');

    // 3. Chat with Doubao desktop bridge bound to a project
    const proj = (
      await fetch(`${addr}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rootPath: projectDir, name: 'BridgeProj' }),
      }).then((r) => r.json())
    ).project;

    const chat = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          projectId: proj.id,
          memberAgentIds: [doubaoAgent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${addr}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '帮我调研一下本地离线方案' }),
    });

    let handoffId = '';
    await waitFor(async () => {
      const msgs = (
        await fetch(`${addr}/api/chats/${chat.id}/messages`).then((r) =>
          r.json(),
        )
      ).messages;
      for (const m of msgs) {
        for (const b of m.blocks || []) {
          if (
            b.type === 'external_handoff_card' &&
            b.status === 'waiting_reply'
          ) {
            handoffId = b.handoffId;
            return true;
          }
        }
      }
      return false;
    });

    expect(copiedPrompts[0]).toContain('帮我调研一下本地离线方案');
    expect(openedApps[0]).toBe('/Applications/Doubao.app');

    // 4. Resolve external handoff with pasted reply & save to shared project artifact library
    await fetch(`${addr}/api/external-handoffs/${handoffId}/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'complete',
        replyText: '豆包调研结论：推荐采用 SQLite + Local HTTP Daemon 方案。',
        saveAsArtifact: true,
      }),
    });

    await waitFor(async () => {
      const msgs = (
        await fetch(`${addr}/api/chats/${chat.id}/messages`).then((r) =>
          r.json(),
        )
      ).messages;
      const done = msgs.find(
        (m: { senderType: string; status: string }) =>
          m.senderType === 'agent' && m.status === 'done',
      );
      return Boolean(
        done && JSON.stringify(done.blocks).includes('豆包调研结论'),
      );
    });

    const artifacts = (
      await fetch(`${addr}/api/projects/${proj.id}/artifacts`).then((r) =>
        r.json(),
      )
    ).artifacts;
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0].type).toBe('markdown_doc');
    expect(artifacts[0].payload.content).toContain('豆包调研结论');
  }, 15000);

  it('persists per-chat member model & reasoning overrides without mutating contact defaults', async () => {
    const dataDir = makeTempDir('weagent-override-data-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const observedProfiles: AgentProfile[] = [];
    const mockCodexAdapter: AgentAdapter = {
      providerType: 'codex',
      isStatefulSession: true,
      async runTurn(ctx) {
        observedProfiles.push(ctx.agentProfile);
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: `model=${ctx.agentProfile.modelId} effort=${ctx.agentProfile.config.reasoningEffort}`,
        });
        return {
          externalSessionId: 'sess_override',
          finalText: `model=${ctx.agentProfile.modelId} effort=${ctx.agentProfile.config.reasoningEffort}`,
        };
      },
      async disposeAll() {},
      async healthCheck() {
        return {
          providerType: 'codex',
          available: true,
          message: 'mock',
          defaultModels: [],
        };
      },
    };

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { codex: mockCodexAdapter },
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    // Create contact with default model & effort
    const created = (
      await fetch(`${addr}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Codex-测试',
          providerType: 'codex',
          modelId: 'gpt-5-codex',
          permissionTier: 'read_only',
          config: { authMode: 'cli', reasoningEffort: 'low' },
        }),
      }).then((r) => r.json())
    ).agent as AgentProfile;
    expect(created.config.reasoningEffort).toBe('low');

    // Create two chats with the same contact
    const chatA = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: 'Chat A',
          memberAgentIds: [created.id],
        }),
      }).then((r) => r.json())
    ).chat;

    const chatB = (
      await fetch(`${addr}/api/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: 'Chat B',
          memberAgentIds: [created.id],
        }),
      }).then((r) => r.json())
    ).chat;

    // Override model & effort ONLY in Chat A
    const overrideRes = await fetch(
      `${addr}/api/chats/${chatA.id}/members/${created.id}/runtime-overrides`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          overrides: {
            modelId: 'o3',
            reasoningEffort: 'xhigh',
          },
        }),
      },
    ).then((r) => r.json());
    expect(overrideRes.member.runtimeOverrides).toEqual({
      modelId: 'o3',
      reasoningEffort: 'xhigh',
    });

    // Contact default and Chat B must remain unchanged
    const fetchedAgents = (
      await fetch(`${addr}/api/agents`).then((r) => r.json())
    ).agents as AgentProfile[];
    const sameContact = fetchedAgents.find((a) => a.id === created.id)!;
    expect(sameContact.modelId).toBe('gpt-5-codex');
    expect(sameContact.config.reasoningEffort).toBe('low');

    const fetchedChatB = (
      await fetch(`${addr}/api/chats/${chatB.id}`).then((r) => r.json())
    ).chat;
    expect(fetchedChatB.members[0].runtimeOverrides).toEqual({});

    // Send messages in Chat A and Chat B
    await fetch(`${addr}/api/chats/${chatA.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'hello A' }),
    });
    await fetch(`${addr}/api/chats/${chatB.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'hello B' }),
    });

    await waitFor(() => observedProfiles.length === 2);

    const runA = observedProfiles.find((p) => p.modelId === 'o3');
    const runB = observedProfiles.find((p) => p.modelId === 'gpt-5-codex');
    expect(runA?.config.reasoningEffort).toBe('xhigh');
    expect(runB?.config.reasoningEffort).toBe('low');
  }, 15000);

  it('auto-warms up CLI auth status on startup and broadcasts updates over WebSocket on refresh', async () => {
    const dataDir = makeTempDir('weagent-auth-data-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    let callCount = 0;
    const mockCheck = async (opts?: { warmupServices?: boolean }): Promise<CliAuthStatusItem[]> => {
      callCount += 1;
      expect(opts?.warmupServices).toBe(true);
      return [
        {
          providerType: 'doubao_cli',
          name: '豆包 CLI',
          installed: true,
          state: callCount === 1 ? 'logged_in' : 'network_error',
          hasLocalSession: true,
          serviceRunning: true,
          message:
            callCount === 1
              ? '已登录且常驻后台服务运行中'
              : '本机已保存登录态，但认证超时',
          checkedAt: Date.now(),
        },
      ];
    };

    const daemon = await createDaemonServer({
      dataDir,
      skipSeed: true,
      skipStartupAuthWarmup: false,
      checkCliAuthStatuses: mockCheck,
    });
    daemons.push(daemon);
    const addr = await daemon.start(0, '127.0.0.1');

    await waitFor(async () => {
      const snap = await fetch(`${addr}/api/auth/status`).then((r) => r.json());
      return !snap.checking && snap.items.length === 1;
    });

    expect(callCount).toBe(1);
    const initialSnap = await fetch(`${addr}/api/auth/status`).then((r) => r.json());
    expect(initialSnap.items[0]).toMatchObject({
      providerType: 'doubao_cli',
      state: 'logged_in',
      serviceRunning: true,
    });

    const wsUrl = addr.replace(/^http/, 'ws') + '/ws';
    const ws = new WebSocket(wsUrl);
    const receivedEvents: Array<{ type: string; checking?: boolean; items?: CliAuthStatusItem[] }> = [];
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('WS error')), { once: true });
    });
    ws.addEventListener('message', (ev) => {
      try {
        receivedEvents.push(JSON.parse(String(ev.data)));
      } catch {
        // ignore
      }
    });

    const refreshed = await fetch(`${addr}/api/auth/status/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ warmupServices: true }),
    }).then((r) => r.json());

    expect(callCount).toBe(2);
    expect(refreshed.items[0].state).toBe('network_error');

    await waitFor(() =>
      receivedEvents.some(
        (e) =>
          e.type === 'cli_auth_updated' &&
          e.checking === false &&
          e.items?.[0]?.state === 'network_error',
      ),
    );
    ws.close();
  }, 15000);
});
