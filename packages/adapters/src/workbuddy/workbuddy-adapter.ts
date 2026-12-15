import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AdapterHealth,
  PermissionTier,
  ProviderModelOption,
  ReasoningEffort,
  ResolvedMcpServer,
  ToolCallBlock,
} from '@weagent/shared';
import { AcpWorkerPool } from '../acp-client.js';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';
import { runDetachedCliProcess } from '../cli-process.js';
import { cleanupTempFile, writeTempMcpConfigFile } from '../mcp-config.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_WORKBUDDY_CLI_MJS =
  '/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs';

const WORKBUDDY_EFFORTS: ReasoningEffort[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

export const DEFAULT_WORKBUDDY_MODELS: ProviderModelOption[] = [
  { id: 'auto', name: 'Auto (WorkBuddy 自动调度)', supportedEfforts: WORKBUDDY_EFFORTS, defaultEffort: 'default' },
  { id: 'glm-5v-turbo', name: 'GLM-5V Turbo', supportedEfforts: WORKBUDDY_EFFORTS, defaultEffort: 'default' },
  { id: 'glm-5.1', name: 'GLM-5.1', supportedEfforts: WORKBUDDY_EFFORTS, defaultEffort: 'default' },
  { id: 'glm-5.0-turbo', name: 'GLM-5.0 Turbo', supportedEfforts: WORKBUDDY_EFFORTS, defaultEffort: 'default' },
  { id: 'kimi-k2.5', name: 'Kimi K2.5', supportedEfforts: WORKBUDDY_EFFORTS, defaultEffort: 'default' },
  { id: 'minimax-m2.7', name: 'MiniMax M2.7', supportedEfforts: WORKBUDDY_EFFORTS, defaultEffort: 'default' },
  { id: 'deepseek-v3-2-volc', name: 'DeepSeek V3.2 (Volc)', supportedEfforts: WORKBUDDY_EFFORTS, defaultEffort: 'default' },
];

export function parseWorkBuddyHelpModels(helpText: string): ProviderModelOption[] {
  const match = helpText.match(/Currently supported:\s*\(([^)]+)\)/i);
  if (!match) return [];
  return match[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((id) => ({
      id,
      name: id === 'auto' ? 'Auto (WorkBuddy 自动调度)' : id,
      supportedEfforts: WORKBUDDY_EFFORTS,
      defaultEffort: 'default',
    }));
}

export interface ParsedWorkBuddyEvent {
  sessionId?: string;
  textDeltas: string[];
  thinkingDeltas: string[];
  toolCalls: ToolCallBlock[];
  resultText?: string;
  isError?: boolean;
  errors?: string[];
}

export function isWorkBuddyStaleSessionError(msg: string): boolean {
  return /No conversation found with session ID|session(?:_id|\s+id)?\s+not\s+found|conversation\s+not\s+found/i.test(
    msg,
  );
}

function extractCliErrorMessage(obj: Record<string, unknown>, fallback: string): string {
  if (typeof obj.error === 'string' && obj.error.trim()) {
    return obj.error.trim();
  }
  if (
    obj.error &&
    typeof obj.error === 'object' &&
    typeof (obj.error as { message?: unknown }).message === 'string' &&
    (obj.error as { message: string }).message.trim()
  ) {
    return (obj.error as { message: string }).message.trim();
  }
  if (typeof obj.message === 'string' && obj.message.trim()) {
    return obj.message.trim();
  }
  return fallback;
}

export function parseWorkBuddyEventLine(line: string): ParsedWorkBuddyEvent | null {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }

  const out: ParsedWorkBuddyEvent = {
    textDeltas: [],
    thinkingDeltas: [],
    toolCalls: [],
  };

  if (typeof obj.session_id === 'string') {
    out.sessionId = obj.session_id;
  }

  const type = String(obj.type || '');
  if (type === 'error') {
    out.isError = true;
    out.errors = [extractCliErrorMessage(obj, 'WorkBuddy CLI error')];
    return out;
  }

  if (type === 'assistant' && obj.message && typeof obj.message === 'object') {
    const message = obj.message as { content?: Array<Record<string, unknown>> };
    for (const block of message.content || []) {
      if (block.type === 'text' && typeof block.text === 'string') {
        out.textDeltas.push(block.text);
      } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        out.thinkingDeltas.push(block.thinking);
      } else if (block.type === 'tool_use') {
        out.toolCalls.push({
          type: 'tool_call',
          toolCallId: String(block.id || `wb_${Date.now()}`),
          title: String(block.name || 'Tool'),
          kind: String(block.name || 'tool'),
          status: 'completed',
          input: block.input,
        });
      }
    }
    return out;
  }

  if (type === 'result') {
    out.isError = Boolean(obj.is_error);
    if (typeof obj.result === 'string') {
      out.resultText = obj.result;
    }
    if (Array.isArray(obj.errors)) {
      out.errors = obj.errors.map((e) => String(e));
    } else if (out.isError && typeof obj.result === 'string' && obj.result.trim()) {
      out.errors = [obj.result.trim()];
    }
    return out;
  }

  return out.sessionId ? out : null;
}

