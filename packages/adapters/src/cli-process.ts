import { spawn, type ChildProcess } from 'node:child_process';

export interface RunCliProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  stdinText?: string;
  signal: AbortSignal;
  onStdoutLine: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

export async function runDetachedCliProcess(
  opts: RunCliProcessOptions,
): Promise<{ exitCode: number | null; stderr: string; aborted: boolean }> {
  const child: ChildProcess = spawn(opts.command, opts.args, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    detached: true,
    stdio: [opts.stdinText !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });

  if (opts.stdinText !== undefined && child.stdin) {
    child.stdin.write(opts.stdinText);
    child.stdin.end();
  }

  let stdoutBuf = '';
  let stderrFull = '';
  let stderrBuf = '';

  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdoutBuf += chunk;
    let idx: number;
    while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (line) opts.onStdoutLine(line);
    }
  });

  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderrFull += chunk;
    if (opts.onStderrLine) {
      stderrBuf += chunk;
      let idx: number;
      while ((idx = stderrBuf.indexOf('\n')) !== -1) {
        const line = stderrBuf.slice(0, idx).trim();
        stderrBuf = stderrBuf.slice(idx + 1);
        if (line) opts.onStderrLine(line);
      }
    }
  });

  const killGroup = () => {
    const pid = child.pid;
    if (!pid) return;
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
  };

  if (opts.signal.aborted) {
    killGroup();
  } else {
    opts.signal.addEventListener('abort', killGroup, { once: true });
  }

  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.on('error', (err) => {
      opts.signal.removeEventListener('abort', killGroup);
      reject(err);
    });
    child.on('close', (code) => {
      opts.signal.removeEventListener('abort', killGroup);
      if (stdoutBuf.trim()) opts.onStdoutLine(stdoutBuf.trim());
      if (opts.onStderrLine && stderrBuf.trim()) {
        opts.onStderrLine(stderrBuf.trim());
      }
      resolve(code);
    });
  });

  return {
    exitCode,
    stderr: stderrFull.trim(),
    aborted: opts.signal.aborted,
  };
}
