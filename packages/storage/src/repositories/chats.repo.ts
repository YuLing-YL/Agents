import { and, asc, desc, eq } from 'drizzle-orm';
import crypto from 'node:crypto';
import type {
  Chat,
  ChatMember,
  ChatSummary,
  ChatType,
  ConcurrencyMode,
  CreateChatRequest,
  MemberPluginOverrides,
  MemberRuntimeOverrides,
  MessageBlock,
  PermissionTier,
  UpdateChatRequest,
} from '@weagent/shared';
import type { WeAgentDbHandle } from '../db.js';
import { chatMembers, chats, messages } from '../schema.js';
import type { AgentsRepository } from './agents.repo.js';
import type { ProjectsRepository } from './projects.repo.js';

function safeParseOverrides(raw: string): MemberPluginOverrides {
  try {
    return JSON.parse(raw) as MemberPluginOverrides;
  } catch {
    return {};
  }
}

function safeParseRuntimeOverrides(raw: string): MemberRuntimeOverrides {
  try {
    return JSON.parse(raw) as MemberRuntimeOverrides;
  } catch {
    return {};
  }
}

function extractPreview(blocksJson: string): string {
  try {
    const blocks = JSON.parse(blocksJson) as MessageBlock[];
    for (const block of blocks) {
      if (block.type === 'text' && block.text.trim()) {
        return block.text.trim().slice(0, 80);
      }
      if (block.type === 'approval_card') {
        return `[待审批] ${block.title}`;
      }
    }
    return '';
  } catch {
    return '';
  }
}

export class ChatsRepository {
  constructor(
    private readonly handle: WeAgentDbHandle,
    private readonly agentsRepo: AgentsRepository,
    private readonly projectsRepo: ProjectsRepository,
  ) {}

  private mapChat(row: typeof chats.$inferSelect): Chat {
    return {
      id: row.id,
      type: row.type as ChatType,
      title: row.title,
      projectId: row.projectId,
      permissionCeiling: row.permissionCeiling as PermissionTier,
      orchestratorAgentId: row.orchestratorAgentId,
      maxHops: row.maxHops,
      concurrencyMode: row.concurrencyMode as ConcurrencyMode,
      pinned: row.pinned,
      unreadCount: row.unreadCount,
      updatedAt: row.updatedAt,
    };
  }

  private mapMember(row: typeof chatMembers.$inferSelect): ChatMember {
    return {
      chatId: row.chatId,
      agentProfileId: row.agentProfileId,
      externalSessionId: row.externalSessionId,
      lastSeenMessageId: row.lastSeenMessageId,
      worktreePath: row.worktreePath,
      pluginOverrides: safeParseOverrides(row.pluginOverridesJson),
      runtimeOverrides: safeParseRuntimeOverrides(row.runtimeOverridesJson),
      joinedAt: row.joinedAt,
      profile: this.agentsRepo.getById(row.agentProfileId) ?? undefined,
    };
  }

  getMembers(chatId: string): ChatMember[] {
    const rows = this.handle.db
      .select()
      .from(chatMembers)
      .where(eq(chatMembers.chatId, chatId))
      .orderBy(asc(chatMembers.joinedAt))
      .all();
    return rows.map((r) => this.mapMember(r));
  }

  getMember(chatId: string, agentProfileId: string): ChatMember | null {
    const row = this.handle.db
      .select()
      .from(chatMembers)
      .where(
        and(
          eq(chatMembers.chatId, chatId),
          eq(chatMembers.agentProfileId, agentProfileId),
        ),
      )
      .get();
    return row ? this.mapMember(row) : null;
  }

  getSummaryById(chatId: string): ChatSummary | null {
    const row = this.handle.db
      .select()
      .from(chats)
      .where(eq(chats.id, chatId))
      .get();
    if (!row) return null;

    const base = this.mapChat(row);
    const members = this.getMembers(chatId);
    const project = base.projectId
      ? this.projectsRepo.getById(base.projectId)
      : null;

    const lastMsg = this.handle.db
      .select({ blocksJson: messages.blocksJson })
      .from(messages)
      .where(eq(messages.chatId, chatId))
      .orderBy(desc(messages.createdAt))
      .limit(1)
      .get();

    return {
      ...base,
      members,
      project,
      lastMessagePreview: lastMsg ? extractPreview(lastMsg.blocksJson) : '',
    };
  }