let cachedWbModels: ProviderModelOption[] | null = null;
let cachedWbModelsAt = 0;

export async function listWorkBuddyModels(
  customCliPath?: string,
): Promise<ProviderModelOption[]> {
  if (cachedWbModels && Date.now() - cachedWbModelsAt < 60_000) {
    return cachedWbModels;
  }
  const cliPath = resolveWorkBuddyCliPath(customCliPath);
  try {
    const isJs =
      cliPath.endsWith('.mjs') ||
      cliPath.endsWith('.js') ||
      cliPath.endsWith('.cjs');
    const cmd = isJs ? process.execPath : cliPath;
    const args = isJs ? [cliPath, '--help'] : ['--help'];
    const { stdout } = await execFileAsync(cmd, args, { timeout: 5000 });
    const parsed = parseWorkBuddyHelpModels(stdout);
    if (parsed.length > 0) {
      cachedWbModels = parsed;
      cachedWbModelsAt = Date.now();
      return parsed;
    }
  } catch {
    // fallback
  }
  return DEFAULT_WORKBUDDY_MODELS;
}

function mapTierToWorkBuddyMode(tier: PermissionTier): string {
  switch (tier) {
    case 'read_only':
      return 'plan';
    case 'ask_all_writes':
      return 'default';
    case 'ask_high_risk':
      return 'acceptEdits';
    case 'full_auto':
      return 'bypassPermissions';
  }
}

export function mapTierToWorkBuddyAcpMode(tier: PermissionTier): string {
  switch (tier) {
    case 'read_only':
      return 'plan';
    case 'ask_all_writes':
      return 'default';
    case 'ask_high_risk':
      return 'default';
    case 'full_auto':
      return 'bypassPermissions';
  }
}

export function resolveWorkBuddyCliPath(
  customPath?: string,
  homeDir = os.homedir(),
): string {
  if (customPath?.trim()) return customPath.trim();
  const standaloneCandidates = [
    path.join(homeDir, '.npm-global/bin/codebuddy'),
    path.join(homeDir, '.local/bin/codebuddy'),
    '/opt/homebrew/bin/codebuddy',
    '/usr/local/bin/codebuddy',
  ];
  for (const cand of standaloneCandidates) {
    try {
      fs.accessSync(cand, fs.constants.X_OK);
      return cand;
    } catch {
      continue;
    }
  }
  if (fs.existsSync(DEFAULT_WORKBUDDY_CLI_MJS)) {
    return DEFAULT_WORKBUDDY_CLI_MJS;
  }
  return 'codebuddy';
}

export function buildWorkBuddyEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return { ...baseEnv };
}

export function buildWorkBuddyAllowedTools(
  mcpServers: ResolvedMcpServer[],
): string[] {
  if (mcpServers.length === 0) return [];
  const allowed = new Set<string>(['ToolSearch', 'DeferExecuteTool']);
  for (const s of mcpServers) {
    allowed.add(`mcp__${s.name}`);
    allowed.add(`mcp__${s.name}__*`);
    const normalized = s.name.replace(/[^a-zA-Z0-9_]/g, '_');
    if (normalized !== s.name) {
      allowed.add(`mcp__${normalized}`);
      allowed.add(`mcp__${normalized}__*`);
    }
  }
  return Array.from(allowed);
}

