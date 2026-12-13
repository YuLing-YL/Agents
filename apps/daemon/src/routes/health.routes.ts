import type { FastifyInstance } from 'fastify';
import type { HealthResponse, ProviderType } from '@weagent/shared';
import type { DaemonContext } from '../context.js';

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
  app.get('/api/health', async (): Promise<HealthResponse> => {
    const providers = await ctx.adapters.listHealth();
    return {
      ok: true,
      version: '0.1.0',
      dataDir: ctx.dataDir,
      uptimeSeconds: Math.floor((Date.now() - ctx.startedAt) / 1000),
      activeRuns: ctx.orchestrator.getActiveRunCount(),
      providers,
    };
  });

  app.get('/api/providers/health', async () => {
    return { providers: await ctx.adapters.listHealth() };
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
