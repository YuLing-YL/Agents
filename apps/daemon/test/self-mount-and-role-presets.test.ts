import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentAdapter } from '@weagent/adapters';
import { ROLE_PROMPT_PRESETS } from '@weagent/shared';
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

async function callHubTool(
  url: string,
  name: string,
  args: Record<string, unknown>,
  id = 1,
) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const json = (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  return {
    isError: Boolean(json.result?.isError),
    data: JSON.parse(json.result.content[0]!.text) as Record<string, any>,
  };
}

describe('Agent Self-Mount Skills/MCP & Profession Role Presets E2E', () => {
  it('mounts Skill without approval, requires approval for MCP mount, and bridges same-turn MCP tool execution', async () => {
    const dataDir = makeTempDir('weagent-self-mount-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    let mcpToolCallCount = 0;
    const extMcpSrv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const rpc = JSON.parse(body) as {
          id?: number;
          method: string;
          params?: { name?: string; arguments?: { expr?: string } };
        };
        if (rpc.method === 'notifications/initialized') {
          res.writeHead(202).end();
          return;
        }
        if (rpc.method === 'initialize') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { protocolVersion: '2025-03-26', capabilities: {} },
            }),
          );
          return;
        }
        if (rpc.method === 'tools/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                tools: [
                  {
                    name: 'calc_eval',
                    description: 'Evaluate math expression',
                    inputSchema: {
                      type: 'object',
                      properties: { expr: { type: 'string' } },
                    },
                  },
                ],
              },
            }),
          );
          return;
        }
        mcpToolCallCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [
                {
                  type: 'text',
                  text: `result:${rpc.params?.arguments?.expr}=42`,
                },
              ],
            },
          }),
        );
      });
    });
    await new Promise<void>((r) => extMcpSrv.listen(0, '127.0.0.1', r));
    httpCleanups.push(
      () => new Promise<void>((r) => extMcpSrv.close(() => r())),
    );
    const mcpPort = (extMcpSrv.address() as { port: number }).port;

    let capturedDirectTools: string[] = [];
    let capturedPrompt = '';
    let skillMountRes: Record<string, any> | null = null;
    let rejectedMcpMount: Record<string, any> | null = null;
    let approvedMcpMount: Record<string, any> | null = null;
    let bridgedCallRes: Record<string, any> | null = null;

    const mockAgy: AgentAdapter = {
      providerType: 'antigravity',
      isStatefulSession: true,
      async runTurn(ctx) {
        capturedPrompt = ctx.prompt;
        const hub = ctx.resolvedPlugins.mcpServers.find(
          (s) => s.name === 'agent-hub',
        )!;
        expect(hub?.url).toContain('/mcp/agent-hub');

        // 1. Direct chat tools/list should ONLY include self-mount tools
        const listRes = await fetch(hub.url!, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        const listJson = (await listRes.json()) as {
          result: { tools: Array<{ name: string }> };
        };
        capturedDirectTools = listJson.result.tools.map((t) => t.name);

        // 2. Self-mount Skill (no approval needed)
        skillMountRes = await callHubTool(
          hub.url!,
          'mount_plugin',
          { plugin_id: 'clean-code-skill', reason: '需要编码规范' },
          2,
        );

        // 3. Self-mount MCP #1 (will be rejected by user)
        rejectedMcpMount = await callHubTool(
          hub.url!,
          'mount_plugin',
          { plugin_id: 'calc-mcp', reason: '尝试计算' },
          3,
        );

        // 4. Self-mount MCP #2 (will be approved by user)
        approvedMcpMount = await callHubTool(
          hub.url!,
          'mount_plugin',
          { plugin_id: 'calc-mcp', reason: '再次申请挂载计算器' },
          4,
        );

        // 5. Same-turn bridged execution via call_mounted_mcp_tool
        bridgedCallRes = await callHubTool(
          hub.url!,
          'call_mounted_mcp_tool',
          {
            plugin_id: 'calc-mcp',
            tool_name: 'calc_eval',
            arguments: { expr: '6*7' },
          },
          5,
        );

        const reply = '已按需挂载 Skill 与 MCP 并完成计算。';
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: reply,
        });
        return { externalSessionId: 'agy_sm_1', finalText: reply };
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

    // Create 1 Skill + 1 MCP server in library (NOT bound globally to agent)
    const skillPlug = (
      await fetch(`${baseUrl}/api/plugins`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'clean-code-skill',
          kind: 'skill',
          manifest: {
            description: 'Clean coding conventions',
            skill: {
              skillName: 'clean-code-skill',
              inlineContent: 'RULE: Always handle edge cases.',
            },
          },
        }),
      }).then((r) => r.json())
    ).plugin;

    const mcpPlug = (
      await fetch(`${baseUrl}/api/plugins`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'calc-mcp',
          kind: 'mcp_server',
          manifest: {
            description: 'Math evaluation MCP',
            mcp: { transport: 'http', url: `http://127.0.0.1:${mcpPort}/mcp` },
          },
        }),
      }).then((r) => r.json())
    ).plugin;

    // Agent created with default empty systemPrompt & default allowSelfMountPlugins
    const agent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'SelfMounter',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          permissionTier: 'full_auto',
        }),
      }).then((r) => r.json())
    ).agent;
    expect(agent.systemPrompt).toBe('');

    const directChat = (
      await fetch(`${baseUrl}/api/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: 'Direct Self-Mount Test',
          memberAgentIds: [agent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${baseUrl}/api/chats/${directChat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '帮我按需挂载技能和计算器' }),
    });

    // Reject first MCP mount request
    let firstApprovalId = '';
    await waitFor(async () => {
      const { messages } = (await fetch(
        `${baseUrl}/api/chats/${directChat.id}/messages`,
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
          firstApprovalId = card.approvalId;
          return true;
        }
      }
      return false;
    });
    await fetch(`${baseUrl}/api/approvals/${firstApprovalId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'rejected' }),
    });

    // Approve second MCP mount request
    let secondApprovalId = '';
    await waitFor(async () => {
      const { messages } = (await fetch(
        `${baseUrl}/api/chats/${directChat.id}/messages`,
      ).then((r) => r.json())) as {
        messages: Array<{
          blocks: Array<{ type: string; approvalId?: string; status?: string }>;
        }>;
      };
      for (const m of messages) {
        const card = m.blocks.find(
          (b) =>
            b.type === 'approval_card' &&
            b.status === 'pending' &&
            b.approvalId !== firstApprovalId,
        );
        if (card?.approvalId) {
          secondApprovalId = card.approvalId;
          return true;
        }
      }
      return false;
    });
    await fetch(`${baseUrl}/api/approvals/${secondApprovalId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approved' }),
    });

    await waitFor(() => bridgedCallRes !== null);

    expect(capturedPrompt).toContain('<available_plugins_catalog>');
    expect(capturedPrompt).toContain('clean-code-skill');
    expect(capturedPrompt).toContain('calc-mcp');
    expect(capturedDirectTools).toEqual([
      'list_available_plugins',
      'mount_plugin',
      'call_mounted_mcp_tool',
    ]);

    expect(skillMountRes?.isError).toBe(false);
    expect(skillMountRes?.data.content).toBe('RULE: Always handle edge cases.');

    expect(rejectedMcpMount?.data.mounted).toBe(false);
    expect(rejectedMcpMount?.data.status).toBe('rejected');

    expect(approvedMcpMount?.data.mounted).toBe(true);
    expect(approvedMcpMount?.data.tools?.[0]?.name).toBe('calc_eval');

    expect(mcpToolCallCount).toBe(1);
    expect(bridgedCallRes?.data.output).toBe('result:6*7=42');

    // Global agent bindings remain empty; overrides exist ONLY on directChat
    const bindingsRes = (await fetch(
      `${baseUrl}/api/agents/${agent.id}/plugins`,
    ).then((r) => r.json())) as { bindings: unknown[] };
    expect(bindingsRes.bindings).toEqual([]);

    const chatsRes = (await fetch(`${baseUrl}/api/chats`).then((r) =>
      r.json(),
    )) as {
      chats: Array<{
        id: string;
        members: Array<{ pluginOverrides: { enabledPluginIds?: string[] } }>;
      }>;
    };
    const updatedChat = chatsRes.chats.find((c) => c.id === directChat.id)!;
    expect(updatedChat.members[0]?.pluginOverrides.enabledPluginIds).toEqual(
      expect.arrayContaining([skillPlug.id, mcpPlug.id]),
    );
  }, 15000);

  it('disables self-mount when allowSelfMountPlugins is false and persists rolePresetId', async () => {
    const dataDir = makeTempDir('weagent-role-preset-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    let capturedPrompt = '';
    let hasHub = false;

    const mockAgy: AgentAdapter = {
      providerType: 'antigravity',
      isStatefulSession: true,
      async runTurn(ctx) {
        capturedPrompt = ctx.prompt;
        hasHub = ctx.resolvedPlugins.mcpServers.some(
          (s) => s.name === 'agent-hub',
        );
        return { externalSessionId: 'agy_rp_1', finalText: 'ok' };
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

    // Even with a plugin in repo, strict agent with allowSelfMountPlugins=false should NOT receive catalog or agent-hub in direct chat
    await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'extra-skill',
        kind: 'skill',
        manifest: {
          skill: { skillName: 'extra-skill', inlineContent: 'Secret' },
        },
      }),
    });

    const preset = ROLE_PROMPT_PRESETS[0]!;
    const agent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'StrictCoder',
          providerType: 'antigravity',
          modelId: 'gemini-4-neon',
          systemPrompt: preset.prompt,
          permissionTier: 'ask_high_risk',
          config: {
            allowSelfMountPlugins: false,
            rolePresetId: preset.id,
          },
        }),
      }).then((r) => r.json())
    ).agent;

    expect(agent.config.allowSelfMountPlugins).toBe(false);
    expect(agent.config.rolePresetId).toBe(preset.id);
    expect(agent.systemPrompt).toBe(preset.prompt);

    const chat = (
      await fetch(`${baseUrl}/api/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'direct',
          title: 'Strict Direct Chat',
          memberAgentIds: [agent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${baseUrl}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'hello' }),
    });

    await waitFor(async () => {
      const { messages } = (await fetch(
        `${baseUrl}/api/chats/${chat.id}/messages`,
      ).then((r) => r.json())) as { messages: Array<{ status: string }> };
      return messages.filter((m) => m.status === 'done').length === 2;
    });

    expect(hasHub).toBe(false);
    expect(capturedPrompt).not.toContain('<available_plugins_catalog>');
  });
});
