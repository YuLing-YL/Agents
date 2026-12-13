import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import readline from 'node:readline';
import type { ResolvedMcpServer } from '@weagent/shared';
import type { McpJsonRpcResponse } from './server.js';

export interface McpUpstreamToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolCallOutcome {
  contentText: string;
  isError: boolean;
  rawResult: unknown;
}

interface PendingStdioRequest {
  resolve: (value: McpJsonRpcResponse) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

function formatMcpContentResult(result: unknown): string {
  if (!result || typeof result !== 'object') {
    return String(result ?? '');
  }
  const obj = result as { content?: unknown };
  if (Array.isArray(obj.content)) {
    return obj.content
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'text' in item) {
          return String((item as { text: unknown }).text ?? '');
        }
        return JSON.stringify(item);
      })
      .filter(Boolean)
      .join('\n');
  }
  return JSON.stringify(result, null, 2);
}

function parseSseJsonRpc(
  sseText: string,
  expectedId: string | number | null,
): McpJsonRpcResponse | null {
  let fallback: McpJsonRpcResponse | null = null;
  const lines = sseText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const parsed = JSON.parse(data) as McpJsonRpcResponse;
      if (parsed && typeof parsed === 'object' && parsed.jsonrpc === '2.0') {
        if (expectedId !== null && parsed.id === expectedId) {
          return parsed;
        }
        if ('result' in parsed || 'error' in parsed) {
          fallback = parsed;
        }
      }
    } catch {
      // ignore non-JSON SSE frame
    }
  }
  return fallback;
}

export function buildServerFingerprint(server: ResolvedMcpServer): string {
  return crypto
    .createHash('sha1')
    .update(
      JSON.stringify({
        transport: server.transport,
        url: server.url,
        headers: server.headers,
        command: server.command,
        args: server.args,
        env: server.env,
      }),
    )
    .digest('hex')
    .slice(0, 12);
}

export class McpUpstreamClient {
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private httpSessionId: string | null = null;
  private stdioChild: ChildProcessWithoutNullStreams | null = null;
  private stdioRl: readline.Interface | null = null;
  private readonly pendingStdio = new Map<string | number, PendingStdioRequest>();
  private nextRpcId = 1;
  private disposed = false;

  constructor(
    readonly server: ResolvedMcpServer,
    private readonly timeoutMs = 30_000,
  ) {}

  private ensureStdioChild(): ChildProcessWithoutNullStreams {
    if (this.stdioChild && !this.stdioChild.killed && this.stdioChild.exitCode === null) {
      return this.stdioChild;
    }
    if (!this.server.command) {
      throw new Error(`Stdio MCP server "${this.server.name}" missing command`);
    }

    const child = spawn(this.server.command, this.server.args || [], {
      env: {
        ...process.env,
        ...(this.server.env || {}),
      },
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) return;
      try {
        const msg = JSON.parse(trimmed) as McpJsonRpcResponse;
        if (
          msg &&
          typeof msg === 'object' &&
          msg.id !== undefined &&
          msg.id !== null
        ) {
          const entry = this.pendingStdio.get(msg.id);
          if (entry) {
            this.pendingStdio.delete(msg.id);
            clearTimeout(entry.timer);
            entry.resolve(msg);
          }
        }
      } catch {
        // ignore noisy non-JSON stdout lines
      }
    });

