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
  ToolCallBlock,
} from '@weagent/shared';
import { AcpWorkerPool } from '../acp-client.js';
import { restartDoubaoBackgroundService } from '../auth-status.js';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';
import { runDetachedCliProcess } from '../cli-process.js';

const execFileAsync = promisify(execFile);

const KNOWN_EFFORTS = new Set<ReasoningEffort>([
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

export const DEFAULT_DOUBAO_CLI_MODELS: ProviderModelOption[] = [
  {
    id: 'seed-lite-7b',
    name: '豆包 2.1 Lite',
    supportedEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
  {
    id: '9',
    name: 'Auto',
    supportedEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
  {
    id: '4',
    name: 'Doubao 2.1 Turbo',
    supportedEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
  },
  {
    id: 'person-deepseek-v4-1-flash-261017',
    name: 'DeepSeek V4.1 Flash',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
  },
  {
    id: 'person-deepseek-v4-pro-ga-260813',
    name: 'DeepSeek V4 Pro',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
  },
  {
    id: 'person-glm-5-4',
    name: 'GLM 5.4',
    supportedEfforts: ['low', 'high', 'max'],
    defaultEffort: 'high',
  },
  {
    id: 'person-qwen4-max',
    name: 'Qwen 4 Max',
    supportedEfforts: ['low', 'high', 'xhigh'],
    defaultEffort: 'high',
  },
  {
    id: 'person-kimi-k3-1-pro-261111',
    name: 'Kimi K3.1 Pro',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
  },
];

let cachedDoubaoModels: ProviderModelOption[] | null = null;
let cachedDoubaoModelsAt = 0;

export function resolveDoubaoCliPath(
  customPath?: string,
  homeDir = os.homedir(),
): string {
  if (customPath?.trim()) return customPath.trim();
  const candidates = [
    path.join(homeDir, '.npm-global', 'bin', 'doubao'),
    path.join(homeDir, '.local', 'bin', 'doubao'),
    '/opt/homebrew/bin/doubao',
    '/usr/local/bin/doubao',
  ];
  for (const cand of candidates) {
    try {
      fs.accessSync(cand, fs.constants.X_OK);
      return cand;
    } catch {
      continue;
    }
  }
  return 'doubao';
}

export function parseDoubaoModelListOutput(raw: string): ProviderModelOption[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line) as {
        result?: {
          type?: string;
          models?: Array<{
            id?: string;
            name?: string;
            is_default?: boolean;
            efforts?: string[];
            default_effort?: string;
          }>;
        };
      };
      const rawModels = parsed?.result?.models;
      if (!Array.isArray(rawModels) || rawModels.length === 0) continue;

      const sorted = [...rawModels].sort(
        (a, b) => Number(Boolean(b.is_default)) - Number(Boolean(a.is_default)),
      );
      const out: ProviderModelOption[] = [];
      for (const m of sorted) {
        if (!m.id) continue;
        const supportedEfforts = Array.isArray(m.efforts)
          ? m.efforts.filter((e): e is ReasoningEffort =>
              KNOWN_EFFORTS.has(e as ReasoningEffort),
            )
          : undefined;
        const defaultEffort =
          m.default_effort && KNOWN_EFFORTS.has(m.default_effort as ReasoningEffort)
            ? (m.default_effort as ReasoningEffort)
            : undefined;
        out.push({
          id: m.id,
          name: m.name || m.id,
          ...(supportedEfforts && supportedEfforts.length > 0
            ? { supportedEfforts }
            : {}),
          ...(defaultEffort ? { defaultEffort } : {}),
        });
      }
      if (out.length > 0) return out;
    } catch {
      continue;
    }
  }
  return [];
}

export async function listDoubaoCliModels(
  customPath?: string,
): Promise<ProviderModelOption[]> {
  if (
    cachedDoubaoModels &&
    Date.now() - cachedDoubaoModelsAt < 5 * 60_000
  ) {
    return cachedDoubaoModels;
  }
  const cliPath = resolveDoubaoCliPath(customPath);
  try {
    const { stdout } = await execFileAsync(cliPath, ['model', 'list', '--json'], {
      timeout: 8000,
    });
    const parsed = parseDoubaoModelListOutput(stdout);
    if (parsed.length > 0) {
      cachedDoubaoModels = parsed;
      cachedDoubaoModelsAt = Date.now();
      return parsed;
    }
  } catch {
    // fallback to defaults
  }
  return DEFAULT_DOUBAO_CLI_MODELS;
}

export function mapTierToDoubaoPermissionMode(tier: PermissionTier): string {
  switch (tier) {
    case 'read_only':
    case 'ask_all_writes':
      return 'ask_always';
    case 'ask_high_risk':
      return 'ask_risky';
    case 'full_auto':
      return 'always_allow';
  }
}

export function mapTierToDoubaoAcpMode(tier: PermissionTier): string {
  switch (tier) {
    case 'read_only':
      return 'plan';
    case 'ask_all_writes':
      return 'default';
    case 'ask_high_risk':
      return 'default';
    case 'full_auto':
      return 'bypass_permissions';
  }
}

export const DEFAULT_DOUBAO_FIRST_EVENT_TIMEOUT_MS = 90_000;

export function isDoubaoStaleSessionError(msg: string): boolean {
  return /No conversation found|session(?:_id|\s+id)?\s+not\s+found|conversation\s+not\s+found|会话不存在|会话无效|invalid session/i.test(
    msg,
  );
}

export function buildDoubaoExecArgs(
  ctx: AdapterRunContext,
  resumeSessionIdOverride?: string | null,
): string[] {
  const args: string[] = [];
  if (ctx.cwd && fs.existsSync(ctx.cwd)) {
    args.push('-C', ctx.cwd);
  }
  const resumeId =
    resumeSessionIdOverride === undefined
      ? ctx.externalSessionId
      : resumeSessionIdOverride;
  if (resumeId) {
    args.push('--resume', resumeId);
  }
  args.push('-p', '-', '--output-format', 'stream-json');

  if (ctx.agentProfile.modelId) {
    args.push('--model', ctx.agentProfile.modelId);
  }
  const effort = ctx.agentProfile.config.reasoningEffort;
  if (effort && effort !== 'default') {
    args.push('--effort', effort);
  }
  args.push('--permission-mode', mapTierToDoubaoPermissionMode(ctx.effectiveTier));
  return args;
}

export interface ParsedDoubaoEvent {
  ignore?: boolean;
  sessionId?: string;
  textDelta?: string;
  assistantText?: string;
  thinkingDelta?: string;
  toolStart?: ToolCallBlock;
  toolEnd?: { toolCallId: string; status: 'completed' | 'failed'; output?: unknown };
  toolEnds?: Array<{ toolCallId: string; status: 'completed' | 'failed'; output?: unknown }>;
  resultText?: string;
  errorMessage?: string;
}

export function parseDoubaoEventLine(line: string): ParsedDoubaoEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return { ignore: true };
  if (trimmed.startsWith('[cli-chat]')) {
    return { ignore: true };
  }

  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }

  const out: ParsedDoubaoEvent = {};
  if (typeof obj.session_id === 'string') out.sessionId = obj.session_id;
  else if (typeof obj.sessionId === 'string') out.sessionId = obj.sessionId;

  const type = String(obj.type || '');
  if (type === 'system') {
    return out.sessionId ? out : { ignore: true };
  }

  if (type === 'error') {
    out.errorMessage = String(obj.message || obj.error || 'Doubao CLI 错误');
    return out;
  }

  if (type === 'stream_event' && obj.event && typeof obj.event === 'object') {
    const ev = obj.event as Record<string, unknown>;
    const evType = String(ev.type || '');
    if (evType === 'content_block_delta' && ev.delta && typeof ev.delta === 'object') {
      const deltaObj = ev.delta as Record<string, unknown>;
      const deltaType = String(deltaObj.type || '');
      if (deltaType === 'text_delta' && typeof deltaObj.text === 'string') {
        out.textDelta = deltaObj.text;
        return out;
      }
      if (deltaType === 'thinking_delta') {
        const thinking =
          typeof deltaObj.thinking === 'string'
            ? deltaObj.thinking
            : typeof deltaObj.text === 'string'
              ? deltaObj.text
              : '';
        if (thinking) {
          out.thinkingDelta = thinking;
          return out;
        }
      }
    }
    if (
      evType === 'content_block_start' &&
      ev.content_block &&
      typeof ev.content_block === 'object'
    ) {
      const block = ev.content_block as Record<string, unknown>;
      if (block.type === 'tool_use') {
        out.toolStart = {
          type: 'tool_call',
          toolCallId: String(block.id || `db_${Date.now()}`),
          title: String(block.name || '工具调用'),
          kind: String(block.name || 'tool'),
          status: 'running',
          input: block.input,
        };
        return out;
      }
    }
    return out.sessionId ? out : { ignore: true };
  }

  if (type === 'text' || type === 'delta' || type === 'text_delta' || type === 'message') {
    const delta =
      typeof obj.delta === 'string'
        ? obj.delta
        : typeof obj.text === 'string'
          ? obj.text
          : typeof obj.content === 'string'
            ? obj.content
            : '';
    if (delta) out.textDelta = delta;
    return out;
  }

  if (type === 'thinking' || type === 'thinking_delta') {
    const delta =
      typeof obj.delta === 'string'
        ? obj.delta
        : typeof obj.thinking === 'string'
          ? obj.thinking
          : typeof obj.text === 'string'
            ? obj.text
            : '';
    if (delta) out.thinkingDelta = delta;
    return out;
  }

  if (type === 'assistant' && obj.message && typeof obj.message === 'object') {
    const msg = obj.message as {
      content?: Array<{
        type?: string;
        text?: string;
        id?: string;
        name?: string;
        input?: unknown;
      }>;
    };
    const texts = (msg.content || [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text!);
    if (texts.length > 0) out.assistantText = texts.join('');
    const toolUse = (msg.content || []).find((c) => c.type === 'tool_use');
    if (toolUse) {
      out.toolStart = {
        type: 'tool_call',
        toolCallId: String(toolUse.id || `db_${Date.now()}`),
        title: String(toolUse.name || '工具调用'),
        kind: String(toolUse.name || 'tool'),
        status: 'running',
        input: toolUse.input,
      };
    }
    return out.assistantText || out.toolStart || out.sessionId ? out : { ignore: true };
  }

  if (type === 'tool_use' || type === 'tool_call') {
    out.toolStart = {
      type: 'tool_call',
      toolCallId: String(obj.toolCallId || obj.id || `db_${Date.now()}`),
      title: String(obj.title || obj.name || '工具调用'),
      kind: String(obj.kind || obj.name || 'tool'),
      status: 'running',
      input: obj.input,
    };
    return out;
  }

  if (type === 'tool_result') {
    const id = String(obj.toolCallId || obj.tool_use_id || obj.id || '');
    if (id) {
      const end = {
        toolCallId: id,
        status: obj.is_error ? ('failed' as const) : ('completed' as const),
        output: obj.output ?? obj.result ?? obj.content,
      };
      out.toolEnd = end;
      out.toolEnds = [end];
    }
    return out;
  }

  if (type === 'user') {
    if (obj.message && typeof obj.message === 'object') {
      const msg = obj.message as { content?: unknown };
      if (Array.isArray(msg.content)) {
        const toolEnds: NonNullable<ParsedDoubaoEvent['toolEnds']> = [];
        for (const item of msg.content) {
          if (!item || typeof item !== 'object') continue;
          const c = item as Record<string, unknown>;
          if (c.type === 'tool_result') {
            const id = String(c.tool_use_id || c.toolCallId || c.id || '');
            if (id) {
              toolEnds.push({
                toolCallId: id,
                status: c.is_error ? 'failed' : 'completed',
                output: c.output ?? c.result ?? c.content,
              });
            }
          }
        }
        if (toolEnds.length > 0) {
          out.toolEnds = toolEnds;
          out.toolEnd = toolEnds[0];
          return out;
        }
      }
    }
    return out.sessionId ? out : { ignore: true };
  }

  if (type === 'result') {
    if (obj.is_error) {
      out.errorMessage = String(obj.error || obj.message || 'Doubao CLI 执行失败');
      return out;
    }
    if (typeof obj.result === 'string') {
      out.resultText = obj.result;
      return out;
    }
    if (obj.result && typeof obj.result === 'object') {
      const r = obj.result as { content?: unknown; text?: unknown };
      if (typeof r.content === 'string') {
        out.resultText = r.content;
        return out;
      }
      if (typeof r.text === 'string') {
        out.resultText = r.text;
        return out;
      }
    }
    return out.sessionId ? out : { ignore: true };
  }

  return out.sessionId ? out : null;
}

