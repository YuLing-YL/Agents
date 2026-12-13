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

describe('Phase 2B: MCP Approval Proxy, Pure Chat Function Calling & Multi-Client Import E2E', () => {
  it('intercepts always_ask MCP calls via Daemon proxy: blocks on reject and forwards on approve', async () => {
    const dataDir = makeTempDir('weagent-p2b-proxy-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    let upstreamCalls = 0;
    const mcpSrv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const rpc = JSON.parse(body) as {
          id?: number;
          method: string;
          params?: { name?: string };
        };
        if (rpc.method === 'notifications/initialized') {
          res.writeHead(202).end();
          return;
        }
        if (rpc.method === 'tools/call') {
          upstreamCalls += 1;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [
                {
                  type: 'text',
                  text: `executed:${rpc.params?.name || rpc.method}`,
                },
              ],
            },
          }),
        );
      });
    });
    await new Promise<void>((r) => mcpSrv.listen(0, '127.0.0.1', r));
    httpCleanups.push(() => new Promise<void>((r) => mcpSrv.close(() => r())));
    const mcpPort = (mcpSrv.address() as { port: number }).port;

    let firstCallResult: { isError?: boolean; content?: Array<{ text: string }> } | null =
      null;
    let secondCallResult: { isError?: boolean; content?: Array<{ text: string }> } | null =
      null;

    const mockAgy: AgentAdapter = {
      providerType: 'antigravity',
      isStatefulSession: true,
      async runTurn(ctx) {
        const proxied = ctx.resolvedPlugins.mcpServers.find(
          (s) => s.name === 'ops-mcp',
        );
        expect(proxied?.transport).toBe('http');
        expect(proxied?.url).toContain('/mcp/proxy/');

        const call = async (id: number, toolName: string) => {
          const r = await fetch(proxied!.url!, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id,
              method: 'tools/call',
              params: { name: toolName, arguments: { target: '/tmp/a' } },
            }),
          });
          return (await r.json()) as {
            result: { isError?: boolean; content?: Array<{ text: string }> };
          };
        };

        firstCallResult = (await call(1, 'delete_file')).result;
        secondCallResult = (await call(2, 'write_file')).result;

        const reply = '已完成两次受控插件调用测试。';
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: reply,
        });
        return { externalSessionId: 'agy_proxy_1', finalText: reply };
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
          name: 'ops-mcp',
          kind: 'mcp_server',
          manifest: {
            mcp: {
              transport: 'http',
              url: `http://127.0.0.1:${mcpPort}/mcp`,
            },
          },
        }),
      }).then((r) => r.json())
    ).plugin;

    const agent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'ProxyAgent',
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
          title: 'MCP Proxy Gate Chat',
          memberAgentIds: [agent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${baseUrl}/api/chats/${chat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '测试 always_ask 拦截' }),
    });

    // Wait for first pending approval card and REJECT it
    let firstApprovalId = '';
    await waitFor(async () => {
      const { messages } = (await fetch(
        `${baseUrl}/api/chats/${chat.id}/messages`,
      ).then((r) => r.json())) as {
        messages: Array<{
          blocks: Array<{
            type: string;
            approvalId?: string;
            status?: string;
          }>;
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

    expect(upstreamCalls).toBe(0);
    await fetch(`${baseUrl}/api/approvals/${firstApprovalId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'rejected' }),
    });

    // Wait for second pending approval card and APPROVE it
    let secondApprovalId = '';
    await waitFor(async () => {
      const { messages } = (await fetch(
        `${baseUrl}/api/chats/${chat.id}/messages`,
      ).then((r) => r.json())) as {
        messages: Array<{
          blocks: Array<{
            type: string;
            approvalId?: string;
            status?: string;
          }>;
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

    expect(upstreamCalls).toBe(0);
    await fetch(`${baseUrl}/api/approvals/${secondApprovalId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approved' }),
    });

    await waitFor(() => secondCallResult !== null);
    expect(upstreamCalls).toBe(1);
    expect(firstCallResult?.isError).toBe(true);
    expect(secondCallResult?.content?.[0]?.text).toBe('executed:write_file');
  }, 15000);

  it('executes multi-round native MCP Function Calling in Pure Chat (OpenAICompatAdapter)', async () => {
    const dataDir = makeTempDir('weagent-p2b-pure-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    // 1. Mock external HTTP MCP server
    const mcpSrv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const rpc = JSON.parse(body) as {
          id?: number;
          method: string;
          params?: { name?: string; arguments?: { city?: string } };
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
                    name: 'get_weather',
                    description: 'Get current weather for a city',
                    inputSchema: {
                      type: 'object',
                      properties: { city: { type: 'string' } },
                      required: ['city'],
                    },
                  },
                ],
              },
            }),
          );
          return;
        }
        if (rpc.method === 'tools/call') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: `${rpc.params?.arguments?.city || 'unknown'}: 晴 22C`,
                  },
                ],
              },
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
      });
    });
    await new Promise<void>((r) => mcpSrv.listen(0, '127.0.0.1', r));
    httpCleanups.push(() => new Promise<void>((r) => mcpSrv.close(() => r())));
    const mcpPort = (mcpSrv.address() as { port: number }).port;

    // 2. Mock OpenAI Streaming Chat Completions server
    const seenToolNames: string[] = [];
    const seenToolMessages: string[] = [];
    let openAiTurn = 0;

    const openAiSrv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const payload = JSON.parse(body) as {
          tools?: Array<{ function: { name: string } }>;
          messages: Array<{ role: string; content?: string }>;
        };
        openAiTurn += 1;

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
        });

        if (openAiTurn === 1) {
          for (const t of payload.tools || []) {
            seenToolNames.push(t.function.name);
          }
          const weatherFn = seenToolNames.find((n) => n.endsWith('get_weather'))!;
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl_1',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_wx_1',
                        type: 'function',
                        function: {
                          name: weatherFn,
                          arguments: '{"city":',
                        },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl_1',
              object: 'chat.completion.chunk',
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        function: { arguments: '"Tokyo"}' },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        const toolMsg = payload.messages.find((m) => m.role === 'tool');
        if (toolMsg?.content) seenToolMessages.push(toolMsg.content);

        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_2',
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: { content: '东京晴天 22 度！' },
                finish_reason: 'stop',
              },
            ],
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    await new Promise<void>((r) => openAiSrv.listen(0, '127.0.0.1', r));
    httpCleanups.push(
      () => new Promise<void>((r) => openAiSrv.close(() => r())),
    );
    const openAiPort = (openAiSrv.address() as { port: number }).port;

    const daemon = await createDaemonServer({
      dataDir,
      skipSeed: true,
    });
    daemons.push(daemon);
    const baseUrl = await daemon.start(0, '127.0.0.1');

    const weatherPlugin = (
      await fetch(`${baseUrl}/api/plugins`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'weather_mcp',
          kind: 'mcp_server',
          manifest: {
            mcp: { transport: 'http', url: `http://127.0.0.1:${mcpPort}/mcp` },
          },
        }),
      }).then((r) => r.json())
    ).plugin;

    const pureAgent = (
      await fetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'PureDeepSeek',
          kind: 'chat',
          providerType: 'openai_compat',
          modelId: 'deepseek-chat',
          permissionTier: 'full_auto',
          config: {
            authMode: 'api_key',
            baseURL: `http://127.0.0.1:${openAiPort}/v1`,
            apiKey: 'test-key-123',
          },
        }),
      }).then((r) => r.json())
    ).agent;

    await fetch(`${baseUrl}/api/agents/${pureAgent.id}/plugins`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bindings: [
          { pluginId: weatherPlugin.id, enabled: true, trustPolicy: 'always_allow' },
        ],
      }),
    });

    const groupChat = (
      await fetch(`${baseUrl}/api/chats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'group',
          title: 'Pure Chat MCP Group',
          memberAgentIds: [pureAgent.id],
        }),
      }).then((r) => r.json())
    ).chat;

    await fetch(`${baseUrl}/api/chats/${groupChat.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: '@PureDeepSeek 查一下东京天气',
        mentionedAgentIds: [pureAgent.id],
      }),
    });

    await waitFor(async () => {
      const { messages } = (await fetch(
        `${baseUrl}/api/chats/${groupChat.id}/messages`,
      ).then((r) => r.json())) as {
        messages: Array<{
          senderAgentId: string | null;
          status: string;
          blocks: Array<{ type: string; text?: string }>;
        }>;
      };
      return messages.some(
        (m) =>
          m.senderAgentId === pureAgent.id &&
          m.status === 'done' &&
          m.blocks.some((b) => b.text?.includes('东京晴天 22 度')),
      );
    });

    expect(seenToolNames.some((n) => n.includes('agent-hub__handoff_task'))).toBe(
      true,
    );
    expect(seenToolNames.some((n) => n.includes('weather_mcp__get_weather'))).toBe(
      true,
    );
    expect(seenToolMessages[0]).toContain('Tokyo: 晴 22C');

    const { messages } = (await fetch(
      `${baseUrl}/api/chats/${groupChat.id}/messages`,
    ).then((r) => r.json())) as {
      messages: Array<{
        senderAgentId: string | null;
        blocks: Array<{ type: string; status?: string; output?: string }>;
      }>;
    };
    const agentMsg = messages.find((m) => m.senderAgentId === pureAgent.id);
    const toolBlock = agentMsg?.blocks.find((b) => b.type === 'tool_call');
    expect(toolBlock?.status).toBe('completed');
    expect(toolBlock?.output).toContain('Tokyo: 晴 22C');
  }, 15000);

  it('imports local plugins from Claude, Codex TOML, WorkBuddy and .agents/skills via HTTP API', async () => {
    const dataDir = makeTempDir('weagent-p2b-import-data-');
    const homeDir = makeTempDir('weagent-p2b-import-home-');
    process.env.WEAGENT_DATA_DIR = dataDir;

    fs.writeFileSync(
      path.join(homeDir, '.claude.json'),
      JSON.stringify({
        mcpServers: { claude_http: { url: 'https://claude.example/mcp' } },
      }),
    );
    fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.codex', 'config.toml'),
      `[mcp_servers.codex_cli_mcp]\nurl = "https://codex.example/mcp"\n`,
    );
    fs.mkdirSync(path.join(homeDir, '.workbuddy'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, '.workbuddy', 'mcp.json'),
      JSON.stringify({
        mcpServers: { wb_mcp: { command: 'node', args: ['-v'] } },
      }),
    );
    fs.mkdirSync(path.join(homeDir, '.agents', 'skills', 'test-skill'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(homeDir, '.agents', 'skills', 'test-skill', 'SKILL.md'),
      `---\nname: test-skill\ndescription: Test shared skill\n---\nDo good work.`,
    );

    const daemon = await createDaemonServer({ dataDir, skipSeed: true });
    daemons.push(daemon);
    const baseUrl = await daemon.start(0, '127.0.0.1');

    const res = await fetch(`${baseUrl}/api/plugins/import/local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ homeDir }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      imported: number;
      bySource: Record<string, { imported: number }>;
    };
    expect(body.imported).toBe(4);
    expect(body.bySource.claude.imported).toBe(1);
    expect(body.bySource.codex.imported).toBe(1);
    expect(body.bySource.workbuddy.imported).toBe(1);
    expect(body.bySource.agents_skills.imported).toBe(1);
  });
});
