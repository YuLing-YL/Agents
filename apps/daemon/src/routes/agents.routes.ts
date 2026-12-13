import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DaemonContext } from '../context.js';

const providerEnum = z.enum([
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
const authModeEnum = z.enum([
  'cli',
  'api_key',
  'local_server',
  'desktop_bridge',
]);
const presetEnum = z.enum([
  'doubao_ark',
  'lm_studio',
  'ollama',
  'deepseek_api',
  'custom',
]);
const tierEnum = z.enum([
  'read_only',
  'ask_all_writes',
  'ask_high_risk',
  'full_auto',
]);
const reasoningEffortEnum = z.enum([
  'default',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

export async function registerAgentRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
): Promise<void> {
  app.get('/api/agents', async () => {
    return { agents: ctx.repos.agents.list() };
  });

  app.post('/api/agents', async (req) => {
    const schema = z.object({
      name: z.string().min(1),
      avatar: z.string().optional(),
      kind: z.enum(['agent', 'chat']).optional(),
      providerType: providerEnum,
      modelId: z.string().min(1),
      systemPrompt: z.string().optional(),
      permissionTier: tierEnum,
      handoffRequiresApproval: z.boolean().optional(),
      config: z
        .object({
          authMode: authModeEnum.optional(),
          cliPath: z.string().optional(),
          baseURL: z.string().optional(),
          appName: z.string().optional(),
          appPath: z.string().optional(),
          dshProfile: z.string().optional(),
          dshPatchPath: z.string().optional(),
          providerPreset: presetEnum.optional(),
          apiKey: z.string().optional(),
          temperature: z.number().optional(),
          reasoningEffort: reasoningEffortEnum.optional(),
        })
        .optional(),
    });
    const body = schema.parse(req.body);
    const agent = ctx.repos.agents.create(body);
    return { agent };
  });

  app.patch<{ Params: { id: string } }>(
    '/api/agents/:id',
    async (req, reply) => {
      const schema = z.object({
        name: z.string().min(1).optional(),
        avatar: z.string().optional(),
        kind: z.enum(['agent', 'chat']).optional(),
        providerType: providerEnum.optional(),
        modelId: z.string().min(1).optional(),
        systemPrompt: z.string().optional(),
        permissionTier: tierEnum.optional(),
        handoffRequiresApproval: z.boolean().optional(),
        config: z
          .object({
            authMode: authModeEnum.optional(),
            cliPath: z.string().optional(),
            baseURL: z.string().optional(),
            appName: z.string().optional(),
            appPath: z.string().optional(),
            dshProfile: z.string().optional(),
            dshPatchPath: z.string().optional(),
            providerPreset: presetEnum.optional(),
            apiKey: z.string().optional(),
            clearApiKey: z.boolean().optional(),
            temperature: z.number().optional(),
            reasoningEffort: reasoningEffortEnum.optional(),
          })
          .optional(),
      });
      const body = schema.parse(req.body);
      const agent = ctx.repos.agents.update(req.params.id, body);
      if (!agent) return reply.code(404).send({ error: '联系人不存在' });
      return { agent };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/agents/:id',
    async (req, reply) => {
      const ok = ctx.repos.agents.delete(req.params.id);
      if (!ok) return reply.code(404).send({ error: '联系人不存在' });
      return { ok: true };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/agents/:id/plugins',
    async (req, reply) => {
      const agent = ctx.repos.agents.getById(req.params.id);
      if (!agent) return reply.code(404).send({ error: '联系人不存在' });
      return {
        bindings: ctx.repos.plugins.listBindingsForAgent(agent.id),
      };
    },
  );

  app.put<{ Params: { id: string } }>(
    '/api/agents/:id/plugins',
    async (req, reply) => {
      const agent = ctx.repos.agents.getById(req.params.id);
      if (!agent) return reply.code(404).send({ error: '联系人不存在' });
      const schema = z.object({
        bindings: z.array(
          z.object({
            pluginId: z.string().min(1),
            enabled: z.boolean(),
            trustPolicy: z
              .enum(['inherit', 'always_allow', 'always_ask'])
              .optional(),
            configOverride: z.record(z.unknown()).optional(),
          }),
        ),
      });
      const body = schema.parse(req.body);
      const bindings = ctx.repos.plugins.setBindingsForAgent(
        agent.id,
        body.bindings,
      );
      return { bindings };
    },
  );
}
