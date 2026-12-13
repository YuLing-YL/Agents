import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  AdapterHealth,
  ProviderModelOption,
  ToolCallBlock,
} from '@weagent/shared';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';
import { runDetachedCliProcess } from '../cli-process.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_DOUBAO_CLI_MODELS: ProviderModelOption[] = [
  { id: 'doubao-seed-code', name: 'Doubao Seed Code (编程旗舰)' },
  { id: 'doubao-1.5-pro-32k', name: 'Doubao 1.5 Pro' },
  { id: 'doubao-1.5-thinking-pro', name: 'Doubao 1.5 Thinking Pro' },
];

export interface ParsedDoubaoEvent {
  sessionId?: string;
  textDelta?: string;
  thinkingDelta?: string;
  toolStart?: ToolCallBlock;
  toolEnd?: { toolCallId: string; status: 'completed' | 'failed'; output?: unknown };
  resultText?: string;
  errorMessage?: string;
}

export function parseDoubaoEventLine(line: string): ParsedDoubaoEvent | null {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }

  const out: ParsedDoubaoEvent = {};
  if (typeof obj.session_id === 'string') out.sessionId = obj.session_id;
  else if (typeof obj.sessionId === 'string') out.sessionId = obj.sessionId;

  const type = String(obj.type || '');
  if (type === 'error') {
    out.errorMessage = String(obj.message || obj.error || 'Doubao CLI 错误');
    return out;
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
        : typeof obj.text === 'string'
          ? obj.text
          : '';
    if (delta) out.thinkingDelta = delta;
    return out;
  }

  if (type === 'assistant' && obj.message && typeof obj.message === 'object') {
    const msg = obj.message as { content?: Array<{ type?: string; text?: string }> };
    const texts = (msg.content || [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text!);
    if (texts.length > 0) out.textDelta = texts.join('');
    return out;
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

  if (type === 'result' && typeof obj.result === 'string') {
    out.resultText = obj.result;
    return out;
  }

  return out.sessionId ? out : null;
}

export class DoubaoCliAdapter implements AgentAdapter {
  readonly providerType = 'doubao_cli' as const;
  readonly isStatefulSession = true;

  private readonly activeControllers = new Map<string, AbortController>();

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const cliPath = ctx.agentProfile.config.cliPath?.trim() || 'doubao';
    const promptParts = [
      ctx.agentProfile.systemPrompt?.trim()
        ? `[系统人设]\n${ctx.agentProfile.systemPrompt.trim()}`
        : '',
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
      ctx.prompt,
    ].filter(Boolean);
    const fullPrompt = promptParts.join('\n\n');

    const args: string[] = ['-p', fullPrompt, '--output-format', 'stream-json'];
    if (ctx.agentProfile.modelId) {
      args.push('--model', ctx.agentProfile.modelId);
    }
    if (ctx.externalSessionId) {
      args.push('--resume', ctx.externalSessionId);
    }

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
        signal: linkedCtrl.signal,
        onStdoutLine: (line) => {
          const parsed = parseDoubaoEventLine(line);
          if (!parsed) {
            // Plain text fallback if doubao outputs non-JSON lines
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
          } else if (parsed.resultText && !streamed) {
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
        throw new Error(
          `Doubao CLI 执行失败（exit=${res.exitCode}）：${res.stderr || '请确认已完成 doubao login'}`,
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
    try {
      const { stdout } = await execFileAsync('doubao', ['--version'], {
        timeout: 3000,
      });
      return {
        providerType: 'doubao_cli',
        available: true,
        cliInstalled: true,
        version: stdout.trim(),
        message: `豆包官方 CLI ${stdout.trim()} 已就绪`,
        defaultModels: DEFAULT_DOUBAO_CLI_MODELS,
      };
    } catch {
      return {
        providerType: 'doubao_cli',
        available: false,
        cliInstalled: false,
        message:
          '未安装 doubao CLI（npm install -g @bytedance/doubao-cli --foreground-scripts && doubao login）',
        defaultModels: DEFAULT_DOUBAO_CLI_MODELS,
      };
    }
  }
}
