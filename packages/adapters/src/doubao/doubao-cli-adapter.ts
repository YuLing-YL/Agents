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

export function buildDoubaoExecArgs(ctx: AdapterRunContext): string[] {
  const args: string[] = [];
  if (ctx.cwd && fs.existsSync(ctx.cwd)) {
    args.push('-C', ctx.cwd);
  }
  if (ctx.externalSessionId) {
    args.push('--resume', ctx.externalSessionId);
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
    const id = String(obj.toolCallId || obj.id || '');
    if (id) {
      out.toolEnd = {
        toolCallId: id,
        status: obj.is_error ? 'failed' : 'completed',
        output: obj.output ?? obj.result,
      };
    }
    return out;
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

export class DoubaoCliAdapter implements AgentAdapter {
  readonly providerType = 'doubao_cli' as const;
  readonly isStatefulSession = true;

  private readonly activeControllers = new Map<string, AbortController>();

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const cliPath = resolveDoubaoCliPath(ctx.agentProfile.config.cliPath);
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

    const args = buildDoubaoExecArgs(ctx);

    const linkedCtrl = new AbortController();
    const onAbort = () => linkedCtrl.abort();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    this.activeControllers.set(ctx.runId, linkedCtrl);

    let sessionId = ctx.externalSessionId;
    let finalText = '';
    let streamed = false;
    let errMsg: string | null = null;

    try {
      const res = await runDetachedCliProcess({
        command: cliPath,
        args,
        cwd: ctx.cwd,
        stdinText: fullPrompt,
        signal: linkedCtrl.signal,
        onStdoutLine: (line) => {
          const parsed = parseDoubaoEventLine(line);
          if (!parsed) {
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
            ctx.emit({
              type: 'tool_call_start',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              toolCall: parsed.toolStart,
            });
          }

          if (parsed.toolEnd) {
            ctx.emit({
              type: 'tool_call_end',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              toolCallId: parsed.toolEnd.toolCallId,
              status: parsed.toolEnd.status,
              output: parsed.toolEnd.output,
            });
          }

          if (parsed.errorMessage) {
            errMsg = parsed.errorMessage;
          }

          if (parsed.textDelta) {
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

      if (res.aborted) {
        return { externalSessionId: sessionId, finalText, aborted: true };
      }
      if (errMsg) {
        throw new Error(`Doubao CLI 执行失败：${errMsg}`);
      }
      if (res.exitCode !== 0 && !finalText) {
        const stderr = res.stderr || '';
        if (/auth_unavailable|doubao login|未登录/i.test(stderr)) {
          const authErr = new Error(
            `Doubao CLI 登录态不可用或网络认证失败：请在终端执行 "doubao login" 后重试。（${stderr.slice(0, 200)}）`,
          ) as Error & { authRequired?: boolean };
          authErr.authRequired = true;
          throw authErr;
        }
        throw new Error(
          `Doubao CLI 执行失败（exit=${res.exitCode}）：${stderr || '请确认已完成 doubao login'}`,
        );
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
  }

  async disposeAll(): Promise<void> {
    for (const c of this.activeControllers.values()) c.abort();
    this.activeControllers.clear();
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
