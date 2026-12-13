import type { McpProxyManager } from '@weagent/mcp-hub';
import type { FastifyInstance } from 'fastify';
import type { DaemonContext } from '../context.js';

interface ProxyQuery {
  chatId?: string;
  agentId?: string;
  agentProfileId?: string;
  runId?: string;
}

export async function registerMcpProxyRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
  proxyManager: McpProxyManager,
): Promise<void> {
  app.get<{ Params: { pluginId: string } }>(
    '/mcp/proxy/:pluginId',
    async (req, reply) => {
      const accept = String(req.headers.accept || '');
      if (accept.includes('text/event-stream')) {
        return reply.code(405).send({ error: 'SSE stream not supported on GET' });
      }
      return {
        ok: true,
        pluginId: req.params.pluginId,
        transport: 'streamable-http-proxy',
      };
    },
  );

  app.post<{ Params: { pluginId: string }; Querystring: ProxyQuery }>(
    '/mcp/proxy/:pluginId',
    async (req, reply) => {
      const chatId =
        req.query.chatId ||
        (typeof req.headers['x-weagent-chat-id'] === 'string'
          ? req.headers['x-weagent-chat-id']
          : '');
      const agentProfileId =
        req.query.agentProfileId ||
        req.query.agentId ||
        (typeof req.headers['x-weagent-agent-id'] === 'string'
          ? req.headers['x-weagent-agent-id']
          : '');
      const runId =
        req.query.runId ||
        (typeof req.headers['x-weagent-run-id'] === 'string'
          ? req.headers['x-weagent-run-id']
          : undefined);

      if (!chatId || !agentProfileId) {
        return reply.code(400).send({
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32602,
            message: 'Missing required chatId or agentId query parameter',
          },
        });
      }

      const res = await proxyManager.handleProxyJsonRpcRequest(
        req.body,
        {
          pluginId: req.params.pluginId,
          chatId,
          agentProfileId,
          runId,
        },
        ctx.orchestrator.getMcpProxyDeps(),
      );

      if (res.body === null) {
        return reply.code(res.statusCode).send();
      }
      return reply.code(res.statusCode).send(res.body);
    },
  );
}
