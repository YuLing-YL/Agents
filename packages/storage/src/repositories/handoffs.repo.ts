import { desc, eq } from 'drizzle-orm';
import crypto from 'node:crypto';
import type { Handoff, HandoffStatus } from '@weagent/shared';
import type { WeAgentDbHandle } from '../db.js';
import { handoffs } from '../schema.js';

function mapRow(row: typeof handoffs.$inferSelect): Handoff {
  let artifactIds: string[] = [];
  try {
    artifactIds = JSON.parse(row.artifactIdsJson) as string[];
  } catch {
    artifactIds = [];
  }
  return {
    id: row.id,
    runId: row.runId,
    sourceChatId: row.sourceChatId,
    targetChatId: row.targetChatId,
    fromAgentId: row.fromAgentId,
    toAgentId: row.toAgentId,
    hopIndex: row.hopIndex,
    summary: row.summary,
    prompt: row.prompt,
    artifactIds,
    status: row.status as HandoffStatus,
    createdAt: row.createdAt,
  };
}

export class HandoffsRepository {
  constructor(private readonly handle: WeAgentDbHandle) {}

  getById(id: string): Handoff | null {
    const row = this.handle.db
      .select()
      .from(handoffs)
      .where(eq(handoffs.id, id))
      .get();
    return row ? mapRow(row) : null;
  }

  listByRun(runId: string): Handoff[] {
    const rows = this.handle.db
      .select()
      .from(handoffs)
      .where(eq(handoffs.runId, runId))
      .orderBy(desc(handoffs.createdAt))
      .all();
    return rows.map(mapRow);
  }

  listByChat(chatId: string): Handoff[] {
    const rows = this.handle.db
      .select()
      .from(handoffs)
      .where(eq(handoffs.sourceChatId, chatId))
      .orderBy(desc(handoffs.createdAt))
      .all();
    return rows.map(mapRow);
  }

  create(input: Omit<Handoff, 'id' | 'createdAt'>): Handoff {
    const id = `hoff_${crypto.randomUUID().slice(0, 8)}`;
    const createdAt = Date.now();
    this.handle.db
      .insert(handoffs)
      .values({
        id,
        runId: input.runId,
        sourceChatId: input.sourceChatId,
        targetChatId: input.targetChatId,
        fromAgentId: input.fromAgentId,
        toAgentId: input.toAgentId,
        hopIndex: input.hopIndex,
        summary: input.summary,
        prompt: input.prompt,
        artifactIdsJson: JSON.stringify(input.artifactIds),
        status: input.status,
        createdAt,
      })
      .run();
    return { ...input, id, createdAt };
  }

  updateStatusAndPrompt(
    id: string,
    status: HandoffStatus,
    prompt?: string,
  ): Handoff | null {
    const existing = this.getById(id);
    if (!existing) return null;
    this.handle.db
      .update(handoffs)
      .set({
        status,
        prompt: prompt !== undefined ? prompt : existing.prompt,
      })
      .where(eq(handoffs.id, id))
      .run();
    return this.getById(id);
  }

  abortStalePendingHandoffs(): number {
    const res = this.handle.db
      .update(handoffs)
      .set({ status: 'aborted' })
      .where(eq(handoffs.status, 'pending_approval'))
      .run();
    return res.changes;
  }
}