export interface BuildWorkBuddyArgsOptions {
  prefixArgs: string[];
  permMode: string;
  cwd?: string;
  modelId?: string;
  reasoningEffort?: ReasoningEffort | 'default';
  resumeSessionId?: string | null;
  tmpMcpPath?: string | null;
  mcpServers: ResolvedMcpServer[];
  prompt: string;
}

export function buildWorkBuddyArgs(opts: BuildWorkBuddyArgsOptions): string[] {
  const args: string[] = [...opts.prefixArgs, '-p'];

  // Place --add-dir before --output-format so variadic <directories...> is always terminated.
  if (opts.cwd) {
    args.push('--add-dir', opts.cwd);
  }

  args.push(
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-mode',
    opts.permMode,
  );

  if (opts.modelId) {
    args.push('--model', opts.modelId);
  }
  if (opts.reasoningEffort && opts.reasoningEffort !== 'default') {
    args.push('--effort', opts.reasoningEffort);
  }
  if (opts.resumeSessionId) {
    args.push('--resume', opts.resumeSessionId);
  }
  if (opts.tmpMcpPath) {
    const allowedTools = buildWorkBuddyAllowedTools(opts.mcpServers);
    if (allowedTools.length > 0) {
      args.push('--allowedTools', ...allowedTools);
    }
    args.push('--mcp-config', opts.tmpMcpPath, '--strict-mcp-config');
  }

  args.push(opts.prompt);
  return args;
}

export interface WorkBuddyCliAdapterOptions {
  protocol?: 'auto' | 'acp' | 'stream_json';
}

export class WorkBuddyCliAdapter implements AgentAdapter {
  readonly providerType = 'workbuddy' as const;
  readonly isStatefulSession = true;

  private readonly acpPool = new AcpWorkerPool('WorkBuddy');
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly acpSupportCache = new Map<string, boolean>();
  private readonly protocol: 'auto' | 'acp' | 'stream_json';

  constructor(opts: WorkBuddyCliAdapterOptions = {}) {
    this.protocol = opts.protocol ?? 'auto';
  }

  private resolveCli(customPath?: string): { command: string; prefixArgs: string[] } {
    const target = resolveWorkBuddyCliPath(customPath);
    if (target.endsWith('.mjs') || target.endsWith('.js') || target.endsWith('.cjs')) {
      return { command: process.execPath, prefixArgs: [target] };
    }
    return { command: target, prefixArgs: [] };
  }

  private async supportsAcp(
    command: string,
    prefixArgs: string[],
  ): Promise<boolean> {
    if (this.protocol === 'acp') return true;
    if (this.protocol === 'stream_json') return false;

    const cacheKey = JSON.stringify([command, prefixArgs]);
    const cached = this.acpSupportCache.get(cacheKey);
    if (cached !== undefined) return cached;

    try {
      const { stdout } = await execFileAsync(
        command,
        [...prefixArgs, '--help'],
        { timeout: 3000 },
      );
      const supported = /--acp\b/i.test(stdout);
      this.acpSupportCache.set(cacheKey, supported);
      return supported;
    } catch {
      this.acpSupportCache.set(cacheKey, false);
      return false;
    }
  }

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const { command, prefixArgs } = this.resolveCli(ctx.agentProfile.config.cliPath);

