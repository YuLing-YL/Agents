import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { Artifact, ChatMember, ResolvedMcpServer } from '@weagent/shared';
import { McpClientPool } from './client-pool.js';
import { McpProxyManager } from './proxy.js';
import { handleMcpJsonRpcRequest } from './server.js';
import type { AgentHubToolDeps } from './tools.js';
import { McpUpstreamClient } from './upstream-client.js';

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

  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it('connects to HTTP SSE and Stdio MCP upstream servers', async () => {
    // 1. Mock HTTP MCP returning SSE frames on tools/list & JSON on callTool
    const httpServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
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
        if (rpc.method === 'initialize') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'mcp-session-id': 'sess_http_1',
          });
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
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                tools: [
                  {
                    name: 'sse_ping',
                    description: 'ping over sse',
                    inputSchema: { type: 'object', properties: {} },
                  },
                ],
              },
            })}\n\n`,
          );
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [{ type: 'text', text: `called:${rpc.params?.name}` }],
            },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    cleanups.push(
      () => new Promise<void>((resolve) => httpServer.close(() => resolve())),
    );
    const addr = httpServer.address() as { port: number };

    const httpClient = new McpUpstreamClient({
      pluginId: 'plug_http',
      name: 'http-sse-test',
      trustPolicy: 'always_allow',
      transport: 'http',
      url: `http://127.0.0.1:${addr.port}/mcp`,
    });
    cleanups.push(() => httpClient.dispose());

    const httpTools = await httpClient.listTools();
    expect(httpTools.map((t) => t.name)).toEqual(['sse_ping']);
    const httpOutcome = await httpClient.callTool('sse_ping', {});
    expect(httpOutcome.contentText).toBe('called:sse_ping');

    // 2. Mock Stdio MCP via node -e
    const stdioScript = [
      'process.stdin.setEncoding("utf8");',
      'let buf="";',
      'process.stdin.on("data",(c)=>{buf+=c;const lines=buf.split("\\n");buf=lines.pop()||"";for(const l of lines){if(!l.trim())continue;const m=JSON.parse(l);if(m.id===undefined)continue;if(m.method==="initialize"){process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{capabilities:{}}})+"\\n");}else if(m.method==="tools/list"){process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{tools:[{name:"stdio_echo",inputSchema:{type:"object"}}]}})+"\\n");}else{process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{content:[{type:"text",text:"stdio:"+JSON.stringify(m.params?.arguments||{})}]}})+"\\n");}}});',
    ].join('');

    const stdioClient = new McpUpstreamClient({
      pluginId: 'plug_stdio',
      name: 'stdio-test',
      trustPolicy: 'always_allow',
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', stdioScript],
    });
    cleanups.push(() => stdioClient.dispose());

    const stdioTools = await stdioClient.listTools();
    expect(stdioTools.map((t) => t.name)).toEqual(['stdio_echo']);
    const stdioOutcome = await stdioClient.callTool('stdio_echo', { msg: 'hi' });
    expect(stdioOutcome.contentText).toBe('stdio:{"msg":"hi"}');
  });

  it('enforces always_ask vs always_allow in McpProxyManager', async () => {
    let upstreamCallCount = 0;
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const rpc = JSON.parse(body) as { id?: number; method: string };
        if (rpc.method === 'tools/call') {
          upstreamCallCount += 1;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { content: [{ type: 'text', text: 'ok' }] },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => srv.close(() => resolve())));
    const addr = srv.address() as { port: number };

    const manager = new McpProxyManager();
    cleanups.push(() => manager.disposeAll());

    let policy: ResolvedMcpServer['trustPolicy'] = 'always_ask';
    let nextDecision: 'approved' | 'rejected' = 'rejected';

    const deps = {
      resolveUpstream: () => ({
        server: {
          pluginId: 'p_1',
          name: 'danger-mcp',
          trustPolicy: policy,
          transport: 'http' as const,
          url: `http://127.0.0.1:${addr.port}/mcp`,
        },
      }),
      requestPluginApproval: async () => nextDecision,
    };

    const ctx = {
      pluginId: 'p_1',
      chatId: 'chat_1',
      agentProfileId: 'agent_1',
    };

    // Rejected -> blocked before reaching upstream
    const rejectedRes = await manager.handleProxyJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'delete_prod', arguments: {} },
      },
      ctx,
      deps,
    );
    expect(upstreamCallCount).toBe(0);
    expect((rejectedRes.body?.result as { isError?: boolean }).isError).toBe(true);

    // Approved -> forwarded to upstream
    nextDecision = 'approved';
    const approvedRes = await manager.handleProxyJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'delete_prod', arguments: {} },
      },
      ctx,
      deps,
    );
    expect(upstreamCallCount).toBe(1);
    expect((approvedRes.body?.result as { content: Array<{ text: string }> }).content[0].text).toBe('ok');

    // always_allow -> bypasses approval completely
    policy = 'always_allow';
    nextDecision = 'rejected';
    await manager.handleProxyJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'safe_read', arguments: {} },
      },
      ctx,
      deps,
    );
    expect(upstreamCallCount).toBe(2);
  });

  it('dynamically filters tools/list for direct vs group & self-mount permissions and runs self-mount tools', async () => {
    const deps: AgentHubToolDeps = {
      getChatMembers: () => members,
      scheduleHandoff: () => ({
        accepted: false,
        toAgentId: '',
        toAgentName: '',
        requiresApproval: false,
        message: 'noop',
      }),
      postMessage: () => ({ messageId: 'm1', createdAt: 1 }),
      listProjectArtifacts: () => [],
      readArtifact: () => null,
      getChatType: (chatId) => (chatId === 'direct_1' ? 'direct' : 'group'),
      isSelfMountAllowed: (agentId) => agentId === 'agent_codex',
      listAvailablePlugins: () => [
        {
          id: 'p_skill',
          name: 'tdd-skill',
          kind: 'skill',
          description: 'TDD discipline',
          mounted: false,
        },
      ],
      mountPlugin: async ({ pluginIdOrName }) => ({
        mounted: true,
        kind: 'skill',
        pluginId: pluginIdOrName,
        name: 'tdd-skill',
        content: 'Write failing test first.',
        status: 'mounted',
        message: 'Mounted skill',
      }),
      callMountedMcpTool: async ({ toolName }) => ({
        ok: true,
        contentText: `ran:${toolName}`,
      }),
    };

    // Direct chat + selfMount allowed -> ONLY 3 self-mount tools
    const directList = await handleMcpJsonRpcRequest(
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { chatId: 'direct_1', agentProfileId: 'agent_codex' },
      deps,
    );
    expect(
      (directList.body?.result as { tools: Array<{ name: string }> }).tools.map(
        (t) => t.name,
      ),
    ).toEqual([
      'list_available_plugins',
      'mount_plugin',
      'call_mounted_mcp_tool',
    ]);

    // Group chat + selfMount disallowed -> ONLY 5 group tools
    const restrictedGroupList = await handleMcpJsonRpcRequest(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { chatId: 'group_1', agentProfileId: 'agent_agy' },
      deps,
    );
    expect(
      (
        restrictedGroupList.body?.result as { tools: Array<{ name: string }> }
      ).tools.map((t) => t.name),
    ).toHaveLength(5);

    // Rejected when disabled
    const blockedMount = await handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'mount_plugin', arguments: { plugin_id: 'p_skill' } },
      },
      { chatId: 'group_1', agentProfileId: 'agent_agy' },
      deps,
    );
    expect((blockedMount.body?.result as { isError?: boolean }).isError).toBe(true);

    // Allowed execution
    const okMount = await handleMcpJsonRpcRequest(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'mount_plugin', arguments: { plugin_id: 'p_skill' } },
      },
      { chatId: 'direct_1', agentProfileId: 'agent_codex' },
      deps,
    );
    expect((okMount.body?.result as { isError?: boolean }).isError).toBe(false);
    const parsedMount = JSON.parse(
      (okMount.body?.result as { content: Array<{ text: string }> }).content[0].text,
    );
    expect(parsedMount.content).toBe('Write failing test first.');
  });

  it('reuses stdio child PID across pooled calls and evicts idle clients after TTL', async () => {
    const stdioScript = [
      'process.stdin.setEncoding("utf8");',
      'let buf="";',
      'process.stdin.on("data",(c)=>{buf+=c;const lines=buf.split("\\n");buf=lines.pop()||"";for(const l of lines){if(!l.trim())continue;const m=JSON.parse(l);if(m.id===undefined)continue;if(m.method==="initialize"){process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{capabilities:{}}})+"\\n");}else{process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{content:[{type:"text",text:String(process.pid)}]}})+"\\n");}}});',
    ].join('');

    const pool = new McpClientPool(180);
    cleanups.push(() => pool.disposeAll());

    const server: ResolvedMcpServer = {
      pluginId: 'plug_pool',
      name: 'pool-stdio',
      trustPolicy: 'always_allow',
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', stdioScript],
    };

    const c1 = pool.getOrCreate('k1', server);
    const r1 = await c1.callTool('echo_pid', {});
    const pid1 = c1.getStdioPid();
    expect(pid1).toBeTruthy();

    const c2 = pool.getOrCreate('k1', server);
    expect(c2).toBe(c1);
    const r2 = await c2.callTool('echo_pid', {});
    expect(r2.contentText).toBe(r1.contentText);

    await new Promise((r) => setTimeout(r, 260));
    expect(pool.size()).toBe(0);
  });
});
