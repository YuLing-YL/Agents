import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDaemonServer } from './server.js';

const port = Number(process.env.WEAGENT_PORT || 4789);
const host = process.env.WEAGENT_HOST || '127.0.0.1';
const MAX_LOG_BYTES = 5 * 1024 * 1024;
let activeDataDir: string | undefined;

function resolveLogFilePath(dataDir?: string): string {
  const dir =
    dataDir ||
    activeDataDir ||
    process.env.WEAGENT_DATA_DIR ||
    path.join(os.homedir(), '.weagent');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return path.join(dir, 'daemon.log');
}

function formatErr(err: unknown): string {
  if (err instanceof Error) {
    return err.stack || err.message;
  }
  return String(err);
}

function appendDaemonLog(
  level: 'INFO' | 'WARN' | 'ERROR',
  message: string,
  dataDir?: string,
): void {
  try {
    const logPath = resolveLogFilePath(dataDir);
    if (fs.existsSync(logPath)) {
      const stat = fs.statSync(logPath);
      if (stat.size >= MAX_LOG_BYTES) {
        try {
          fs.renameSync(logPath, `${logPath}.prev`);
        } catch {
          fs.truncateSync(logPath, 0);
        }
      }
    }
    fs.appendFileSync(
      logPath,
      `[${new Date().toISOString()}] [${level}] ${message}\n`,
      'utf8',
    );
  } catch {
    // ignore log write failures
  }
}

process.on('unhandledRejection', (reason) => {
  const msg = `unhandledRejection: ${formatErr(reason)}`;
  console.error(`[weagent-daemon] ${msg}`);
  appendDaemonLog('ERROR', msg);
});

process.on('uncaughtException', (err) => {
  const msg = `uncaughtException: ${formatErr(err)}`;
  console.error(`[weagent-daemon] ${msg}`);
  appendDaemonLog('ERROR', msg);
  if ((err as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
    process.exit(1);
  }
});

async function main() {
  const daemon = await createDaemonServer();
  activeDataDir = daemon.ctx.dataDir;
  const address = await daemon.start(port, host);
  const startMsg = `listening on ${address} (dataDir=${daemon.ctx.dataDir})`;
  console.log(`[weagent-daemon] ${startMsg}`);
  appendDaemonLog('INFO', startMsg, daemon.ctx.dataDir);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const stopMsg = `received ${signal}, cleaning up...`;
    console.log(`[weagent-daemon] ${stopMsg}`);
    appendDaemonLog('INFO', stopMsg, daemon.ctx.dataDir);
    await daemon.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  const msg = `fatal error: ${formatErr(err)}`;
  console.error(`[weagent-daemon] ${msg}`);
  appendDaemonLog('ERROR', msg);
  process.exit(1);
});