export function classifyDoubaoFailure(
  stderr: string,
): 'network_auth_timeout' | 'not_logged_in' | 'other' {
  if (/auth_unavailable|无法连接身份验证服务|net_error=-7|ETIMEDOUT/i.test(stderr)) {
    return 'network_auth_timeout';
  }
  if (/未登录|not_logged_in|not logged in|请先登录|doubao login/i.test(stderr)) {
    return 'not_logged_in';
  }
  return 'other';
}

export interface DoubaoCliAdapterOptions {
  protocol?: 'auto' | 'acp' | 'stream_json';
  firstEventTimeoutMs?: number;
  restartService?: (
    cliPath: string,
  ) => Promise<{ running: boolean; restarted: boolean; message: string }>;
}

export class DoubaoCliAdapter implements AgentAdapter {
  readonly providerType = 'doubao_cli' as const;
  readonly isStatefulSession = true;

  private readonly acpPool = new AcpWorkerPool('Doubao');
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly acpSupportCache = new Map<string, boolean>();
  private readonly protocol: 'auto' | 'acp' | 'stream_json';
  private readonly firstEventTimeoutMs: number;
  private readonly restartService: (
    cliPath: string,
  ) => Promise<{ running: boolean; restarted: boolean; message: string }>;

  constructor(opts: DoubaoCliAdapterOptions = {}) {
    this.protocol = opts.protocol ?? 'auto';
    this.firstEventTimeoutMs =
      opts.firstEventTimeoutMs ?? DEFAULT_DOUBAO_FIRST_EVENT_TIMEOUT_MS;
    this.restartService =
      opts.restartService ?? ((p) => restartDoubaoBackgroundService(p, 10_000));
  }

