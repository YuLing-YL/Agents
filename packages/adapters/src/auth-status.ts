import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CliAuthStatusItem } from '@weagent/shared';
import { resolveCodexCliPath } from './codex/codex-adapter.js';
import { resolveDoubaoCliPath } from './doubao/doubao-cli-adapter.js';
import { DEFAULT_WORKBUDDY_CLI_MJS } from './workbuddy/workbuddy-adapter.js';

const execFileAsync = promisify(execFile);

async function resolveBinaryPath(
  candidates: string[],
  isolatedRoots?: string[],
): Promise<string | null> {
  for (const cand of candidates) {
    if (!cand) continue;
    if (cand.includes('/')) {
      if (
        isolatedRoots &&
        !isolatedRoots.some((root) => cand.startsWith(root))
      ) {
        continue;
      }
      try {
        fs.accessSync(cand, fs.constants.R_OK);
        if (cand.endsWith('.mjs') || cand.endsWith('.js')) {
          return cand;
        }
        fs.accessSync(cand, fs.constants.X_OK);
        return cand;
      } catch {
        continue;
      }
    }
    if (isolatedRoots) continue;
    try {
      const { stdout } = await execFileAsync('which', [cand], { timeout: 2000 });
      const resolved = stdout.trim().split(/\r?\n/)[0];
      if (resolved) return resolved;
    } catch {
      continue;
    }
  }
  return null;
}

export function hasDoubaoLocalSession(homeDir = os.homedir()): boolean {
  const candidates = [
    path.join(
      homeDir,
      'Library',
      'Application Support',
      'doubao_cli',
      'doubao-cli-pc-login',
      'account',
    ),
    path.join(
      homeDir,
      '.config',
      'doubao_cli',
      'doubao-cli-pc-login',
      'account',
    ),
  ];
  return candidates.some((p) => fs.existsSync(p));
}

export function parseDoubaoServiceStatus(stdout: string, stderr: string): boolean {
  const combined = `${stdout}\n${stderr}`.trim();
  if (!combined) return false;
  if (/未开启|没有通过\s*--service-start|not running|stopped/i.test(combined)) {
    return false;
  }
  if (/运行中|已开启|running|pid/i.test(combined)) {
    return true;
  }
  return false;
}

export async function ensureDoubaoBackgroundService(
  cliPath?: string,
  timeoutMs = 12000,
): Promise<{ running: boolean; started: boolean; message: string }> {
  const resolvedCli = resolveDoubaoCliPath(cliPath);
  try {
    const statusRes = await execFileAsync(resolvedCli, ['--service-status'], {
      timeout: 3500,
    });
    if (parseDoubaoServiceStatus(statusRes.stdout || '', statusRes.stderr || '')) {
      return {
        running: true,
        started: false,
        message: '常驻后台服务已运行',
      };
    }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    if (parseDoubaoServiceStatus(e.stdout || '', e.stderr || '')) {
      return {
        running: true,
        started: false,
        message: '常驻后台服务已运行',
      };
    }
  }

  try {
    await execFileAsync(resolvedCli, ['--service-start'], {
      timeout: timeoutMs,
    });
    return {
      running: true,
      started: true,
      message: '已自动启动豆包常驻后台服务',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      running: false,
      started: false,
      message: `常驻后台服务未就绪：${msg.slice(0, 120)}`,
    };
  }
}

export async function restartDoubaoBackgroundService(
  cliPath?: string,
  timeoutMs = 12000,
): Promise<{ running: boolean; restarted: boolean; message: string }> {
  const resolvedCli = resolveDoubaoCliPath(cliPath);
  try {
    await execFileAsync(resolvedCli, ['--service-stop'], {
      timeout: 4000,
    });
  } catch {
    // ignore if service is already stopped or stop timed out cleanly
  }

  try {
    await execFileAsync(resolvedCli, ['--service-start'], {
      timeout: timeoutMs,
    });
    return {
      running: true,
      restarted: true,
      message: '已自动重启豆包常驻后台服务',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      running: false,
      restarted: false,
      message: `重启豆包常驻后台服务失败：${msg.slice(0, 120)}`,
    };
  }
}

