import { createRequire } from 'node:module';
import type Database from 'better-sqlite3';

interface NodeSqliteRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

interface NodeSqliteStatement {
  run: (...params: unknown[]) => NodeSqliteRunResult;
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
  setReturnArrays?: (enabled: boolean) => void;
}

interface NodeSqliteDatabaseSync {
  exec: (sql: string) => void;
  prepare: (sql: string) => NodeSqliteStatement;
  close: () => void;
}

interface NodeSqliteModule {
  DatabaseSync: new (path: string) => NodeSqliteDatabaseSync;
}

const require = createRequire(import.meta.url);

function loadNodeSqliteModule(): NodeSqliteModule | null {
  try {
    const mod = require('node:sqlite') as Partial<NodeSqliteModule>;
    if (mod && typeof mod.DatabaseSync === 'function') {
      return mod as NodeSqliteModule;
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeParam(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function normalizeParams(params: unknown[]): unknown[] {
  return params.map(normalizeParam);
}

class NodeSqliteCompatStatement {
  private readonly rawStmt: NodeSqliteStatement;

  constructor(rawStmt: NodeSqliteStatement) {
    this.rawStmt = rawStmt;
  }

  run(...params: unknown[]) {
    this.rawStmt.setReturnArrays?.(false);
    const res = this.rawStmt.run(...normalizeParams(params));
    return {
      changes: Number(res.changes),
      lastInsertRowid: res.lastInsertRowid,
    };
  }

  get(...params: unknown[]) {
    this.rawStmt.setReturnArrays?.(false);
    return this.rawStmt.get(...normalizeParams(params));
  }

  all(...params: unknown[]) {
    this.rawStmt.setReturnArrays?.(false);
    return this.rawStmt.all(...normalizeParams(params));
  }

  raw(toggle = true) {
    const rawStmt = this.rawStmt;
    const useArrays = Boolean(toggle);
    return {
      get: (...params: unknown[]) => {
        rawStmt.setReturnArrays?.(useArrays);
        return rawStmt.get(...normalizeParams(params));
      },
      all: (...params: unknown[]) => {
        rawStmt.setReturnArrays?.(useArrays);
        return rawStmt.all(...normalizeParams(params));
      },
    };
  }
}

class NodeSqliteCompatDatabase {
  private readonly inner: NodeSqliteDatabaseSync;

  constructor(inner: NodeSqliteDatabaseSync) {
    this.inner = inner;
  }

  prepare(sql: string) {
    return new NodeSqliteCompatStatement(this.inner.prepare(sql));
  }

  exec(sql: string) {
    this.inner.exec(sql);
    return this;
  }

  pragma(source: string, options?: { simple?: boolean }): unknown {
    if (source.includes('=')) {
      this.inner.exec(`PRAGMA ${source}`);
      return undefined;
    }
    const stmt = this.inner.prepare(`PRAGMA ${source}`);
    stmt.setReturnArrays?.(false);
    const rows = stmt.all() as Array<Record<string, unknown>>;
    if (options?.simple) {
      const first = rows[0];
      return first ? Object.values(first)[0] : undefined;
    }
    return rows;
  }

  transaction<T extends (...args: unknown[]) => unknown>(fn: T) {
    const runWithMode =
      (mode: 'DEFERRED' | 'IMMEDIATE' | 'EXCLUSIVE') =>
      (...args: Parameters<T>): ReturnType<T> => {
        this.inner.exec(`BEGIN ${mode}`);
        try {
          const result = fn(...args) as ReturnType<T>;
          this.inner.exec('COMMIT');
          return result;
        } catch (err) {
          try {
            this.inner.exec('ROLLBACK');
          } catch {
            // ignore rollback errors if connection already closed/aborted
          }
          throw err;
        }
      };

    const runner = runWithMode('DEFERRED') as ((
      ...args: Parameters<T>
    ) => ReturnType<T>) & {
      default: (...args: Parameters<T>) => ReturnType<T>;
      deferred: (...args: Parameters<T>) => ReturnType<T>;
      immediate: (...args: Parameters<T>) => ReturnType<T>;
      exclusive: (...args: Parameters<T>) => ReturnType<T>;
    };
    runner.default = runWithMode('DEFERRED');
    runner.deferred = runWithMode('DEFERRED');
    runner.immediate = runWithMode('IMMEDIATE');
    runner.exclusive = runWithMode('EXCLUSIVE');
    return runner;
  }

  close() {
    this.inner.close();
  }
}

export function openNodeSqliteCompat(dbPath: string): Database.Database | null {
  const mod = loadNodeSqliteModule();
  if (!mod) return null;
  const inner = new mod.DatabaseSync(dbPath);
  return new NodeSqliteCompatDatabase(inner) as unknown as Database.Database;
}