    const failAllPending = (errMsg: string) => {
      for (const [id, entry] of this.pendingStdio.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(errMsg));
        this.pendingStdio.delete(id);
      }
      if (this.stdioChild === child) {
        this.stdioChild = null;
        this.stdioRl?.close();
        this.stdioRl = null;
        this.initialized = false;
        this.initPromise = null;
      }
    };

    child.on('error', (err) => {
      failAllPending(`MCP stdio process error (${this.server.name}): ${err.message}`);
    });
    child.on('close', (code) => {
      failAllPending(
        `MCP stdio process exited (${this.server.name}, code=${code ?? 'null'})`,
      );
    });

    this.stdioChild = child;
    this.stdioRl = rl;
    return child;
  }

  private async forwardHttp(
    payload: Record<string, unknown>,
    isNotification: boolean,
    signal?: AbortSignal,
  ): Promise<McpJsonRpcResponse | null> {
    if (!this.server.url) {
      throw new Error(`HTTP MCP server "${this.server.name}" missing url`);
    }

    const timeoutCtrl = new AbortController();
    const timer = setTimeout(() => timeoutCtrl.abort(), this.timeoutMs);
    const onAbort = () => timeoutCtrl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(this.server.headers || {}),
      };
      if (this.httpSessionId) {
        headers['mcp-session-id'] = this.httpSessionId;
      }

      const res = await fetch(this.server.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: timeoutCtrl.signal,
      });

      const returnedSessionId = res.headers.get('mcp-session-id');
      if (returnedSessionId) {
        this.httpSessionId = returnedSessionId;
      }

      if (isNotification || res.status === 202 || res.status === 204) {
        return null;
      }

      const text = await res.text();
      if (!res.ok) {
        throw new Error(
          `HTTP MCP "${this.server.name}" returned ${res.status}: ${text.slice(0, 300)}`,
        );
      }
      if (!text.trim()) {
        return null;
      }

      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('text/event-stream') || text.trimStart().startsWith('data:')) {
        const expectedId =
          payload.id !== undefined ? (payload.id as string | number | null) : null;
        const parsed = parseSseJsonRpc(text, expectedId);
        if (!parsed) {
          throw new Error(`Failed to parse SSE JSON-RPC response from "${this.server.name}"`);
        }
        return parsed;
      }

      return JSON.parse(text) as McpJsonRpcResponse;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private async forwardStdio(
    payload: Record<string, unknown>,
    isNotification: boolean,
    signal?: AbortSignal,
  ): Promise<McpJsonRpcResponse | null> {
    const child = this.ensureStdioChild();
    if (isNotification) {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
      return null;
    }

    const originalId = payload.id !== undefined ? (payload.id as string | number | null) : null;
    const wireId = originalId !== null ? originalId : `wea_${this.nextRpcId++}`;
    const wirePayload = { ...payload, id: wireId };

    return new Promise<McpJsonRpcResponse>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Aborted'));
        return;
      }

      const onAbort = () => {
        const entry = this.pendingStdio.get(wireId);
        if (entry) {
          this.pendingStdio.delete(wireId);
          clearTimeout(entry.timer);
        }
        reject(new Error('Aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        this.pendingStdio.delete(wireId);
        signal?.removeEventListener('abort', onAbort);
        reject(new Error(`Stdio MCP "${this.server.name}" timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      this.pendingStdio.set(wireId, {
        timer,
        resolve: (msg) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(
            originalId !== wireId ? { ...msg, id: originalId } : msg,
          );
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      });

      child.stdin.write(`${JSON.stringify(wirePayload)}\n`, (err) => {
        if (err) {
          this.pendingStdio.delete(wireId);
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        }
      });
    });
  }

  async forwardRawJsonRpc(
    rawBody: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpJsonRpcResponse | null> {
    if (this.disposed) {
      throw new Error(`MCP client "${this.server.name}" already disposed`);
    }
    const method = typeof rawBody.method === 'string' ? rawBody.method : '';
    const isNotification =
      method.startsWith('notifications/') ||
      (rawBody.id === undefined && method === 'initialized');

    const payload: Record<string, unknown> = {
      jsonrpc: '2.0',
      ...rawBody,
    };

    if (this.server.transport === 'http') {
      return this.forwardHttp(payload, isNotification, signal);
    }
    return this.forwardStdio(payload, isNotification, signal);
  }

  async initialize(signal?: AbortSignal): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const id = this.nextRpcId++;
      const res = await this.forwardRawJsonRpc(
        {
          jsonrpc: '2.0',
          id,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'weagent', version: '0.1.0' },
          },
        },
        signal,
      );
      if (res?.error) {
        throw new Error(res.error.message || 'MCP initialize failed');
      }
      try {
        await this.forwardRawJsonRpc(
          { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
          signal,
        );
      } catch {
        // Optional notification — ignore if upstream does not accept it
      }
      this.initialized = true;
    })().finally(() => {
      if (!this.initialized) {
        this.initPromise = null;
      }
    });

    return this.initPromise;
  }

  async listTools(signal?: AbortSignal): Promise<McpUpstreamToolDefinition[]> {
    await this.initialize(signal);
    const id = this.nextRpcId++;
    const res = await this.forwardRawJsonRpc(
      {
        jsonrpc: '2.0',
        id,
        method: 'tools/list',
        params: {},
      },
      signal,
    );
    if (res?.error) {
      throw new Error(res.error.message || 'MCP tools/list failed');
    }
    const result = (res?.result || {}) as { tools?: McpUpstreamToolDefinition[] };
    return Array.isArray(result.tools) ? result.tools : [];
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolCallOutcome> {
    await this.initialize(signal);
    const id = this.nextRpcId++;
    const res = await this.forwardRawJsonRpc(
      {
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: {
          name,
          arguments: args,
        },
      },
      signal,
    );
    if (res?.error) {
      return {
        contentText: `MCP Error (${res.error.code}): ${res.error.message}`,
        isError: true,
        rawResult: res.error,
      };
    }
    const result = res?.result as { content?: unknown; isError?: boolean } | undefined;
    return {
      contentText: formatMcpContentResult(result),
      isError: Boolean(result?.isError),
      rawResult: result,
    };
  }

  getStdioPid(): number | undefined {
    return this.stdioChild?.pid;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.initialized = false;
    this.initPromise = null;
    for (const [id, entry] of this.pendingStdio.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Client disposed'));
      this.pendingStdio.delete(id);
    }
    if (this.stdioRl) {
      this.stdioRl.close();
      this.stdioRl = null;
    }
    if (this.stdioChild) {
      const child = this.stdioChild;
      const pid = child.pid;
      this.stdioChild = null;
      if (pid) {
        try {
          process.kill(-pid, 'SIGTERM');
        } catch {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
        setTimeout(() => {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            // ignore
          }
        }, 1200).unref();
      } else {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }
  }
}
