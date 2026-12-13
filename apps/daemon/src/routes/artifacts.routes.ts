import type { FastifyInstance } from 'fastify';
import type { DaemonContext } from '../context.js';

export async function registerArtifactRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
): Promise<void> {
  app.get<{ Querystring: { projectId?: string; chatId?: string } }>(
    '/api/artifacts',
    async (req) => {
      if (req.query.projectId) {
        return {
          artifacts: ctx.repos.artifacts.listByProject(req.query.projectId),
        };
      }
      if (req.query.chatId) {
        return {
          artifacts: ctx.repos.artifacts.listByChat(req.query.chatId),
        };
      }
      return { artifacts: [] };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/artifacts/:id',
    async (req, reply) => {
      const artifact = ctx.repos.artifacts.getById(req.params.id);
      if (!artifact) return reply.code(404).send({ error: '产物不存在' });
      return { artifact };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/artifacts/:id',
    async (req, reply) => {
      const ok = ctx.repos.artifacts.delete(req.params.id);
      if (!ok) return reply.code(404).send({ error: '产物不存在' });
      return { ok: true };
    },
  );
}
