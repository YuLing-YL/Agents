import { asc, eq } from 'drizzle-orm';
import crypto from 'node:crypto';
import type {
  Message,
  MessageBlock,
  MessageSenderType,
  MessageStatus,
} from '@weagent/shared';
import type { WeAgentDbHandle } from '../db.js';
import { messages } from '../schema.js';

function safeParseBlocks(raw: string): MessageBlock[] {
  try {
    return JSON.parse(raw) as MessageBlock[];
  } catch {
    return [];
  }
}

function mapRow(row: typeof messages.$inferSelect): Message {
  return {
    id: row.id,
    chatId: row.chatId,
    senderType: row.senderType as MessageSenderType,
    senderAgentId: row.senderAgentId,
    replyToId: row.replyToId,
    runId: row.runId,
    blocks: safeParseBlocks(row.blocksJson),
    status: row.status as MessageStatus,
    createdAt: row.createdAt,
  };
}

export class MessagesRepository {
  constructor(private readonly handle: WeAgentDbHandle) {}

  listByChat(chatId: string): Message[] {
    const rows = this.handle.db
      .select()
      .from(messages)
      .where(eq(messages.chatId, chatId))
      .orderBy(asc(messages.createdAt))
      .all();
    return rows.map(mapRow);
  }

  getById(id: string): Message | null {
    const row = this.handle.db
      .select()
      .from(messages)
      .where(eq(messages.id, id))
      .get();
    return row ? mapRow(row) : null;
  }

  create(input: {
    id?: string;
    chatId: string;
    senderType: MessageSenderType;
    senderAgentId?: string | null;
    replyToId?: string | null;
    runId?: string | null;
    blocks: MessageBlock[];
    status?: MessageStatus;
    createdAt?: number;
  }): Message {
    const msg: Message = {
      id: input.id || `msg_${crypto.randomUUID().slice(0, 12)}`,
      chatId: input.chatId,
      senderType: input.senderType,
      senderAgentId: input.senderAgentId ?? null,
      replyToId: input.replyToId ?? null,
      runId: input.runId ?? null,
      blocks: input.blocks,
      status: input.status ?? 'done',
      createdAt: input.createdAt ?? Date.now(),
    };

    this.handle.db
      .insert(messages)
      .values({
        id: msg.id,
        chatId: msg.chatId,
        senderType: msg.senderType,
        senderAgentId: msg.senderAgentId,
        replyToId: msg.replyToId,
        runId: msg.runId,
        blocksJson: JSON.stringify(msg.blocks),
        status: msg.status,
        createdAt: msg.createdAt,
      })
      .run();

    return msg;
  }

  updateBlocksAndStatus(
    id: string,
    blocks: MessageBlock[],
    status?: MessageStatus,
  ): Message | null {
    const existing = this.getById(id);
    if (!existing) return null;

    this.handle.db
      .update(messages)
      .set({
        blocksJson: JSON.stringify(blocks),
        status: status ?? existing.status,
      })
      .where(eq(messages.id, id))
      .run();

    return this.getById(id);
  }

  abortStaleStreamingMessages(): number {
    const stale = this.handle.db
      .select()
      .from(messages)
      .where(eq(messages.status, 'streaming'))
      .all();

    let count = 0;
    for (const row of stale) {
      const blocks = safeParseBlocks(row.blocksJson).map((b) => {
        if (b.type === 'approval_card' && b.status === 'pending') {
          return { ...b, status: 'aborted' as const, resolvedAt: Date.now() };
        }
        if (b.type === 'external_handoff_card' && b.status === 'waiting_reply') {
          return { ...b, status: 'cancelled' as const, resolvedAt: Date.now() };
        }
        return b;
      });
      this.handle.db
        .update(messages)
        .set({
          status: 'aborted',
          blocksJson: JSON.stringify(blocks),
        })
        .where(eq(messages.id, row.id))
        .run();
      count++;
    }
    return count;
  }

  abortStalePendingApprovals(now = Date.now()): number {
    const allRows = this.handle.db.select().from(messages).all();
    let cleared = 0;

    for (const row of allRows) {
      if (
        !row.blocksJson.includes('"approval_card"') &&
        !row.blocksJson.includes('"external_handoff_card"')
      ) {
        continue;
      }

      const blocks = safeParseBlocks(row.blocksJson);
      let changed = false;

      const nextBlocks = blocks.map((b) => {
        if (b.type === 'approval_card' && b.status === 'pending') {
          const expired =
            typeof b.expiresAt === 'number' && b.expiresAt <= now;
          if (row.status !== 'streaming' || expired) {
            changed = true;
            cleared++;
            return { ...b, status: 'aborted' as const, resolvedAt: now };
          }
        }
        if (
          b.type === 'external_handoff_card' &&
          b.status === 'waiting_reply' &&
          row.status !== 'streaming'
        ) {
          changed = true;
          cleared++;
          return { ...b, status: 'cancelled' as const, resolvedAt: now };
        }
        return b;
      });

      if (changed) {
        this.handle.db
          .update(messages)
          .set({ blocksJson: JSON.stringify(nextBlocks) })
          .where(eq(messages.id, row.id))
          .run();
      }
    }
    return cleared;
  }

  settleApprovalBlockById(
    approvalId: string,
    status: 'aborted' | 'rejected' | 'approved' = 'aborted',
    now = Date.now(),
  ): {
    chatId: string;
    messageId: string;
    agentProfileId: string | null;
    runId: string | null;
  } | null {
    const allRows = this.handle.db.select().from(messages).all();
    for (const row of allRows) {
      if (!row.blocksJson.includes(approvalId)) continue;
      const blocks = safeParseBlocks(row.blocksJson);
      let found = false;
      const nextBlocks = blocks.map((b) => {
        if (b.type === 'approval_card' && b.approvalId === approvalId) {
          found = true;
          if (b.status === 'pending') {
            return { ...b, status, resolvedAt: now };
          }
        }
        return b;
      });
      if (found) {
        this.handle.db
          .update(messages)
          .set({ blocksJson: JSON.stringify(nextBlocks) })
          .where(eq(messages.id, row.id))
          .run();
        return {
          chatId: row.chatId,
          messageId: row.id,
          agentProfileId: row.senderAgentId,
          runId: row.runId,
        };
      }
    }
    return null;
  }
}
