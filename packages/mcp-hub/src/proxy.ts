import type { PermissionTier, ResolvedMcpServer } from '@weagent/shared';
import type { McpJsonRpcRequest, McpJsonRpcResponse } from './server.js';
import {
  buildServerFingerprint,
  McpUpstreamClient,
} from './upstream-client.js';

export interface McpProxyContext {
  pluginId: string;
  chatId: string;
  agentProfileId: string;
  runId?: string;
}

export interface McpProxyDeps {
  resolveUpstream: (ctx: McpProxyContext) => {
    server: ResolvedMcpServer;
    effectiveTier?: PermissionTier;
  } | null;
  requestPluginApproval: (input: {
    chatId: string;
    agentProfileId: string;
    runId?: string;
    pluginId: string;
    pluginName: string;
    toolName: string;
    toolArgs: unknown;
  }) => Promise<'approved' | 'rejected'>;
}

export function shouldRequirePluginApproval(
  server: ResolvedMcpServer,
  effectiveTier?: PermissionTier,
): boolean {
  if (server.trustPolicy === 'always_ask') return true;
  if (server.trustPolicy === 'inherit' && effectiveTier === 'ask_all_writes') {
    return true;
  }
  return false;
}

export class McpProxyManager {
  private readonly clients = new Map<
    string,
    { fingerprint: string; client: McpUpstreamClient }
  >();

  private getOrCreateClient(
    pluginId: string,
    server: ResolvedMcpServer,
  ): McpUpstreamClient {
    const fingerprint = buildServerFingerprint(server);
    const existing = this.clients.get(pluginId);
    if (existing && existing.fingerprint === fingerprint) {
      return existing.client;
    }
    if (existing) {
      void existing.client.dispose();
    }
    const client = new McpUpstreamClient(server);
    this.clients.set(pluginId, { fingerprint, client });
    return client;
  }

  async handleProxyJsonRpcRequest(
    rawBody: unknown,
    ctx: McpProxyContext,
    deps: McpProxyDeps,
  ): Promise<{ statusCode: number; body: McpJsonRpcResponse | null }> {
    if (!rawBody || typeof rawBody !== 'object') {
      return {
        statusCode: 400,
        body: {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid JSON-RPC request body' },
        },
      };
    }

    const req = rawBody as McpJsonRpcRequest;
    const id = req.id !== undefined ? req.id : null;
    const method = req.method || '';

    const resolved = deps.resolveUpstream(ctx);
    if (!resolved) {
      if (
        method.startsWith('notifications/') ||
        (req.id === undefined && method === 'initialized')
      ) {
        return { statusCode: 202, body: null };
      }
      return {
        statusCode: 404,
        body: {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32004,
            message: `Plugin MCP server "${ctx.pluginId}" not active for this session`,
          },
        },
      };
    }

    if (
      method.startsWith('notifications/') ||
      (req.id === undefined && method === 'initialized')
    ) {
      const client = this.getOrCreateClient(ctx.pluginId, resolved.server);
      try {
        await client.forwardRawJsonRpc(req as Record<string, unknown>);
      } catch {
        // ignore upstream notification delivery failure
      }
      return { statusCode: 202, body: null };
    }

    if (
      method === 'tools/call' &&
      shouldRequirePluginApproval(resolved.server, resolved.effectiveTier)
    ) {
      const toolName = String(req.params?.name || '');
      const toolArgs = req.params?.arguments ?? {};
      const decision = await deps.requestPluginApproval({
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfileId,
        runId: ctx.runId,
        pluginId: resolved.server.pluginId,
        pluginName: resolved.server.name,
        toolName,
        toolArgs,
      });

      if (decision === 'rejected') {
        return {
          statusCode: 200,
          body: {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: `用户拒绝了插件「${resolved.server.name}」的工具调用 (${toolName})`,
                },
              ],
              isError: true,
            },
          },
        };
      }
    }

    try {
      const client = this.getOrCreateClient(ctx.pluginId, resolved.server);
      const upstreamRes = await client.forwardRawJsonRpc(
        req as Record<string, unknown>,
      );
      if (!upstreamRes) {
        return { statusCode: 202, body: null };
      }
      return { statusCode: 200, body: upstreamRes };
    } catch (err) {
      return {
        statusCode: 502,
        body: {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32000,
            message: err instanceof Error ? err.message : String(err),
          },
        },
      };
    }
  }

  async disposeAll(): Promise<void> {
    const disposals = Array.from(this.clients.values()).map((entry) =>
      entry.client.dispose(),
    );
    this.clients.clear();
    await Promise.allSettled(disposals);
  }
}
