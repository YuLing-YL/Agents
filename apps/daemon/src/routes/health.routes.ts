import type { FastifyInstance } from 'fastify';
import type { AdapterHealth, HealthResponse, ProviderType } from '@weagent/shared';
import type { DaemonContext } from '../context.js';
import { providerEnum } from './schemas.js';

const HEALTH_CACHE_TTL_MS = 60_000;

export async function registerHealthRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
): Promise<void> {
  let cachedProviders: AdapterHealth[] = [];
  let cachedProvidersAt = 0;
  let refreshingPromise: Promise<AdapterHealth[]> | null = null;

  const refreshProvidersHealth = (): Promise<AdapterHealth[]> => {
    if (refreshingPromise) return refreshingPromise;
    refreshingPromise = ctx.adapters
      .listHealth()
      .then((list) => {
        cachedProviders = list;
        cachedProvidersAt = Date.now();
        return list;
      })
      .catch(() => cachedProviders)
      .finally(() => {
        refreshingPromise = null;
      });
    return refreshingPromise;
  };

  app.get('/api/health', async (): Promise<HealthResponse> => {
    if (
      cachedProviders.length === 0 ||
      Date.now() - cachedProvidersAt > HEALTH_CACHE_TTL_MS
    ) {
      void refreshProvidersHealth();
    }
    return {
      ok: true,
      version: '0.1.0',
      dataDir: ctx.dataDir,
      uptimeSeconds: Math.floor((Date.now() - ctx.startedAt) / 1000),
      activeRuns: ctx.orchestrator.getActiveRunCount(),
      activeRunsByChat: ctx.orchestrator.getActiveRunIdsByChat(),
      providers: cachedProviders,
    };
  });

  app.get('/api/providers/health', async () => {
    const providers =
      cachedProviders.length > 0 &&
      Date.now() - cachedProvidersAt <= HEALTH_CACHE_TTL_MS
        ? cachedProviders
        : await refreshProvidersHealth();
    return { providers };
  });

  app.get<{ Params: { providerType: string } }>(
    '/api/providers/:providerType/models',
    async (req, reply) => {
      const parsed = providerEnum.safeParse(req.params.providerType);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: `未知引擎类型: ${req.params.providerType}` });
      }
      const models = await ctx.adapters.listModelsForProvider(
        parsed.data as ProviderType,
      );
      return {
        providerType: parsed.data as ProviderType,
        models,
        fetchedAt: Date.now(),
      };
    },
  );
}
