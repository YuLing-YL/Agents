import { execFileSync, spawn } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { scanLocalAiSoftware } from '@weagent/adapters';
import type { DaemonContext } from '../context.js';

export async function registerDiscoveryRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
): Promise<void> {
  app.get('/api/discovery/local-ai', async () => {
    const items = await scanLocalAiSoftware();
    return {
      scannedAt: Date.now(),
      items,
    };
  });

  app.post<{ Params: { handoffId: string } }>(
    '/api/external-handoffs/:handoffId/resolve',
    async (req, reply) => {
      const schema = z.object({
        action: z.enum(['complete', 'cancel']),
        replyText: z.string().optional(),
        saveAsArtifact: z.boolean().optional(),
      });
      const body = schema.parse(req.body);
      const res = await ctx.orchestrator.resolveExternalHandoff(
        req.params.handoffId,
        body,
      );
      if (!res.ok) {
        return reply
          .code(404)
          .send({ error: '桌面协作回流请求不存在或已处理' });
      }
      return res;
    },
  );

  app.post<{ Params: { handoffId: string } }>(
    '/api/external-handoffs/:handoffId/reopen',
    async (req, reply) => {
      const pending = ctx.orchestrator.externalHandoffGate.getPendingPrompt(
        req.params.handoffId,
      );
      if (!pending) {
        return reply
          .code(404)
          .send({ error: '桌面协作请求不存在或已结束' });
      }

      if (process.platform === 'darwin') {
        try {
          execFileSync('pbcopy', [], {
            input: pending.promptText,
            stdio: ['pipe', 'ignore', 'ignore'],
          });
        } catch {
          // ignore
        }
        const target = pending.appPath || pending.appName;
        if (target) {
          const child = spawn('open', ['-a', target], {
            detached: true,
            stdio: 'ignore',
          });
          child.unref();
        }
      }
      return { ok: true };
    },
  );

  app.get('/api/system/clipboard', async () => {
    if (process.platform !== 'darwin') {
      return { text: '' };
    }
    try {
      const text = execFileSync('pbpaste', [], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return { text };
    } catch {
      return { text: '' };
    }
  });
}
