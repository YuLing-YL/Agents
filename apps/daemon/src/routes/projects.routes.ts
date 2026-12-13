import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { FileTreeNode } from '@weagent/shared';
import type { DaemonContext } from '../context.js';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.turbo',
  '.next',
  '__pycache__',
  '.venv',
]);

function buildFileTree(
  rootDir: string,
  currentDir: string,
  depth: number,
  maxDepth = 4,
): FileTreeNode[] {
  if (depth > maxDepth || !fs.existsSync(currentDir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return [];
  }

  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const nodes: FileTreeNode[] = [];
  for (const entry of entries.slice(0, 120)) {
    if (entry.name.startsWith('.') && entry.name !== '.env.example') {
      if (entry.isDirectory() || entry.name === '.DS_Store') continue;
    }
    if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;

    const fullPath = path.join(currentDir, entry.name);
    const relativePath = path.relative(rootDir, fullPath);
    if (entry.isDirectory()) {
      nodes.push({
        name: entry.name,
        path: fullPath,
        relativePath,
        type: 'directory',
        children: buildFileTree(rootDir, fullPath, depth + 1, maxDepth),
      });
    } else {
      nodes.push({
        name: entry.name,
        path: fullPath,
        relativePath,
        type: 'file',
      });
    }
  }
  return nodes;
}

export async function registerProjectRoutes(
  app: FastifyInstance,
  ctx: DaemonContext,
): Promise<void> {
  app.get('/api/projects', async () => {
    return { projects: ctx.repos.projects.list() };
  });

  app.post('/api/projects', async (req, reply) => {
    const schema = z.object({
      name: z.string().optional(),
      rootPath: z.string().min(1),
    });
    const body = schema.parse(req.body);
    const resolved = path.resolve(body.rootPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return reply.code(400).send({ error: `目录不存在: ${resolved}` });
    }
    const project = ctx.repos.projects.createOrGet({
      rootPath: resolved,
      name: body.name,
    });
    return { project };
  });

  app.get<{ Params: { id: string } }>(
    '/api/projects/:id/files',
    async (req, reply) => {
      const project = ctx.repos.projects.getById(req.params.id);
      if (!project) return reply.code(404).send({ error: '项目不存在' });
      const tree = buildFileTree(project.rootPath, project.rootPath, 0, 4);
      return { project, tree };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/projects/:id/artifacts',
    async (req, reply) => {
      const project = ctx.repos.projects.getById(req.params.id);
      if (!project) return reply.code(404).send({ error: '项目不存在' });
      return { artifacts: ctx.repos.artifacts.listByProject(project.id) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/projects/:id',
    async (req, reply) => {
      const ok = ctx.repos.projects.delete(req.params.id);
      if (!ok) return reply.code(404).send({ error: '项目不存在' });
      return { ok: true };
    },
  );
}
