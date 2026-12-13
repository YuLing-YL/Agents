import { desc, eq } from 'drizzle-orm';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Project } from '@weagent/shared';
import type { WeAgentDbHandle } from '../db.js';
import { projects } from '../schema.js';

function mapRow(row: typeof projects.$inferSelect): Project {
  return {
    id: row.id,
    name: row.name,
    rootPath: row.rootPath,
    isGitRepo: row.isGitRepo,
    createdAt: row.createdAt,
  };
}

export class ProjectsRepository {
  constructor(private readonly handle: WeAgentDbHandle) {}

  list(): Project[] {
    const rows = this.handle.db
      .select()
      .from(projects)
      .orderBy(desc(projects.createdAt))
      .all();
    return rows.map(mapRow);
  }

  getById(id: string): Project | null {
    const row = this.handle.db
      .select()
      .from(projects)
      .where(eq(projects.id, id))
      .get();
    return row ? mapRow(row) : null;
  }

  getByRootPath(rootPath: string): Project | null {
    const resolved = path.resolve(rootPath);
    const row = this.handle.db
      .select()
      .from(projects)
      .where(eq(projects.rootPath, resolved))
      .get();
    return row ? mapRow(row) : null;
  }

  createOrGet(input: { rootPath: string; name?: string }): Project {
    const resolved = path.resolve(input.rootPath);
    const existing = this.getByRootPath(resolved);
    if (existing) return existing;

    const isGitRepo = fs.existsSync(path.join(resolved, '.git'));
    const project: Project = {
      id: `proj_${crypto.randomUUID().slice(0, 8)}`,
      name: input.name?.trim() || path.basename(resolved) || resolved,
      rootPath: resolved,
      isGitRepo,
      createdAt: Date.now(),
    };

    this.handle.db
      .insert(projects)
      .values({
        id: project.id,
        name: project.name,
        rootPath: project.rootPath,
        isGitRepo: project.isGitRepo,
        createdAt: project.createdAt,
      })
      .run();

    return project;
  }

  delete(id: string): boolean {
    const result = this.handle.db
      .delete(projects)
      .where(eq(projects.id, id))
      .run();
    return result.changes > 0;
  }
}