  private async supportsAcp(cliPath: string): Promise<boolean> {
    if (this.protocol === 'acp') return true;
    if (this.protocol === 'stream_json') return false;

    const cached = this.acpSupportCache.get(cliPath);
    if (cached !== undefined) return cached;

    try {
      const { stdout } = await execFileAsync(cliPath, ['acp', '--help'], {
        timeout: 2500,
      });
      const supported = /acp serve|ACP v1/i.test(stdout);
      this.acpSupportCache.set(cliPath, supported);
      return supported;
    } catch {
      this.acpSupportCache.set(cliPath, false);
      return false;
    }
  }

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const cliPath = resolveDoubaoCliPath(ctx.agentProfile.config.cliPath);
    if (await this.supportsAcp(cliPath)) {
      return this.runTurnAcp(ctx, cliPath);
    }
    return this.runTurnStreamJson(ctx, cliPath);
  }

  private async runTurnAcp(
    ctx: AdapterRunContext,
    cliPath: string,
  ): Promise<AdapterTurnResult> {
    const effort = ctx.agentProfile.config.reasoningEffort;
    const modeId = mapTierToDoubaoAcpMode(ctx.effectiveTier);
    const spawnArgs: string[] = ['acp', 'serve'];
    if (ctx.cwd && fs.existsSync(ctx.cwd)) {
      spawnArgs.push('-C', ctx.cwd);
    }
    spawnArgs.push('--permission-mode', modeId);
    if (ctx.agentProfile.modelId) {
      spawnArgs.push('--model', ctx.agentProfile.modelId);
    }
    if (effort && effort !== 'default') {
      spawnArgs.push('--effort', effort);
    }

    const prefixParts = [
      ctx.agentProfile.systemPrompt?.trim()
        ? `[系统人设]\n${ctx.agentProfile.systemPrompt.trim()}`
        : '',
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
      ctx.effectiveTier === 'read_only'
        ? '【严格只读约束】当前会话处于只读模式，禁止创建、修改、删除任何文件或执行改变状态的命令。'
        : '',
    ].filter(Boolean);

    return this.acpPool.runTurn(ctx, {
      command: cliPath,
      spawnArgs,
      configSignature: JSON.stringify({
        modelId: ctx.agentProfile.modelId || '',
        effort: effort || 'default',
        modeId,
      }),
      mcpServers: [],
      modeId,
      firstEventTimeoutMs: this.firstEventTimeoutMs,
      onTimeoutBeforeRetry: async () => {
        await this.restartService(cliPath);
      },
      buildPromptText: (isNewSession) => {
        if (isNewSession && prefixParts.length > 0) {
          return [...prefixParts, ctx.prompt].join('\n\n');
        }
        return ctx.prompt;
      },
      mapError: (err) => {
        const msg = err.message;
        const kind = classifyDoubaoFailure(msg);
        if (kind === 'not_logged_in') {
          const authErr = new Error(
            `Doubao CLI 尚未登录或会话已失效：请在终端执行 "doubao login" 后重试。（${msg.slice(0, 200)}）`,
          ) as Error & { authRequired?: boolean };
          authErr.authRequired = true;
          return authErr;
        }
        if (/ENOENT/.test(msg)) {
          return new Error(
            `未找到 doubao CLI（路径：${cliPath}）。请运行 "npm install -g @bytedance/doubao-cli --foreground-scripts && doubao login"，或改用「Doubao.app 桌面桥接 / 火山方舟 API」。`,
          );
        }
        return err;
      },
    });
  }

  private async runTurnStreamJson(
    ctx: AdapterRunContext,
    cliPath: string,
  ): Promise<AdapterTurnResult> {
    const promptParts = [
      ctx.agentProfile.systemPrompt?.trim()
        ? `[系统人设]\n${ctx.agentProfile.systemPrompt.trim()}`
        : '',
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
      ctx.effectiveTier === 'read_only'
        ? '【严格只读约束】当前会话处于只读模式，禁止创建、修改、删除任何文件或执行改变状态的命令。'
        : '',
      ctx.prompt,
    ].filter(Boolean);
    const fullPrompt = promptParts.join('\n\n');

    const linkedCtrl = new AbortController();
    const onAbort = () => linkedCtrl.abort();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    this.activeControllers.set(ctx.runId, linkedCtrl);

    let activeResumeSessionId: string | null | undefined = ctx.externalSessionId;
    let sessionId = ctx.externalSessionId;
    let finalText = '';
    let streamed = false;

    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const args = buildDoubaoExecArgs(ctx, activeResumeSessionId);
        let errMsg: string | null = null;
        let receivedMeaningfulOutput = false;
        let timedOutWaitingForFirstEvent = false;

        const attemptCtrl = new AbortController();
        const bridgeAbort = () => attemptCtrl.abort();
        if (linkedCtrl.signal.aborted) {
          attemptCtrl.abort();
        } else {
          linkedCtrl.signal.addEventListener('abort', bridgeAbort, { once: true });
        }

        let firstEventTimer: ReturnType<typeof setTimeout> | null = null;
        const clearWatchdog = () => {
          if (firstEventTimer !== null) {
            clearTimeout(firstEventTimer);
            firstEventTimer = null;
          }
        };
        const markProgress = () => {
          if (!receivedMeaningfulOutput) {
            receivedMeaningfulOutput = true;
            clearWatchdog();
          }
        };

        if (this.firstEventTimeoutMs > 0) {
          firstEventTimer = setTimeout(() => {
            if (!receivedMeaningfulOutput && !linkedCtrl.signal.aborted) {
              timedOutWaitingForFirstEvent = true;
              attemptCtrl.abort();
            }
          }, this.firstEventTimeoutMs);
          firstEventTimer.unref?.();
        }

        let res: { exitCode: number | null; stderr: string; aborted: boolean };
        try {
          res = await runDetachedCliProcess({
            command: cliPath,
            args,
            cwd: ctx.cwd,
            stdinText: fullPrompt,
            signal: attemptCtrl.signal,
            onStdoutLine: (line) => {
              const parsed = parseDoubaoEventLine(line);
              if (!parsed) {
                markProgress();
                streamed = true;
                finalText += (finalText ? '\n' : '') + line;
                ctx.emit({
                  type: 'text_delta',
                  runId: ctx.runId,
                  chatId: ctx.chatId,
                  agentProfileId: ctx.agentProfile.id,
                  messageId: ctx.messageId,
                  delta: line + '\n',
                });
                return;
              }
              if (parsed.ignore) return;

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

              if (parsed.thinkingDelta) {
                markProgress();
                ctx.emit({
                  type: 'thinking_delta',
                  runId: ctx.runId,
                  chatId: ctx.chatId,
                  agentProfileId: ctx.agentProfile.id,
                  messageId: ctx.messageId,
                  delta: parsed.thinkingDelta,
                });
              }

              if (parsed.toolStart) {
                markProgress();
                ctx.emit({
                  type: 'tool_call_start',
                  runId: ctx.runId,
                  chatId: ctx.chatId,
                  agentProfileId: ctx.agentProfile.id,
                  messageId: ctx.messageId,
                  toolCall: parsed.toolStart,
                });
              }

              const toolEnds =
                parsed.toolEnds ?? (parsed.toolEnd ? [parsed.toolEnd] : []);
              for (const te of toolEnds) {
                markProgress();
                ctx.emit({
                  type: 'tool_call_end',
                  runId: ctx.runId,
                  chatId: ctx.chatId,
                  agentProfileId: ctx.agentProfile.id,
                  messageId: ctx.messageId,
                  toolCallId: te.toolCallId,
                  status: te.status,
                  output: te.output,
                });
              }

              if (parsed.errorMessage) {
                markProgress();
                errMsg = parsed.errorMessage;
              }

              if (parsed.textDelta) {
                markProgress();
                streamed = true;
                finalText += parsed.textDelta;
                ctx.emit({
                  type: 'text_delta',
                  runId: ctx.runId,
                  chatId: ctx.chatId,
                  agentProfileId: ctx.agentProfile.id,
                  messageId: ctx.messageId,
                  delta: parsed.textDelta,
                });
              } else if (parsed.assistantText && !streamed) {
                markProgress();
                streamed = true;
                finalText = parsed.assistantText;
                ctx.emit({
                  type: 'text_delta',
                  runId: ctx.runId,
                  chatId: ctx.chatId,
                  agentProfileId: ctx.agentProfile.id,
                  messageId: ctx.messageId,
                  delta: parsed.assistantText,
                });
              } else if (parsed.resultText && !streamed) {
                markProgress();
                streamed = true;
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
        } finally {
          clearWatchdog();
          linkedCtrl.signal.removeEventListener('abort', bridgeAbort);
        }

        if (linkedCtrl.signal.aborted) {
          return { externalSessionId: sessionId, finalText, aborted: true };
        }

        if (timedOutWaitingForFirstEvent) {
          if (attempt === 0) {
            await this.restartService(cliPath);
            activeResumeSessionId = null;
            sessionId = null;
            continue;
          }
          throw new Error(
            'Doubao CLI 长时间无响应（已自动重启后台服务重试仍超时）。请检查网络/代理连接，或点击顶部「清空上下文」/在终端执行 "doubao --service-stop && doubao --service-start" 后重试。',
          );
        }

        const failureText = errMsg || res.stderr || '';
        if (
          attempt === 0 &&
          activeResumeSessionId &&
          !receivedMeaningfulOutput &&
          (errMsg || (res.exitCode !== 0 && !finalText)) &&
          isDoubaoStaleSessionError(failureText)
        ) {
          activeResumeSessionId = null;
          sessionId = null;
          continue;
        }

        if (errMsg) {
          throw new Error(`Doubao CLI 执行失败：${errMsg}`);
        }

        if (res.exitCode !== 0 && !finalText) {
          const stderr = res.stderr || '';
          const kind = classifyDoubaoFailure(stderr);
          if (
            attempt === 0 &&
            kind === 'network_auth_timeout' &&
            !linkedCtrl.signal.aborted
          ) {
            await this.restartService(cliPath);
            continue;
          }
          if (kind === 'network_auth_timeout') {
            throw new Error(
              `连接豆包身份验证服务超时（本机登录态仍已保存，无需重复扫码）。请检查网络或将 *.doubao.com 加入代理直连后重试。（${stderr.slice(0, 200)}）`,
            );
          }
          if (kind === 'not_logged_in') {
            const authErr = new Error(
              `Doubao CLI 尚未登录或会话已失效：请在终端执行 "doubao login" 后重试。（${stderr.slice(0, 200)}）`,
            ) as Error & { authRequired?: boolean };
            authErr.authRequired = true;
            throw authErr;
          }
          throw new Error(
            `Doubao CLI 执行失败（exit=${res.exitCode}）：${stderr || '请确认已完成 doubao login'}`,
          );
        }
        return { externalSessionId: sessionId, finalText };
      }
      return { externalSessionId: sessionId, finalText };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/ENOENT/.test(msg)) {
        throw new Error(
          `未找到 doubao CLI（路径：${cliPath}）。请运行 "npm install -g @bytedance/doubao-cli --foreground-scripts && doubao login"，或改用「Doubao.app 桌面桥接 / 火山方舟 API」。`,
        );
      }
      throw err;
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      this.activeControllers.delete(ctx.runId);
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
    const cliPath = resolveDoubaoCliPath();
    const models = cachedDoubaoModels || DEFAULT_DOUBAO_CLI_MODELS;
    try {
      const { stdout } = await execFileAsync(cliPath, ['--version'], {
        timeout: 4000,
      });
      return {
        providerType: 'doubao_cli',
        available: true,
        cliInstalled: true,
        version: stdout.trim(),
        message: `豆包官方 CLI (${stdout.trim()}) 已就绪，支持 ${models.length} 个模型`,
        defaultModels: models,
      };
    } catch {
      return {
        providerType: 'doubao_cli',
        available: false,
        cliInstalled: false,
        message:
          '未安装 doubao CLI（npm install -g @bytedance/doubao-cli --foreground-scripts && doubao login）',
        defaultModels: models,
      };
    }
  }
}