    if (await this.supportsAcp(command, prefixArgs)) {
      return this.runTurnAcp(ctx, command, prefixArgs);
    }
    return this.runTurnStreamJson(ctx, command, prefixArgs);
  }

  private async runTurnAcp(
    ctx: AdapterRunContext,
    command: string,
    prefixArgs: string[],
  ): Promise<AdapterTurnResult> {
    const sysAppend = [
      ctx.agentProfile.systemPrompt?.trim(),
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
      ctx.effectiveTier === 'read_only'
        ? '【严格只读约束】当前会话处于只读模式，禁止创建、修改、删除任何文件或执行改变状态的命令。'
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const rawModel = ctx.agentProfile.modelId?.trim();
    const modelId = rawModel && rawModel !== 'auto' ? rawModel : undefined;
    const effort = ctx.agentProfile.config.reasoningEffort;

    const spawnArgs = [
      '--acp',
      '--acp-transport',
      'stdio',
      '--permission-mode',
      mapTierToWorkBuddyAcpMode(ctx.effectiveTier),
      ...(modelId ? ['--model', modelId] : []),
      ...(effort && effort !== 'default' ? ['--effort', effort] : []),
      ...(sysAppend ? ['--append-system-prompt', sysAppend] : []),
    ];

    return this.acpPool.runTurn(ctx, {
      command,
      prefixArgs,
      spawnArgs,
      env: buildWorkBuddyEnv(),
      configSignature: JSON.stringify({
        sysAppend,
        modelId: modelId || '',
        effort: effort || 'default',
        tier: ctx.effectiveTier,
      }),
      mcpServers: ctx.resolvedPlugins.mcpServers,
      modelId,
      modeId: mapTierToWorkBuddyAcpMode(ctx.effectiveTier),
      buildPromptText: () => ctx.prompt,
      mapError: (err) => {
        const msg = err.message;
        if (/Authentication required|login|unauthenticated|unauthorized/i.test(msg)) {
          const authErr = new Error(
            `WorkBuddy CLI 尚未完成登录授权。请在终端运行 "codebuddy" 完成一次浏览器登录后重试。(${msg})`,
          ) as Error & { authRequired?: boolean };
          authErr.authRequired = true;
          return authErr;
        }
        return err;
      },
    });
  }

  private async runTurnStreamJson(
    ctx: AdapterRunContext,
    command: string,
    prefixArgs: string[],
  ): Promise<AdapterTurnResult> {
    const permMode = mapTierToWorkBuddyMode(ctx.effectiveTier);

    const promptParts = [
      ctx.agentProfile.systemPrompt?.trim()
        ? `[系统人设]\n${ctx.agentProfile.systemPrompt.trim()}`
        : '',
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
      ctx.prompt,
    ].filter(Boolean);
    const fullPrompt = promptParts.join('\n\n');

    let tmpMcpPath: string | null = null;
    if (ctx.resolvedPlugins.mcpServers.length > 0) {
      tmpMcpPath = writeTempMcpConfigFile(
        'weagent-wb-mcp-',
        ctx.resolvedPlugins.mcpServers,
      );
    }

    const linkedCtrl = new AbortController();
    const onAbort = () => linkedCtrl.abort();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    this.activeControllers.set(ctx.runId, linkedCtrl);

    const runOnce = async (resumeSessionId: string | null | undefined) => {
      const args = buildWorkBuddyArgs({
        prefixArgs,
        permMode,
        cwd: ctx.cwd,
        modelId: ctx.agentProfile.modelId,
        reasoningEffort: ctx.agentProfile.config.reasoningEffort,
        resumeSessionId,
        tmpMcpPath,
        mcpServers: ctx.resolvedPlugins.mcpServers,
        prompt: fullPrompt,
      });

      let sessionId: string | null = resumeSessionId || null;
      let finalText = '';
      let streamed = false;
      let hadToolCalls = false;
      let wbErrors: string[] = [];

      const res = await runDetachedCliProcess({
        command,
        args,
        cwd: ctx.cwd,
        env: buildWorkBuddyEnv(),
        signal: linkedCtrl.signal,
        onStdoutLine: (line) => {
          const parsed = parseWorkBuddyEventLine(line);
          if (!parsed) return;

          if (parsed.sessionId && parsed.sessionId !== sessionId) {
            sessionId = parsed.sessionId;
            ctx.emit({
              type: 'session_bound',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              externalSessionId: parsed.sessionId,
            });
          }

          for (const th of parsed.thinkingDeltas) {
            ctx.emit({
              type: 'thinking_delta',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              delta: th,
            });
          }

          for (const tc of parsed.toolCalls) {
            hadToolCalls = true;
            ctx.emit({
              type: 'tool_call_start',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              toolCall: tc,
            });
          }

          if (parsed.isError && parsed.errors?.length) {
            wbErrors = [...wbErrors, ...parsed.errors];
            return;
          }

          for (const txt of parsed.textDeltas) {
            if (/Authentication required/i.test(txt)) {
              wbErrors.push(txt);
              continue;
            }
            streamed = true;
            finalText += txt;
            ctx.emit({
              type: 'text_delta',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              delta: txt,
            });
          }

          if (parsed.resultText && !streamed && !parsed.isError) {
            finalText = parsed.resultText;
            ctx.emit({
              type: 'text_delta',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              delta: parsed.resultText,
            });
          }
        },
      });

      return {
        aborted: res.aborted,
        exitCode: res.exitCode,
        stderr: res.stderr,
        sessionId,
        finalText,
        hadToolCalls,
        wbErrors,
      };
    };

    try {
      let attempt = await runOnce(ctx.externalSessionId);

      if (
        !attempt.aborted &&
        ctx.externalSessionId &&
        !attempt.finalText &&
        !attempt.hadToolCalls &&
        (attempt.wbErrors.some(isWorkBuddyStaleSessionError) ||
          isWorkBuddyStaleSessionError(attempt.stderr))
      ) {
        attempt = await runOnce(null);
      }

      if (attempt.aborted) {
        return {
          externalSessionId: attempt.sessionId,
          finalText: attempt.finalText,
          aborted: true,
        };
      }

      if (attempt.wbErrors.length > 0) {
        const joined = attempt.wbErrors.join('; ');
        if (/Authentication required|login/i.test(joined)) {
          const authErr = new Error(
            `WorkBuddy CLI 尚未完成登录授权（WorkBuddy.app 内置的 codebuddy-lite-wb.mjs 为无交互精简版，不支持直接 /login）。请在终端运行 "npm install -g @tencent-ai/codebuddy-code && codebuddy" 完成一次浏览器登录后重试。(${joined})`,
          ) as Error & { authRequired?: boolean };
          authErr.authRequired = true;
          throw authErr;
        }
        throw new Error(`WorkBuddy CLI 执行出错：${joined}`);
      }

      if (attempt.exitCode !== 0 && !attempt.finalText) {
        throw new Error(
          `WorkBuddy CLI 退出码 ${attempt.exitCode}：${attempt.stderr || '请检查 WorkBuddy 登录状态'}`,
        );
      }

      if (!attempt.finalText && !attempt.hadToolCalls && attempt.stderr.trim()) {
        throw new Error(`WorkBuddy CLI 未返回回复：${attempt.stderr.trim()}`);
      }

      return {
        externalSessionId: attempt.sessionId,
        finalText: attempt.finalText,
      };
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      this.activeControllers.delete(ctx.runId);
      cleanupTempFile(tmpMcpPath);
    }
  }

  async abort(runId: string): Promise<void> {
    this.activeControllers.get(runId)?.abort();
    await this.acpPool.abort(runId);
  }

  async disposeSession(chatId: string, agentProfileId: string): Promise<void> {
    await this.acpPool.disposeSession(chatId, agentProfileId);
  }

  async disposeAll(): Promise<void> {
    for (const c of this.activeControllers.values()) c.abort();
    this.activeControllers.clear();
    await this.acpPool.disposeAll();
  }

  async healthCheck(): Promise<AdapterHealth> {
    const cliPath = resolveWorkBuddyCliPath();
    const models = await listWorkBuddyModels(cliPath);
    if (!fs.existsSync(cliPath) && cliPath !== 'codebuddy') {
      return {
        providerType: 'workbuddy',
        available: false,
        cliInstalled: false,
        message: '未检测到 WorkBuddy CLI',
        defaultModels: models,
      };
    }
    try {
      const isJs =
        cliPath.endsWith('.mjs') ||
        cliPath.endsWith('.js') ||
        cliPath.endsWith('.cjs');
      const cmd = isJs ? process.execPath : cliPath;
      const args = isJs ? [cliPath, '--version'] : ['--version'];
      const { stdout } = await execFileAsync(cmd, args, { timeout: 4000 });
      const version = stdout.trim();
      return {
        providerType: 'workbuddy',
        available: true,
        cliInstalled: true,
        version,
        message: `WorkBuddy CLI v${version} 已就绪 (ACP 双向审批)`,
        defaultModels: models,
      };
    } catch {
      return {
        providerType: 'workbuddy',
        available: false,
        cliInstalled: false,
        message: 'WorkBuddy CLI 状态检测失败',
        defaultModels: models,
      };
    }
  }
}
