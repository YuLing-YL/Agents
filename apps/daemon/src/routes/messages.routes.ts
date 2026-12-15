import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DaemonContext } from '../context.js';

export async function registerMessageRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
): Promise<void> {
  app.get<{ Params: { id: string } }>(
    '/api/chats/:id/messages',
    async (req, reply) => {
      const chat = ctx.repos.chats.getSummaryById(req.params.id);
      if (!chat) return reply.code(404).send({ error: '会话不存在' });
      return { messages: ctx.repos.messages.listByChat(req.params.id) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/chats/:id/messages',
    async (req, reply) => {
      const schema = z.object({
        content: z.string().min(1),
        mentionedAgentIds: z.array(z.string()).optional(),
        quotedArtifactIds: z.array(z.string()).optional(),
        replyToId: z.string().optional(),
        dispatchMode: z.enum(['sequential', 'parallel']).optional(),
      });
      const body = schema.parse(req.body);
      try {
        const res = await ctx.orchestrator.sendUserMessage(req.params.id, body);
        return res;
      } catch (err) {
        return reply
          .code(404)
          .send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/messages/:id/forward',
    async (req, reply) => {
      const schema = z.object({
        targetChatId: z.string().optional(),
        targetAgentProfileId: z.string().optional(),
        targetProjectId: z.string().nullable().optional(),
        extraPrompt: z.string().optional(),
      });
      const body = schema.parse(req.body);
      try {
        const res = await ctx.orchestrator.forwardMessage(req.params.id, body);
        return res;
      } catch (err) {
        return reply
          .code(400)
          .send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/messages/:id/save-artifact',
    async (req, reply) => {
      const schema = z.object({
        title: z.string().optional(),
        type: z.enum(['markdown_doc', 'file_list', 'git_diff', 'quote']).optional(),
        visibility: z.enum(['project', 'chat_only']).optional(),
      });
      const body = schema.parse(req.body || {});
      try {
        const artifact = ctx.orchestrator.saveMessageAsArtifact(
          req.params.id,
          body,
        );
        return { artifact };
      } catch (err) {
        return reply
          .code(404)
          .send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/chats/:id/abort',
    async (req) => {
      const count = await ctx.orchestrator.abortChatRuns(req.params.id);
      return { ok: true, count };
    },
  );

  app.post<{ Params: { runId: string } }>(
    '/api/runs/:runId/abort',
    async (req) => {
      const aborted = await ctx.orchestrator.abortRun(req.params.runId);
      return { ok: true, aborted };
    },
  );

  app.post('/api/runs/abort-all', async () => {
    const count = await ctx.orchestrator.abortAll();
    return { ok: true, count };
  });
}