  listSummaries(): ChatSummary[] {
    const rows = this.handle.db
      .select()
      .from(chats)
      .orderBy(desc(chats.pinned), desc(chats.updatedAt))
      .all();
    return rows
      .map((r) => this.getSummaryById(r.id))
      .filter((c): c is ChatSummary => c !== null);
  }

  create(input: CreateChatRequest & { id?: string }): ChatSummary {
    const id = input.id || `chat_${crypto.randomUUID().slice(0, 8)}`;
    const uniqueAgentIds = Array.from(new Set(input.memberAgentIds));
    const now = Date.now();

    let title = input.title?.trim() || '';
    if (!title) {
      const names = uniqueAgentIds
        .map((aid) => this.agentsRepo.getById(aid)?.name)
        .filter(Boolean);
      title =
        input.type === 'direct'
          ? names[0] || '新对话'
          : names.slice(0, 3).join('、') || '新群聊';
    }

    this.handle.db
      .insert(chats)
      .values({
        id,
        type: input.type,
        title,
        projectId: input.projectId ?? null,
        permissionCeiling: input.permissionCeiling ?? 'full_auto',
        orchestratorAgentId: null,
        maxHops: 5,
        concurrencyMode: 'serial_lock',
        pinned: false,
        unreadCount: 0,
        updatedAt: now,
      })
      .run();

    for (let i = 0; i < uniqueAgentIds.length; i++) {
      this.handle.db
        .insert(chatMembers)
        .values({
          chatId: id,
          agentProfileId: uniqueAgentIds[i],
          externalSessionId: null,
          lastSeenMessageId: null,
          worktreePath: null,
          pluginOverridesJson: '{}',
          runtimeOverridesJson: '{}',
          joinedAt: now + i,
        })
        .run();
    }

    return this.getSummaryById(id)!;
  }

  findDirectChat(
    agentProfileId: string,
    projectId?: string | null,
  ): ChatSummary | null {
    const all = this.listSummaries();
    return (
      all.find(
        (c) =>
          c.type === 'direct' &&
          c.members.length === 1 &&
          c.members[0].agentProfileId === agentProfileId &&
          (projectId === undefined || c.projectId === projectId),
      ) || null
    );
  }

  update(chatId: string, input: UpdateChatRequest): ChatSummary | null {
    const existing = this.handle.db
      .select()
      .from(chats)
      .where(eq(chats.id, chatId))
      .get();
    if (!existing) return null;

    const projectChanged =
      input.projectId !== undefined && input.projectId !== existing.projectId;

    this.handle.db
      .update(chats)
      .set({
        title: input.title !== undefined ? input.title.trim() : existing.title,
        projectId:
          input.projectId !== undefined ? input.projectId : existing.projectId,
        permissionCeiling:
          input.permissionCeiling !== undefined
            ? input.permissionCeiling
            : existing.permissionCeiling,
        pinned: input.pinned !== undefined ? input.pinned : existing.pinned,
        concurrencyMode:
          input.concurrencyMode !== undefined
            ? input.concurrencyMode
            : existing.concurrencyMode,
        maxHops: input.maxHops !== undefined ? input.maxHops : existing.maxHops,
        updatedAt: Date.now(),
      })
      .where(eq(chats.id, chatId))
      .run();

    if (projectChanged) {
      this.clearMemberSessions(chatId);
    }

    return this.getSummaryById(chatId);
  }

