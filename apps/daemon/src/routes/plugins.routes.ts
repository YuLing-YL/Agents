import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createPluginFromLocalDir,
  importAllLocalPlugins,
  importLocalAgyPlugins,
  validatePluginManifest,
} from '@weagent/plugin-host';
import type { DaemonContext } from '../context.js';

export async function registerPluginRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
): Promise<void> {
  app.get('/api/plugins', async () => {
    return { plugins: ctx.repos.plugins.list() };
  });

  app.post('/api/plugins', async (req, reply) => {
    const schema = z.object({
      name: z.string().min(1),
      version: z.string().optional(),
      scope: z.enum(['agent_capability', 'platform_extension']).optional(),
      kind: z.enum([
        'mcp_server',
        'skill',
        'native_bridge',
        'adapter_ext',
        'ui_card_ext',
        'hook_ext',
      ]),
      sourceType: z
        .enum(['local_dir', 'json_form', 'imported', 'git', 'npm'])
        .optional(),
      sourceUri: z.string().optional(),
      manifest: z.record(z.unknown()),
      enabled: z.boolean().optional(),
      secrets: z.record(z.string()).optional(),
    });
    const body = schema.parse(req.body);
    try {
      const validated = validatePluginManifest(body.kind, body.manifest);
      const plugin = ctx.repos.plugins.create({
        ...body,
        manifest: validated,
      });
      return { plugin };
    } catch (err) {
      return reply
        .code(400)
        .send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/plugins/import/agy', async (req) => {
    const schema = z.object({
      geminiConfigDir: z.string().optional(),
    });
    const body = schema.parse(req.body || {});
    return importLocalAgyPlugins(ctx.repos.plugins, {
      geminiConfigDir: body.geminiConfigDir,
    });
  });

  app.post('/api/plugins/import/local', async (req) => {
    const schema = z.object({
      homeDir: z.string().optional(),
      geminiConfigDir: z.string().optional(),
      sources: z
        .array(
          z.enum([
            'antigravity',
            'claude',
            'codex',
            'workbuddy',
            'agents_skills',
          ]),
        )
        .optional(),
    });
    const body = schema.parse(req.body || {});
    return importAllLocalPlugins(ctx.repos.plugins, body);
  });

  app.post('/api/plugins/local-dir', async (req, reply) => {
    const schema = z.object({
      dirPath: z.string().min(1),
      name: z.string().optional(),
    });
    const body = schema.parse(req.body);
    try {
      const plugin = createPluginFromLocalDir(
        ctx.repos.plugins,
        body.dirPath,
        body.name,
      );
      return { plugin };
    } catch (err) {
      return reply
        .code(400)
        .send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch<{ Params: { id: string } }>(
    '/api/plugins/:id',
    async (req, reply) => {
      const schema = z.object({
        name: z.string().min(1).optional(),
        enabled: z.boolean().optional(),
      });
      const body = schema.parse(req.body);
      const plugin = ctx.repos.plugins.update(req.params.id, body);
      if (!plugin) return reply.code(404).send({ error: '插件不存在' });
      return { plugin };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/plugins/:id',
    async (req, reply) => {
      const ok = ctx.repos.plugins.delete(req.params.id);
      if (!ok) return reply.code(404).send({ error: '插件不存在' });
      return { ok: true };
    },
  );
}
