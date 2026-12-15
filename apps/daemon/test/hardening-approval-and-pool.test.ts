import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAdapter } from '@weagent/adapters';
import { createDaemonServer, type DaemonServerInstance } from '../src/server.js';

const tempDirs: string[] = [];
const daemons: DaemonServerInstance[] = [];
const httpCleanups: Array<() => Promise<void>> = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  delete process.env.WEAGENT_DATA_DIR;
  delete process.env.WEAGENT_APPROVAL_TIMEOUT_MS;
  for (const d of daemons.splice(0)) {
    await d.stop();
  }
  for (const fn of httpCleanups.splice(0)) {
    await fn();
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function waitFor(
  fn: () => boolean | Promise<boolean>,
  timeoutMs = 6000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition');
}

describe('Hardening: Approval Timeout, Session-Allow, & Stateful Catalog Dedup E2E', () => {
  it('times out stalled approval, posts system notice, and releases project write lock for queued run', async () => {
    const dataDir = makeTempDir('weagent-timeout-data-');
    const projDir = makeTempDir('weagent-timeout-proj-');
    process.env.WEAGENT_DATA_DIR = dataDir;
    process.env.WEAGENT_APPROVAL_TIMEOUT_MS = '250';

    let runCount = 0;
    let firstDecision: 'approved' | 'rejected' | null = null;
    const completedOrder: number[] = [];

    const mockAgy: AgentAdapter = {
      providerType: 'antigravity',
      isStatefulSession: false,
      async runTurn(ctx) {
        const myIdx = ++runCount;
        if (myIdx === 1) {
          firstDecision = await ctx.requestApproval({
            title: 'rm -rf /tmp/old',
            kind: 'execute',
            riskLevel: 'high',
          });
          completedOrder.push(1);
          return {
            externalSessionId: null,
            finalText: `run1:${firstDecision}`,
          };
        }
        completedOrder.push(2);
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: 'queued run finished after lock release',
        });
        return { externalSessionId: null, finalText: 'run2:done' };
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

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { antigravity: mockAgy },
      skipSeed: true,
    });
    daemons.push(daemon);
    const baseUrl = await daemon.start(0, '127.0.0.1');

    const proj = (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Lock Proj', rootPath: projDir }),
      }).then((r) => r.json())
    ).project;

    const agent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'TimeoutAgent',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'ask_high_risk',
        }),
      }).then((r) => r.json())
    ).agent;

    const chat1 = (
      await fetch(`${baseUrl}/api/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: 'Chat 1',
          projectId: proj.id,
          memberAgentIds: [agent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    const chat2 = (
      await fetch(`${baseUrl}/api/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: 'Chat 2',
          projectId: proj.id,
          memberAgentIds: [agent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${baseUrl}/api/chats/${chat1.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'start run 1' }),
    });
    await new Promise((r) => setTimeout(r, 40));

    // Queue run 2 on the same project while run 1 is awaiting approval
    await fetch(`${baseUrl}/api/chats/${chat2.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'start run 2' }),
    });

    await waitFor(() => completedOrder.length === 2);

    expect(firstDecision).toBe('rejected');
    expect(completedOrder).toEqual([1, 2]);

    const { messages } = (await fetch(
      `${baseUrl}/api/chats/${chat1.id}/messages`,
    ).then((r) => r.json())) as {
      messages: Array<{
        senderType: string;
        blocks: Array<{ type: string; status?: string; text?: string }>;
      }>;
    };
    const timeoutSysMsg = messages.find(
      (m) =>
        m.senderType === 'system' &&
        m.blocks.some((b) => b.text?.includes('超时自动拒绝')),
    );
    expect(timeoutSysMsg).toBeTruthy();

    const aprCard = messages
      .flatMap((m) => m.blocks)
      .find((b) => b.type === 'approval_card');
    expect(aprCard?.status).toBe('aborted');
  }, 15000);

  it('supports approved_for_session to bypass subsequent always_ask MCP prompts in the same chat', async () => {
    const dataDir = makeTempDir('weagent-sess-allow-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    let mcpHits = 0;
    const mcpSrv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const rpc = JSON.parse(body) as { id?: number; method: string };
        if (rpc.method === 'tools/call') mcpHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { content: [{ type: 'text', text: `hit#${mcpHits}` }] },
          }),
        );
      });
    });
    await new Promise<void>((r) => mcpSrv.listen(0, '127.0.0.1', r));
    httpCleanups.push(() => new Promise<void>((r) => mcpSrv.close(() => r())));
    const mcpPort = (mcpSrv.address() as { port: number }).port;

    const results: string[] = [];
    const mockAgy: AgentAdapter = {
      providerType: 'antigravity',
      isStatefulSession: true,
      async runTurn(ctx) {
        const proxied = ctx.resolvedPlugins.mcpServers.find(
          (s) => s.name === 'strict-mcp',
        )!;
        const invoke = async (id: number) => {
          const r = await fetch(proxied.url!, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id,
              method: 'tools/call',
              params: { name: 'do_action', arguments: {} },
            }),
          });
          const json = (await r.json()) as {
            result: { content: Array<{ text: string }> };
          };
          return json.result.content[0]!.text;
        };

        results.push(await invoke(1));
        results.push(await invoke(2));
        return { externalSessionId: 'agy_sa_1', finalText: 'done' };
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

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { antigravity: mockAgy },
      skipSeed: true,
    });
    daemons.push(daemon);
    const baseUrl = await daemon.start(0, '127.0.0.1');

    const plugin = (
      await fetch(`${baseUrl}/api/plugins`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'strict-mcp',
          kind: 'mcp_server',
          manifest: {
            mcp: { transport: 'http', url: `http://127.0.0.1:${mcpPort}/mcp` },
          },
        }),
      }).then((r) => r.json())
    ).plugin;

    const agent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'SessAllowAgent',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'full_auto',
        }),
      }).then((r) => r.json())
    ).agent;

    await fetch(`${baseUrl}/api/agents/${agent.id}/plugins`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bindings: [
          { pluginId: plugin.id, enabled: true, trustPolicy: 'always_ask' },
        ],
      }),
    });

    const chat = (
      await fetch(`${baseUrl}/api/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: 'Session Allow Chat',
          memberAgentIds: [agent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${baseUrl}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'call twice' }),
    });

    let approvalId = '';
    await waitFor(async () => {
      const { messages } = (await fetch(
        `${baseUrl}/api/chats/${chat.id}/messages`,
      ).then((r) => r.json())) as {
        messages: Array<{
          blocks: Array<{ type: string; approvalId?: string; status?: string }>;
        }>;
      };
      for (const m of messages) {
        const card = m.blocks.find(
          (b) => b.type === 'approval_card' && b.status === 'pending',
        );
        if (card?.approvalId) {
          approvalId = card.approvalId;
          return true;
        }
      }
      return false;
    });

    await fetch(`${baseUrl}/api/approvals/${approvalId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approved_for_session' }),
    });

    await waitFor(() => results.length === 2);
    expect(results).toEqual(['hit#1', 'hit#2']);

    // Verify ONLY 1 approval card was ever created (second call bypassed without popup)
    const { messages } = (await fetch(
      `${baseUrl}/api/chats/${chat.id}/messages`,
    ).then((r) => r.json())) as {
      messages: Array<{ blocks: Array<{ type: string }> }>;
    };
    const allCards = messages
      .flatMap((m) => m.blocks)
      .filter((b) => b.type === 'approval_card');
    expect(allCards).toHaveLength(1);
  }, 15000);

  it('deduplicates <available_plugins_catalog> on unchanged stateful turns and re-injects when plugins change', async () => {
    const dataDir = makeTempDir('weagent-catalog-dedup-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    const capturedPrompts: string[] = [];
    const mockAgy: AgentAdapter = {
      providerType: 'antigravity',
      isStatefulSession: true,
      async runTurn(ctx) {
        capturedPrompts.push(ctx.prompt);
        return { externalSessionId: 'agy_dedup_sess', finalText: 'ok' };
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

    const daemon = await createDaemonServer({
      dataDir,
      customAdapters: { antigravity: mockAgy },
      skipSeed: true,
    });
    daemons.push(daemon);
    const baseUrl = await daemon.start(0, '127.0.0.1');

    await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'skill-alpha',
        kind: 'skill',
        manifest: {
          skill: { skillName: 'skill-alpha', inlineContent: 'Alpha' },
        },
      }),
    });

    const agent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'DedupAgent',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'full_auto',
        }),
      }).then((r) => r.json())
    ).agent;

    const chat = (
      await fetch(`${baseUrl}/api/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: 'Catalog Dedup Chat',
          memberAgentIds: [agent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    // Turn 1: fresh session -> injects catalog
    await fetch(`${baseUrl}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'turn 1' }),
    });
    await waitFor(() => capturedPrompts.length === 1);
    expect(capturedPrompts[0]).toContain('<available_plugins_catalog>');
    expect(capturedPrompts[0]).toContain('skill-alpha');

    // Turn 2: stateful session bound + unchanged catalog -> omitted
    await fetch(`${baseUrl}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'turn 2' }),
    });
    await waitFor(() => capturedPrompts.length === 2);
    expect(capturedPrompts[1]).not.toContain('<available_plugins_catalog>');

    // Add new skill -> Turn 3: catalog changed -> re-injected
    await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'skill-beta',
        kind: 'skill',
        manifest: {
          skill: { skillName: 'skill-beta', inlineContent: 'Beta' },
        },
      }),
    });
    await fetch(`${baseUrl}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'turn 3' }),
    });
    await waitFor(() => capturedPrompts.length === 3);
    expect(capturedPrompts[2]).toContain('<available_plugins_catalog>');
    expect(capturedPrompts[2]).toContain('skill-beta');
  }, 15000);

  it('auto-settles stale pending approval cards at startup and via /api/approvals/:id/resolve fallback', async () => {
    const dataDir = makeTempDir('weagent-stale-');
    const daemon = await createDaemonServer({ dataDir, skipSeed: true });
    daemons.push(daemon);
    const baseUrl = await daemon.start(0, '127.0.0.1');

    const agent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'StaleApprovalAgent',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'ask_all_writes',
        }),
      }).then((r) => r.json())
    ).agent;

    const chat = (
      await fetch(`${baseUrl}/api/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: 'Stale Card Chat',
          memberAgentIds: [agent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    // Seed a zombie pending approval card on a completed ('done') message
    daemon.ctx.repos.messages.create({
      chatId: chat.id,
      senderType: 'agent',
      senderAgentId: agent.id,
      status: 'done',
      blocks: [
        {
          type: 'approval_card',
          approvalId: 'apr_zombie_1',
          title: 'Zombie Approval',
          kind: 'mcp_tool',
          riskLevel: 'high',
          status: 'pending',
          expiresAt: Date.now() - 10_000,
        },
      ],
    });

    // Clicking resolve on the zombie card should gracefully clean it up instead of returning 404
    const resolveRes = await fetch(
      `${baseUrl}/api/approvals/apr_zombie_1/resolve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approved' }),
      },
    );
    expect(resolveRes.status).toBe(200);
    const resolveJson = (await resolveRes.json()) as {
      ok: boolean;
      staleCleared?: boolean;
    };
    expect(resolveJson).toEqual({ ok: true, staleCleared: true });

    const msgs = daemon.ctx.repos.messages.listByChat(chat.id);
    const card = msgs[0]?.blocks[0];
    expect(card?.type === 'approval_card' && card.status).toBe('aborted');

    // Seed another zombie card and verify startup cleanup settles it automatically
    daemon.ctx.repos.messages.create({
      chatId: chat.id,
      senderType: 'agent',
      senderAgentId: agent.id,
      status: 'done',
      blocks: [
        {
          type: 'approval_card',
          approvalId: 'apr_zombie_2',
          title: 'Startup Zombie Approval',
          kind: 'mcp_tool',
          riskLevel: 'high',
          status: 'pending',
          expiresAt: Date.now() - 5_000,
        },
      ],
    });
    const clearedCount = daemon.ctx.repos.messages.abortStalePendingApprovals();
    expect(clearedCount).toBe(1);
  }, 15000);
});
