import { and, desc, eq } from 'drizzle-orm';
import crypto from 'node:crypto';
import type {
  Artifact,
  ArtifactPayload,
  ArtifactType,
  ArtifactVisibility,
} from '@weagent/shared';
import type { WeAgentDbHandle } from '../db.js';
import { agentProfiles, artifacts, chats } from '../schema.js';

function safeParsePayload(raw: string): ArtifactPayload {
  try {
    return JSON.parse(raw) as ArtifactPayload;
  } catch {
    return {};
  }
}

export class ArtifactsRepository {
  constructor(private readonly handle: WeAgentDbHandle) {}

  private mapRow(row: typeof artifacts.$inferSelect): Artifact {
    const creator = row.creatorAgentId
      ? this.handle.db
          .select({ name: agentProfiles.name })
          .from(agentProfiles)
          .where(eq(agentProfiles.id, row.creatorAgentId))
          .get()
      : undefined;

    const sourceChat = this.handle.db
      .select({ title: chats.title })
      .from(chats)
      .where(eq(chats.id, row.sourceChatId))
      .get();

    return {
      id: row.id,
      projectId: row.projectId,
      sourceChatId: row.sourceChatId,
      creatorAgentId: row.creatorAgentId,
      type: row.type as ArtifactType,
      title: row.title,
      payload: safeParsePayload(row.payloadJson),
      visibility: row.visibility as ArtifactVisibility,
      createdAt: row.createdAt,
      creatorName: creator?.name ?? (row.creatorAgentId ? undefined : '用户'),
      sourceChatTitle: sourceChat?.title,
    };
  }

  listByProject(projectId: string): Artifact[] {
    const rows = this.handle.db
      .select()
      .from(artifacts)
      .where(
        and(
          eq(artifacts.projectId, projectId),
          eq(artifacts.visibility, 'project'),
        ),
      )
      .orderBy(desc(artifacts.createdAt))
      .all();
    return rows.map((r) => this.mapRow(r));
  }

  listByChat(chatId: string): Artifact[] {
    const rows = this.handle.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.sourceChatId, chatId))
      .orderBy(desc(artifacts.createdAt))
      .all();
    return rows.map((r) => this.mapRow(r));
  }

  getById(id: string): Artifact | null {
    const row = this.handle.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.id, id))
      .get();
    return row ? this.mapRow(row) : null;
  }

  create(input: {
    id?: string;
    projectId: string | null;
    sourceChatId: string;
    creatorAgentId: string | null;
    type: ArtifactType;
    title: string;
    payload: ArtifactPayload;
    visibility?: ArtifactVisibility;
  }): Artifact {
    const id = input.id || `art_${crypto.randomUUID().slice(0, 8)}`;
    const createdAt = Date.now();
    this.handle.db
      .insert(artifacts)
      .values({
        id,
        projectId: input.projectId,
        sourceChatId: input.sourceChatId,
        creatorAgentId: input.creatorAgentId,
        type: input.type,
        title: input.title,
        payloadJson: JSON.stringify(input.payload),
        visibility: input.visibility ?? 'project',
        createdAt,
      })
      .run();
    return this.getById(id)!;
  }

  delete(id: string): boolean {
    const res = this.handle.db
      .delete(artifacts)
      .where(eq(artifacts.id, id))
      .run();
    return res.changes > 0;
  }
}
