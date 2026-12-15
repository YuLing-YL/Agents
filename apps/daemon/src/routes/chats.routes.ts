import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cleanupSessionRuntimeDir } from '@weagent/plugin-host';
import type { DaemonContext } from '../context.js';
import { reasoningEffortEnum, tierEnum } from './schemas.js';

export async function registerChatRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
): Promise<void> {
  app.get('/api/chats', async () => {
    return { chats: ctx.repos.chats.listSummaries() };
  });

  app.post('/api/chats', async (req) => {
    const schema = z.object({
      type: z.enum(['direct', 'group']),
      title: z.string().optional(),
      projectId: z.string().nullable().optional(),
      permissionCeiling: tierEnum.optional(),
      memberAgentIds: z.array(z.string().min(1)).min(1),
    });
    const body = schema.parse(req.body);
    const chat = ctx.repos.chats.create(body);
    ctx.orchestrator.emit({ type: 'chat_updated', chat });
    return { chat };
  });

  app.get<{ Params: { id: string } }>(
    '/api/chats/:id',
    async (req, reply) => {
      const chat = ctx.repos.chats.getSummaryById(req.params.id);
      if (!chat) return reply.code(404).send({ error: '会话不存在' });
      return { chat };
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/chats/:id',
    async (req, reply) => {
      const schema = z.object({
        title: z.string().min(1).optional(),
        projectId: z.string().nullable().optional(),
        permissionCeiling: tierEnum.optional(),
        pinned: z.boolean().optional(),
        concurrencyMode: z.enum(['serial_lock', 'git_worktree']).optional(),
        maxHops: z.number().int().min(1).max(20).optional(),
      });
      const body = schema.parse(req.body);
      const prev = ctx.repos.chats.getSummaryById(req.params.id);
      const chat = ctx.repos.chats.update(req.params.id, body);
      if (!chat) return reply.code(404).send({ error: '会话不存在' });
      if (
        prev &&
        body.projectId !== undefined &&
        body.projectId !== prev.projectId
      ) {
        for (const member of prev.members) {
          if (!member.profile) continue;
          try {
            const adapter = ctx.adapters.get(member.profile.providerType);
            await adapter.disposeSession?.(req.params.id, member.agentProfileId);
          } catch {
            // ignore best-effort session cleanup
          }
        }
      }
      ctx.orchestrator.emit({ type: 'chat_updated', chat });
      return { chat };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/chats/:id/read',
    async (req, reply) => {
      const chat = ctx.repos.chats.markRead(req.params.id);
      if (!chat) return reply.code(404).send({ error: '会话不存在' });
      ctx.orchestrator.emit({ type: 'chat_updated', chat });
      return { chat };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/chats/:id/reset-context',
    async (req, reply) => {
      try {
        return await ctx.orchestrator.resetChatContext(req.params.id);
      } catch (err) {
        return reply
          .code(404)
          .send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/chats/:id/members',
    async (req, reply) => {
      const chat = ctx.repos.chats.getSummaryById(req.params.id);
      if (!chat) return reply.code(404).send({ error: '会话不存在' });
      const schema = z.object({ agentProfileId: z.string().min(1) });
      const body = schema.parse(req.body);
      const member = ctx.repos.chats.addMember(chat.id, body.agentProfileId);
      const updated = ctx.repos.chats.getSummaryById(chat.id)!;
      ctx.orchestrator.emit({ type: 'chat_updated', chat: updated });
      return { member, chat: updated };
    },
  );

  app.delete<{ Params: { id: string; agentId: string } }>(
    '/api/chats/:id/members/:agentId',
    async (req, reply) => {
      const chat = ctx.repos.chats.getSummaryById(req.params.id);
      if (!chat) return reply.code(404).send({ error: '会话不存在' });
      const member = chat.members.find(
        (m) => m.agentProfileId === req.params.agentId,
      );
      if (!member) return reply.code(404).send({ error: '成员不存在' });
      if (chat.members.length <= 1) {
        return reply.code(400).send({ error: '群聊至少需保留 1 位成员' });
      }

      const ok = ctx.repos.chats.removeMember(
        req.params.id,
        req.params.agentId,
      );
      if (!ok) return reply.code(404).send({ error: '成员不存在' });

      if (member.profile) {
        try {
          const adapter = ctx.adapters.get(member.profile.providerType);
          await adapter.disposeSession?.(req.params.id, req.params.agentId);
        } catch {
          // ignore best-effort session cleanup
        }
      }
      cleanupSessionRuntimeDir(req.params.id, req.params.agentId, ctx.dataDir);
      const updated = ctx.repos.chats.getSummaryById(req.params.id);
      if (updated) ctx.orchestrator.emit({ type: 'chat_updated', chat: updated });
      return { ok: true, chat: updated };
    },
  );

  app.put<{ Params: { id: string; agentId: string } }>(
    '/api/chats/:id/members/:agentId/plugin-overrides',
    async (req, reply) => {
      const schema = z.object({
        overrides: z.object({
          enabledPluginIds: z.array(z.string()).optional(),
          disabledPluginIds: z.array(z.string()).optional(),
        }),
      });
      const body = schema.parse(req.body);
      const member = ctx.repos.chats.setMemberPluginOverrides(
        req.params.id,
        req.params.agentId,
        body.overrides,
      );
      if (!member) return reply.code(404).send({ error: '会话成员不存在' });
      const updated = ctx.repos.chats.getSummaryById(req.params.id);
      if (updated) ctx.orchestrator.emit({ type: 'chat_updated', chat: updated });
      return { member, chat: updated };
    },
  );

  app.put<{ Params: { id: string; agentId: string } }>(
    '/api/chats/:id/members/:agentId/runtime-overrides',
    async (req, reply) => {
      const schema = z.object({
        overrides: z.object({
          modelId: z.string().min(1).optional(),
          reasoningEffort: reasoningEffortEnum.optional(),
        }),
      });
      const body = schema.parse(req.body);
      const member = ctx.repos.chats.setMemberRuntimeOverrides(
        req.params.id,
        req.params.agentId,
        body.overrides,
      );
      if (!member) return reply.code(404).send({ error: '会话成员不存在' });
      const updated = ctx.repos.chats.getSummaryById(req.params.id);
      if (updated) ctx.orchestrator.emit({ type: 'chat_updated', chat: updated });
      return { member, chat: updated };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/chats/:id',
    async (req, reply) => {
      const members = ctx.repos.chats.getMembers(req.params.id);
      const ok = ctx.repos.chats.delete(req.params.id);
      if (!ok) return reply.code(404).send({ error: '会话不存在' });
      for (const m of members) {
        cleanupSessionRuntimeDir(req.params.id, m.agentProfileId, ctx.dataDir);
      }
      return { ok: true };
    },
  );
}
