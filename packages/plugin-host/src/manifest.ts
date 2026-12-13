import path from 'node:path';
import { z } from 'zod';
import type { PluginKind, PluginManifest } from '@weagent/shared';

export const mcpStdioSchema = z.object({
  transport: z.literal('stdio'),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
  cwd: z.string().optional(),
});

export const mcpHttpSchema = z.object({
  transport: z.literal('http'),
  url: z.string().url(),
  headers: z.record(z.string()).optional(),
});

export const mcpServerManifestSchema = z.discriminatedUnion('transport', [
  mcpStdioSchema,
  mcpHttpSchema,
]);

export const skillManifestSchema = z.object({
  skillName: z.string().min(1),
  description: z.string().optional(),
  entryFilePath: z.string().optional(),
  inlineContent: z.string().optional(),
});

export const pluginManifestSchema = z.object({
  description: z.string().optional(),
  mcp: mcpServerManifestSchema.optional(),
  skill: skillManifestSchema.optional(),
  importedFrom: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
});

export function validatePluginManifest(
  kind: PluginKind,
  manifest: unknown,
): PluginManifest {
  const parsed = pluginManifestSchema.parse(manifest);
  if (kind === 'mcp_server' && !parsed.mcp) {
    throw new Error('mcp_server plugin requires manifest.mcp configuration');
  }
  if (kind === 'skill' && !parsed.skill) {
    throw new Error('skill plugin requires manifest.skill configuration');
  }
  return parsed;
}

export interface ParsedSkillFile {
  name: string;
  description?: string;
  version?: string;
  body: string;
  rawContent: string;
}

export function parseSkillMarkdown(
  rawContent: string,
  filePath?: string,
): ParsedSkillFile {
  const fallbackName = filePath
    ? path.basename(path.dirname(filePath))
    : 'custom-skill';

  const trimmed = rawContent.trimStart();
  if (!trimmed.startsWith('---')) {
    return {
      name: fallbackName,
      body: rawContent.trim(),
      rawContent,
    };
  }

  const match = trimmed.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return {
      name: fallbackName,
      body: rawContent.trim(),
      rawContent,
    };
  }

  const frontmatter = match[1];
  const body = match[2].trim();
  const fields: Record<string, string> = {};

  const lines = frontmatter.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    let val = kv[2].trim();
    if (val === '>-' || val === '|-' || val === '|' || val === '>') {
      const multiLines: string[] = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) {
        i++;
        multiLines.push(lines[i].trim());
      }
      val = multiLines.join(' ');
    } else if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    fields[key] = val;
  }

  return {
    name: fields.name || fallbackName,
    description: fields.description,
    version: fields.version,
    body,
    rawContent,
  };
}
