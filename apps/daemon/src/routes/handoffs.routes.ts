import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DaemonContext } from '../context.js';

export async function registerHandoffRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
): Promise<void> {
  app.get<{ Params: { chatId: string } }>(
    '/api/chats/:chatId/handoffs',
    async (req) => {
      const handoffs = ctx.repos.handoffs.listByChat(req.params.chatId);
      return { handoffs };
    },
  );

  app.post<{ Params: { handoffId: string } }>(
    '/api/handoffs/:handoffId/resolve',
    async (req, reply) => {
      const schema = z.object({
        decision: z.enum(['approved', 'rejected']),
        editedPrompt: z.string().optional(),
      });
      const body = schema.parse(req.body);
      const ok = await ctx.orchestrator.resolveHandoff(
        req.params.handoffId,
        body.decision,
        body.editedPrompt,
      );
      if (!ok) {
        return reply
          .code(404)
          .send({ error: '交接请求不存在、已完成或已超时' });
      }
      return { ok: true };
    },
  );
}
