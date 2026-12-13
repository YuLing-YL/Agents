import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function resolveDataDir(overrideDir?: string): string {
  const dir =
    overrideDir ||
    process.env.WEAGENT_DATA_DIR ||
    path.join(os.homedir(), '.weagent');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

export function resolveRuntimeDir(dataDir: string): string {
  const runtimeDir = path.join(dataDir, 'runtime');
  if (!fs.existsSync(runtimeDir)) {
    fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  }
  return runtimeDir;
}
