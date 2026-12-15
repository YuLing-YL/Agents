import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  AdapterRegistry,
  checkAllCliAuthStatuses,
  type AgentAdapter,
} from '@weagent/adapters';
import { McpProxyManager } from '@weagent/mcp-hub';
import { ChatOrchestrator } from '@weagent/orchestrator';
import type { ProviderType, UnifiedEvent } from '@weagent/shared';
import {
  createRepositories,
  createSecretStore,
  openDatabase,
  seedInitialDataIfEmpty,
} from '@weagent/storage';
import type { DaemonContext } from './context.js';
import { registerAgentRoutes } from './routes/agents.routes.js';
import { registerApprovalRoutes } from './routes/approvals.routes.js';
import { registerArtifactRoutes } from './routes/artifacts.routes.js';
import { registerAuthStatusRoutes } from './routes/auth-status.routes.js';
import { registerChatRoutes } from './routes/chats.routes.js';
import { registerDiscoveryRoutes } from './routes/discovery.routes.js';
import { registerHandoffRoutes } from './routes/handoffs.routes.js';
import { registerHealthRoutes } from './routes/health.routes.js';
import { registerMcpHubRoutes } from './routes/mcp-hub.routes.js';
import { registerMcpProxyRoutes } from './routes/mcp-proxy.routes.js';
import { registerMessageRoutes } from './routes/messages.routes.js';
import { registerPluginRoutes } from './routes/plugins.routes.js';
import { registerProjectRoutes } from './routes/projects.routes.js';

export interface DaemonServerOptions {
  dataDir?: string;
  customAdapters?: Partial<Record<ProviderType, AgentAdapter>>;
  skipSeed?: boolean;
  skipStartupAuthWarmup?: boolean;
  checkCliAuthStatuses?: typeof checkAllCliAuthStatuses;
}

export interface DaemonServerInstance {
  app: FastifyInstance;
  ctx: DaemonContext;
  start: (port?: number, host?: string) => Promise<string>;
  stop: () => Promise<void>;
}

export async function createDaemonServer(
  options: DaemonServerOptions = {},
): Promise<DaemonServerInstance> {
  const dbHandle = openDatabase(options.dataDir);
  const secretStore = createSecretStore(dbHandle.dataDir);
  const repos = createRepositories(dbHandle, secretStore);

  if (!options.skipSeed) {
    seedInitialDataIfEmpty(repos);
  }
  repos.messages.abortStaleStreamingMessages();
  repos.messages.abortStalePendingApprovals();
  repos.handoffs.abortStalePendingHandoffs();

  const adapters = new AdapterRegistry(options.customAdapters);
  const orchestrator = new ChatOrchestrator(
    repos,
    secretStore,
    adapters,
    dbHandle.dataDir,
  );

  const ctx: DaemonContext = {
    dataDir: dbHandle.dataDir,
    startedAt: Date.now(),
    repos,
    secretStore,
    adapters,
    orchestrator,
  };

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  const clients = new Set<{
    readyState: number;
    send: (data: string) => void;
    close: () => void;
  }>();
  const broadcastEvent = (event: UnifiedEvent) => {
    const payload = JSON.stringify(event);
    for (const ws of clients) {
      if (ws.readyState === 1) {
        ws.send(payload);
      }
    }
  };
  const unsubscribe = orchestrator.onEvent(broadcastEvent);

  app.get('/ws', { websocket: true }, (socket) => {
    clients.add(socket);
    socket.send(
      JSON.stringify({
        type: 'hello',
        serverTime: Date.now(),
        version: '0.1.0',
      } satisfies UnifiedEvent),
    );

    socket.on('message', (raw: { toString(): string }) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string };
        if (msg.type === 'ping') {
          socket.send(
            JSON.stringify({
              type: 'pong',
              serverTime: Date.now(),
            } satisfies UnifiedEvent),
          );
        }
      } catch {
        // ignore invalid frames
      }
    });

    socket.on('close', () => {
      clients.delete(socket);
    });
  });

  await registerHealthRoutes(app, ctx);
  const skipStartupAuthWarmup =
    options.skipStartupAuthWarmup ?? Boolean(process.env.VITEST);
  const authStatusCtrl = await registerAuthStatusRoutes(app, {
    checkCliAuthStatuses:
      options.checkCliAuthStatuses ?? checkAllCliAuthStatuses,
    broadcast: broadcastEvent,
    skipAutoRefresh: skipStartupAuthWarmup,
  });
  await registerProjectRoutes(app, ctx);
  await registerAgentRoutes(app, ctx);
  await registerChatRoutes(app, ctx);
  await registerMessageRoutes(app, ctx);
  await registerApprovalRoutes(app, ctx);
  await registerHandoffRoutes(app, ctx);
  await registerArtifactRoutes(app, ctx);
  await registerPluginRoutes(app, ctx);
  await registerDiscoveryRoutes(app, ctx);
  await registerMcpHubRoutes(app, ctx);
  const proxyManager = new McpProxyManager();
  await registerMcpProxyRoutes(app, ctx, proxyManager);

  return {
    app,
    ctx,
    start: async (port = 4789, host = '127.0.0.1') => {
      const address = await app.listen({ port, host });
      orchestrator.setAgentHubBaseUrl(address);
      if (!skipStartupAuthWarmup) {
        void authStatusCtrl.refresh(true);
      }
      return address;
    },
    stop: async () => {
      unsubscribe();
      for (const ws of clients) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      clients.clear();
      await orchestrator.abortAll();
      await orchestrator.dispose();
      await proxyManager.disposeAll();
      await adapters.disposeAll();
      await app.close();
      dbHandle.close();
    },
  };
}