export function parseDoubaoAuthStatus(opts: {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut?: boolean;
  hasLocalSession: boolean;
  serviceRunning?: boolean;
}): Omit<CliAuthStatusItem, 'checkedAt'> {
  const combined = `${opts.stdout}\n${opts.stderr}`.trim();

  if (
    opts.timedOut ||
    /auth_unavailable|无法连接身份验证服务|net_error=-7|ETIMEDOUT/i.test(combined)
  ) {
    return {
      providerType: 'doubao_cli',
      name: '豆包 CLI',
      installed: true,
      state: 'network_error',
      hasLocalSession: opts.hasLocalSession,
      serviceRunning: opts.serviceRunning,
      message: opts.hasLocalSession
        ? '本机已保存登录态，但连接豆包认证服务超时（无需重复扫码，请检查网络或将 *.doubao.com 加入代理直连）'
        : '网络无法连接豆包身份验证服务，请检查网络或代理设置后重试',
      loginCommand: 'doubao login',
    };
  }

  if (
    /未登录|not_logged_in|not logged in|请先登录|need login|doubao login/i.test(
      combined,
    )
  ) {
    return {
      providerType: 'doubao_cli',
      name: '豆包 CLI',
      installed: true,
      state: 'logged_out',
      hasLocalSession: opts.hasLocalSession,
      serviceRunning: opts.serviceRunning,
      message: '豆包 CLI 尚未登录，请在终端执行 "doubao login" 扫码登录',
      loginCommand: 'doubao login',
    };
  }

  if (opts.exitCode === 0) {
    const firstLine = combined
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    const accountHint = firstLine ? firstLine.slice(0, 60) : undefined;
    return {
      providerType: 'doubao_cli',
      name: '豆包 CLI',
      installed: true,
      state: 'logged_in',
      hasLocalSession: opts.hasLocalSession,
      serviceRunning: opts.serviceRunning,
      accountHint,
      message: opts.serviceRunning
        ? '已登录且常驻后台服务运行中，免重复验证'
        : '已登录（建议开启常驻后台服务以加速后续唤醒）',
    };
  }

  const summary = combined.slice(0, 140) || `exit=${opts.exitCode ?? 'unknown'}`;
  return {
    providerType: 'doubao_cli',
    name: '豆包 CLI',
    installed: true,
    state: opts.hasLocalSession ? 'unknown' : 'logged_out',
    hasLocalSession: opts.hasLocalSession,
    serviceRunning: opts.serviceRunning,
    message: opts.hasLocalSession
      ? `本机存在已保存会话，但状态校验返回异常：${summary}`
      : `豆包 CLI 登录状态未确认：${summary}`,
    loginCommand: 'doubao login',
  };
}

export async function checkDoubaoAuthStatus(opts?: {
  cliPath?: string;
  homeDir?: string;
  warmupService?: boolean;
  skipNetworkProbes?: boolean;
  isolatedScan?: boolean;
}): Promise<CliAuthStatusItem> {
  const homeDir = opts?.homeDir || os.homedir();
  const isolatedRoots = opts?.isolatedScan ? [homeDir] : undefined;
  const resolvedCli = opts?.cliPath?.trim()
    ? opts.cliPath.trim()
    : await resolveBinaryPath(
        [
          'doubao',
          path.join(homeDir, '.npm-global', 'bin', 'doubao'),
          path.join(homeDir, '.local', 'bin', 'doubao'),
          '/opt/homebrew/bin/doubao',
          '/usr/local/bin/doubao',
        ],
        isolatedRoots,
      );

  if (!resolvedCli) {
    return {
      providerType: 'doubao_cli',
      name: '豆包 CLI',
      installed: false,
      state: 'not_installed',
      message: '未安装豆包官方 CLI（@bytedance/doubao-cli）',
      loginCommand:
        'npm install -g @bytedance/doubao-cli --foreground-scripts && doubao login',
      checkedAt: Date.now(),
    };
  }

  const hasLocalSession = hasDoubaoLocalSession(homeDir);

  if (opts?.skipNetworkProbes) {
    return {
      providerType: 'doubao_cli',
      name: '豆包 CLI',
      installed: true,
      state: hasLocalSession ? 'logged_in' : 'logged_out',
      hasLocalSession,
      message: hasLocalSession
        ? '检测到本机存在已保存的豆包登录态'
        : '未检测到本机豆包登录态，请执行 "doubao login"',
      loginCommand: hasLocalSession ? undefined : 'doubao login',
      checkedAt: Date.now(),
    };
  }

  let serviceRunning: boolean | undefined;
  if (opts?.warmupService !== false && hasLocalSession) {
    const svc = await ensureDoubaoBackgroundService(resolvedCli, 12000);
    serviceRunning = svc.running;
  }

  try {
    const res = await execFileAsync(resolvedCli, ['auth', 'status'], {
      timeout: 8000,
    });
    return {
      ...parseDoubaoAuthStatus({
        stdout: res.stdout || '',
        stderr: res.stderr || '',
        exitCode: 0,
        hasLocalSession,
        serviceRunning,
      }),
      checkedAt: Date.now(),
    };
  } catch (err) {
    const e = err as {
      stdout?: string;
      stderr?: string;
      code?: number | string | null;
      killed?: boolean;
      signal?: string | null;
      message?: string;
    };
    const timedOut =
      Boolean(e.killed) ||
      e.signal === 'SIGTERM' ||
      /timed?\s*out/i.test(e.message || '');
    const exitCode = typeof e.code === 'number' ? e.code : null;
    return {
      ...parseDoubaoAuthStatus({
        stdout: e.stdout || '',
        stderr: e.stderr || e.message || '',
        exitCode,
        timedOut,
        hasLocalSession,
        serviceRunning,
      }),
      checkedAt: Date.now(),
    };
  }
}

