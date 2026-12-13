import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DesktopBridgeAdapter } from '@weagent/adapters';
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
});
