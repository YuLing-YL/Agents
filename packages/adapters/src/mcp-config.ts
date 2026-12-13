import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ResolvedMcpServer } from '@weagent/shared';

export function formatMcpConfigJson(servers: ResolvedMcpServer[]): string {
  const mcpServers: Record<string, unknown> = {};
  for (const s of servers) {
    if (s.transport === 'http') {
      mcpServers[s.name] = {
        type: 'http',
        url: s.url,
        ...(s.headers ? { headers: s.headers } : {}),
      };
    } else {
      mcpServers[s.name] = {
        command: s.command,
        args: s.args || [],
        ...(s.env ? { env: s.env } : {}),
      };
    }
  }
  return JSON.stringify({ mcpServers }, null, 2);
}

export function writeTempMcpConfigFile(
  prefix: string,
  servers: ResolvedMcpServer[],
): string {
  const filePath = path.join(
    os.tmpdir(),
    `${prefix}${crypto.randomUUID().slice(0, 8)}.json`,
  );
  fs.writeFileSync(filePath, formatMcpConfigJson(servers), { mode: 0o600 });
  return filePath;
}

export function cleanupTempFile(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup failure
  }
}
