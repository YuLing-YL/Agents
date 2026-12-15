import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DaemonContext } from '../context.js';

export async function registerApprovalRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
): Promise<void> {
  app.post<{ Params: { approvalId: string } }>(
    '/api/approvals/:approvalId/resolve',
    async (req, reply) => {
      const schema = z.object({
        decision: z.enum(['approved', 'approved_for_session', 'rejected']),
      });
      const body = schema.parse(req.body);
      const res = await ctx.orchestrator.resolveApproval(
        req.params.approvalId,
        body.decision,
      );
      if (!res.ok) {
        return reply
          .code(404)
          .send({ error: '审批请求不存在或已处理' });
      }
      return {
        ok: true,
        ...(res.staleCleared ? { staleCleared: true } : {}),
      };
    },
  );
}