  addMember(chatId: string, agentProfileId: string): ChatMember | null {
    const existing = this.getMember(chatId, agentProfileId);
    if (existing) return existing;

    this.handle.db
      .insert(chatMembers)
      .values({
        chatId,
        agentProfileId,
        externalSessionId: null,
        lastSeenMessageId: null,
        worktreePath: null,
        pluginOverridesJson: '{}',
        runtimeOverridesJson: '{}',
        joinedAt: Date.now(),
      })
      .run();

    this.touch(chatId);
    return this.getMember(chatId, agentProfileId);
  }

  removeMember(chatId: string, agentProfileId: string): boolean {
    const res = this.handle.db
      .delete(chatMembers)
      .where(
        and(
          eq(chatMembers.chatId, chatId),
          eq(chatMembers.agentProfileId, agentProfileId),
        ),
      )
      .run();
    this.touch(chatId);
    return res.changes > 0;
  }

  setMemberSessionId(
    chatId: string,
    agentProfileId: string,
    externalSessionId: string | null,
  ): void {
    this.handle.db
      .update(chatMembers)
      .set({ externalSessionId })
      .where(
        and(
          eq(chatMembers.chatId, chatId),
          eq(chatMembers.agentProfileId, agentProfileId),
        ),
      )
      .run();
  }

  clearMemberSessions(chatId: string): void {
    this.handle.db
      .update(chatMembers)
      .set({ externalSessionId: null })
      .where(eq(chatMembers.chatId, chatId))
      .run();
  }

  setMemberLastSeenMessageId(
    chatId: string,
    agentProfileId: string,
    messageId: string,
  ): void {
    this.handle.db
      .update(chatMembers)
      .set({ lastSeenMessageId: messageId })
      .where(
        and(
          eq(chatMembers.chatId, chatId),
          eq(chatMembers.agentProfileId, agentProfileId),
        ),
      )
      .run();
  }

  setMemberPluginOverrides(
    chatId: string,
    agentProfileId: string,
    overrides: MemberPluginOverrides,
  ): ChatMember | null {
    this.handle.db
      .update(chatMembers)
      .set({ pluginOverridesJson: JSON.stringify(overrides) })
      .where(
        and(
          eq(chatMembers.chatId, chatId),
          eq(chatMembers.agentProfileId, agentProfileId),
        ),
      )
      .run();
    return this.getMember(chatId, agentProfileId);
  }

  setMemberRuntimeOverrides(
    chatId: string,
    agentProfileId: string,
    overrides: MemberRuntimeOverrides,
  ): ChatMember | null {
    const clean: MemberRuntimeOverrides = {};
    if (overrides.modelId && overrides.modelId.trim()) {
      clean.modelId = overrides.modelId.trim();
    }
    if (overrides.reasoningEffort) {
      clean.reasoningEffort = overrides.reasoningEffort;
    }
    this.handle.db
      .update(chatMembers)
      .set({ runtimeOverridesJson: JSON.stringify(clean) })
      .where(
        and(
          eq(chatMembers.chatId, chatId),
          eq(chatMembers.agentProfileId, agentProfileId),
        ),
      )
      .run();
    return this.getMember(chatId, agentProfileId);
  }

  incrementUnread(chatId: string): void {
    const row = this.handle.db
      .select({ unreadCount: chats.unreadCount })
      .from(chats)
      .where(eq(chats.id, chatId))
      .get();
    if (!row) return;
    this.handle.db
      .update(chats)
      .set({ unreadCount: row.unreadCount + 1, updatedAt: Date.now() })
      .where(eq(chats.id, chatId))
      .run();
  }

  markRead(chatId: string): ChatSummary | null {
    this.handle.db
      .update(chats)
      .set({ unreadCount: 0 })
      .where(eq(chats.id, chatId))
      .run();
    return this.getSummaryById(chatId);
  }

  touch(chatId: string): void {
    this.handle.db
      .update(chats)
      .set({ updatedAt: Date.now() })
      .where(eq(chats.id, chatId))
      .run();
  }

  delete(chatId: string): boolean {
    const res = this.handle.db.delete(chats).where(eq(chats.id, chatId)).run();
    return res.changes > 0;
  }
}
