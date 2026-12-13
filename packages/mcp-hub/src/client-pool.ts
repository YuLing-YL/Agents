import type { ResolvedMcpServer } from '@weagent/shared';
import {
  buildServerFingerprint,
  McpUpstreamClient,
} from './upstream-client.js';

interface PoolEntry {
  fingerprint: string;
  client: McpUpstreamClient;
  lastUsedAt: number;
}

export class McpClientPool {
  private readonly entries = new Map<string, PoolEntry>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(private readonly idleTtlMs = 5 * 60 * 1000) {
    if (idleTtlMs > 0) {
      const intervalMs = Math.min(Math.max(Math.floor(idleTtlMs / 2), 50), 30_000);
      this.sweepTimer = setInterval(() => {
        this.sweepIdle();
      }, intervalMs);
      this.sweepTimer.unref();
    }
  }

  getOrCreate(key: string, server: ResolvedMcpServer): McpUpstreamClient {
    const fingerprint = buildServerFingerprint(server);
    const now = Date.now();
    const existing = this.entries.get(key);
    if (existing && existing.fingerprint === fingerprint) {
      existing.lastUsedAt = now;
      return existing.client;
    }
    if (existing) {
      void existing.client.dispose();
    }
    const client = new McpUpstreamClient(server);
    this.entries.set(key, { fingerprint, client, lastUsedAt: now });
    return client;
  }

  size(): number {
    return this.entries.size;
  }

  async evict(key: string): Promise<void> {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.entries.delete(key);
    await existing.client.dispose();
  }

  sweepIdle(now = Date.now()): void {
    if (this.idleTtlMs <= 0) return;
    for (const [key, entry] of this.entries.entries()) {
      if (now - entry.lastUsedAt >= this.idleTtlMs) {
        this.entries.delete(key);
        void entry.client.dispose();
      }
    }
  }

  async disposeAll(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    const disposals = Array.from(this.entries.values()).map((entry) =>
      entry.client.dispose(),
    );
    this.entries.clear();
    await Promise.allSettled(disposals);
  }
}