export async function checkAllCliAuthStatuses(opts?: {
  homeDir?: string;
  applicationsDir?: string;
  warmupServices?: boolean;
  skipNetworkProbes?: boolean;
  isolatedScan?: boolean;
}): Promise<CliAuthStatusItem[]> {
  const homeDir = opts?.homeDir || os.homedir();
  const appsDir = opts?.applicationsDir || '/Applications';
  const isolatedRoots = opts?.isolatedScan ? [homeDir, appsDir] : undefined;

  const checkAntigravity = async (): Promise<CliAuthStatusItem> => {
    const bin = await resolveBinaryPath(
      ['agy', path.join(homeDir, '.local', 'bin', 'agy')],
      isolatedRoots,
    );
    if (!bin) {
      return {
        providerType: 'antigravity',
        name: 'Antigravity',
        installed: false,
        state: 'not_installed',
        message: '未检测到 agy CLI',
        loginCommand: 'agy login',
        checkedAt: Date.now(),
      };
    }
    const hasSession =
      fs.existsSync(path.join(homeDir, '.gemini', 'antigravity')) ||
      fs.existsSync(path.join(homeDir, '.gemini', 'oauth_creds.json'));
    return {
      providerType: 'antigravity',
      name: 'Antigravity',
      installed: true,
      state: hasSession ? 'logged_in' : 'unknown',
      hasLocalSession: hasSession,
      message: hasSession
        ? '已检测到本机 Antigravity / Google 账号会话'
        : '已安装 agy CLI，但未检测到本地登录目录，如调用失败请执行 "agy login"',
      loginCommand: hasSession ? undefined : 'agy login',
      checkedAt: Date.now(),
    };
  };

  const checkWorkBuddy = async (): Promise<CliAuthStatusItem> => {
    const bin = await resolveBinaryPath(
      [
        'codebuddy',
        path.join(homeDir, '.npm-global', 'bin', 'codebuddy'),
        path.join(homeDir, '.local', 'bin', 'codebuddy'),
        '/opt/homebrew/bin/codebuddy',
        '/usr/local/bin/codebuddy',
        path.join(
          appsDir,
          'WorkBuddy.app',
          'Contents',
          'Resources',
          'app.asar.unpacked',
          'cli',
          'dist',
          'codebuddy-lite-wb.mjs',
        ),
        ...(opts?.isolatedScan ? [] : [DEFAULT_WORKBUDDY_CLI_MJS]),
      ],
      isolatedRoots,
    );
    if (!bin) {
      return {
        providerType: 'workbuddy',
        name: 'WorkBuddy CLI',
        installed: false,
        state: 'not_installed',
        message: '未检测到 WorkBuddy CLI',
        checkedAt: Date.now(),
      };
    }
    const hasSession =
      fs.existsSync(
        path.join(homeDir, 'Library', 'Application Support', 'WorkBuddy'),
      ) || fs.existsSync(path.join(homeDir, '.codebuddy'));
    return {
      providerType: 'workbuddy',
      name: 'WorkBuddy CLI',
      installed: true,
      state: hasSession ? 'logged_in' : 'unknown',
      hasLocalSession: hasSession,
      message: hasSession
        ? '已检测到本机 WorkBuddy 本地会话'
        : '已安装 WorkBuddy CLI，但未检测到本地配置目录',
      checkedAt: Date.now(),
    };
  };

  const checkDsh = async (): Promise<CliAuthStatusItem> => {
    const bin = await resolveBinaryPath(
      [
        'dsh',
        path.join(
          appsDir,
          'DeepSeek Harness.app',
          'Contents',
          'Resources',
          'runtime',
          'cli',
          'bin',
          'dsh',
        ),
        path.join(homeDir, '.local', 'bin', 'dsh'),
        ...(opts?.isolatedScan
          ? []
          : [
              '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
            ]),
      ],
      isolatedRoots,
    );
    if (!bin) {
      return {
        providerType: 'deepseek_harness',
        name: 'DeepSeek Harness',
        installed: false,
        state: 'not_installed',
        message: '未检测到 DeepSeek Harness (dsh)',
        checkedAt: Date.now(),
      };
    }
    const hasSession = fs.existsSync(path.join(homeDir, '.dsh'));
    return {
      providerType: 'deepseek_harness',
      name: 'DeepSeek Harness',
      installed: true,
      state: hasSession ? 'logged_in' : 'unknown',
      hasLocalSession: hasSession,
      message: hasSession
        ? '已检测到 ~/.dsh 本地会话配置'
        : '已安装 dsh CLI，但未检测到 ~/.dsh 配置目录',
      checkedAt: Date.now(),
    };
  };

  const checkCodex = async (): Promise<CliAuthStatusItem> => {
    const bin = await resolveBinaryPath(
      [
        'codex',
        path.join(
          appsDir,
          'ChatGPT.app',
          'Contents',
          'Resources',
          'codex-cli',
          'bin',
          'codex',
        ),
        path.join(homeDir, '.npm-global', 'bin', 'codex'),
        path.join(homeDir, '.local', 'bin', 'codex'),
        '/opt/homebrew/bin/codex',
        '/usr/local/bin/codex',
        ...(opts?.isolatedScan ? [] : [resolveCodexCliPath()]),
      ],
      isolatedRoots,
    );
    if (!bin) {
      return {
        providerType: 'codex',
        name: 'Codex CLI',
        installed: false,
        state: 'not_installed',
        message: '未检测到 Codex CLI',
        loginCommand: 'npm i -g @openai/codex && codex login',
        checkedAt: Date.now(),
      };
    }

    const codexAuthFile = path.join(homeDir, '.codex', 'auth.json');
    if (fs.existsSync(codexAuthFile)) {
      return {
        providerType: 'codex',
        name: 'Codex CLI',
        installed: true,
        state: 'logged_in',
        hasLocalSession: true,
        message: '已检测到 ~/.codex/auth.json 本地授权凭据',
        checkedAt: Date.now(),
      };
    }

    const hasCodexDir = fs.existsSync(path.join(homeDir, '.codex'));
    if (hasCodexDir && !opts?.skipNetworkProbes) {
      try {
        await execFileAsync(bin, ['login', 'status'], { timeout: 3000 });
        return {
          providerType: 'codex',
          name: 'Codex CLI',
          installed: true,
          state: 'logged_in',
          hasLocalSession: true,
          message: 'Codex CLI 登录态验证通过',
          checkedAt: Date.now(),
        };
      } catch {
        // fallthrough to logged_out
      }
    }

    return {
      providerType: 'codex',
      name: 'Codex CLI',
      installed: true,
      state: 'logged_out',
      hasLocalSession: false,
      message: '已安装 Codex CLI，但未检测到登录凭据，请执行 "codex login"',
      loginCommand: 'codex login',
      checkedAt: Date.now(),
    };
  };

  const checkClaude = async (): Promise<CliAuthStatusItem> => {
    const bin = await resolveBinaryPath(
      [
        'claude',
        path.join(homeDir, '.npm-global', 'bin', 'claude'),
        path.join(homeDir, '.local', 'bin', 'claude'),
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
      ],
      isolatedRoots,
    );
    if (!bin) {
      return {
        providerType: 'claude',
        name: 'Claude Code CLI',
        installed: false,
        state: 'not_installed',
        message: '未检测到 Claude Code CLI',
        loginCommand: 'npm i -g @anthropic-ai/claude-code && claude',
        checkedAt: Date.now(),
      };
    }
    const hasSession =
      fs.existsSync(path.join(homeDir, '.claude', '.credentials.json')) ||
      fs.existsSync(path.join(homeDir, '.claude.json'));
    return {
      providerType: 'claude',
      name: 'Claude Code CLI',
      installed: true,
      state: hasSession ? 'logged_in' : 'unknown',
      hasLocalSession: hasSession,
      message: hasSession
        ? '已检测到本机 Claude Code 授权凭据'
        : '已安装 Claude Code CLI，尚未检测到本地登录凭据',
      loginCommand: hasSession ? undefined : 'claude',
      checkedAt: Date.now(),
    };
  };

  const checkGemini = async (): Promise<CliAuthStatusItem> => {
    const bin = await resolveBinaryPath(
      [
        'gemini',
        path.join(homeDir, '.npm-global', 'bin', 'gemini'),
        path.join(homeDir, '.local', 'bin', 'gemini'),
        '/opt/homebrew/bin/gemini',
        '/usr/local/bin/gemini',
      ],
      isolatedRoots,
    );
    if (!bin) {
      return {
        providerType: 'gemini',
        name: 'Gemini CLI',
        installed: false,
        state: 'not_installed',
        message: '未检测到 Gemini CLI',
        checkedAt: Date.now(),
      };
    }
    const hasSession =
      Boolean(process.env.GEMINI_API_KEY) ||
      fs.existsSync(path.join(homeDir, '.gemini', 'oauth_creds.json'));
    return {
      providerType: 'gemini',
      name: 'Gemini CLI',
      installed: true,
      state: hasSession ? 'logged_in' : 'logged_out',
      hasLocalSession: hasSession,
      message: hasSession
        ? '已检测到 Gemini CLI 凭据（API Key 或 OAuth）'
        : '已安装 Gemini CLI，未检测到本地凭据',
      loginCommand: hasSession ? undefined : 'gemini',
      checkedAt: Date.now(),
    };
  };

  const safe = async (
    fallback: Omit<CliAuthStatusItem, 'checkedAt'>,
    fn: () => Promise<CliAuthStatusItem>,
  ): Promise<CliAuthStatusItem> => {
    try {
      return await fn();
    } catch (err) {
      return {
        ...fallback,
        message: err instanceof Error ? err.message : String(err),
        checkedAt: Date.now(),
      };
    }
  };

  return Promise.all([
    safe(
      {
        providerType: 'doubao_cli',
        name: '豆包 CLI',
        installed: false,
        state: 'unknown',
        message: '检测豆包 CLI 登录状态失败',
      },
      () =>
        checkDoubaoAuthStatus({
          homeDir,
          warmupService: opts?.warmupServices,
          skipNetworkProbes: opts?.skipNetworkProbes,
          isolatedScan: opts?.isolatedScan,
        }),
    ),
    safe(
      {
        providerType: 'antigravity',
        name: 'Antigravity',
        installed: false,
        state: 'unknown',
        message: '检测 Antigravity 登录状态失败',
      },
      checkAntigravity,
    ),
    safe(
      {
        providerType: 'workbuddy',
        name: 'WorkBuddy CLI',
        installed: false,
        state: 'unknown',
        message: '检测 WorkBuddy 登录状态失败',
      },
      checkWorkBuddy,
    ),
    safe(
      {
        providerType: 'deepseek_harness',
        name: 'DeepSeek Harness',
        installed: false,
        state: 'unknown',
        message: '检测 DeepSeek Harness 登录状态失败',
      },
      checkDsh,
    ),
    safe(
      {
        providerType: 'codex',
        name: 'Codex CLI',
        installed: false,
        state: 'unknown',
        message: '检测 Codex CLI 登录状态失败',
      },
      checkCodex,
    ),
    safe(
      {
        providerType: 'claude',
        name: 'Claude Code CLI',
        installed: false,
        state: 'unknown',
        message: '检测 Claude Code CLI 登录状态失败',
      },
      checkClaude,
    ),
    safe(
      {
        providerType: 'gemini',
        name: 'Gemini CLI',
        installed: false,
        state: 'unknown',
        message: '检测 Gemini CLI 登录状态失败',
      },
      checkGemini,
    ),
  ]);
}
