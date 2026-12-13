import type { FastifyInstance } from 'fastify';
import type { AdapterHealth, HealthResponse, ProviderType } from '@weagent/shared';
import type { DaemonContext } from '../context.js';

const HEALTH_CACHE_TTL_MS = 60_000;

const VALID_PROVIDERS = new Set<string>([
  'antigravity',
  'workbuddy',
  'deepseek_harness',
  'doubao_cli',
  'codex',
  'claude',
  'gemini',
  'openai_compat',
  'desktop_bridge',
]);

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

  app.get('/api/providers/antigravity/models', async () => {
    return { models: await ctx.adapters.listAntigravityModels() };
  });

  app.get<{ Params: { providerType: string } }>(
    '/api/providers/:providerType/models',
    async (req, reply) => {
      const { providerType } = req.params;
      if (!VALID_PROVIDERS.has(providerType)) {
        return reply.code(400).send({ error: `未知引擎类型: ${providerType}` });
      }
      const models = await ctx.adapters.listModelsForProvider(
        providerType as ProviderType,
      );
      return {
        providerType: providerType as ProviderType,
        models,
        fetchedAt: Date.now(),
      };
    },
  );
}
