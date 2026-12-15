import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  AdapterHealth,
  PermissionTier,
  ReasoningEffort,
  ResolvedMcpServer,
  ToolCallBlock,
} from '@weagent/shared';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';
import { runDetachedCliProcess } from '../cli-process.js';
import { cleanupTempFile, writeTempMcpConfigFile } from '../mcp-config.js';

const execFileAsync = promisify(execFile);

export interface ParsedClaudeEvent {
  sessionId?: string;
  textDeltas: string[];
  thinkingDeltas: string[];
  toolCalls: ToolCallBlock[];
  resultText?: string;
  isError?: boolean;
  errors?: string[];
}

function isStaleSessionError(msg: string): boolean {
  return /No conversation found with session ID|session(?:_id|\s+id)?\s+not\s+found|conversation\s+not\s+found/i.test(
    msg,
  );
}

function extractClaudeErrorMessage(obj: Record<string, unknown>, fallback: string): string {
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

export function parseClaudeEventLine(line: string): ParsedClaudeEvent | null {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }

  const out: ParsedClaudeEvent = {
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
    out.errors = [extractClaudeErrorMessage(obj, 'Claude Code CLI error')];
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
          toolCallId: String(block.id || `cc_${Date.now()}`),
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

function mapTierToClaudeMode(tier: PermissionTier): string {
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

export function buildClaudeAllowedTools(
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

export interface BuildClaudeArgsOptions {
  permMode: string;
  prompt: string;
  resumeSessionId?: string | null;
  modelId?: string;
  reasoningEffort?: ReasoningEffort | 'default';
  sysAppend?: string;
  tmpMcpPath?: string | null;
  mcpServers: ResolvedMcpServer[];
}

export function buildClaudeArgs(opts: BuildClaudeArgsOptions): string[] {
  const args: string[] = [
    '-p',
    opts.prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-mode',
    opts.permMode,
  ];

  if (opts.resumeSessionId) {
    args.push('--resume', opts.resumeSessionId);
  }
  if (opts.modelId) {
    args.push('--model', opts.modelId);
  }
  if (opts.reasoningEffort && opts.reasoningEffort !== 'default') {
    const mapped =
      opts.reasoningEffort === 'minimal'
        ? 'low'
        : opts.reasoningEffort === 'xhigh'
          ? 'high'
          : opts.reasoningEffort;
    args.push('--effort', mapped);
  }
  if (opts.sysAppend) {
    args.push('--append-system-prompt', opts.sysAppend);
  }
  if (opts.tmpMcpPath) {
    const allowedTools = buildClaudeAllowedTools(opts.mcpServers);
    if (allowedTools.length > 0) {
      args.push('--allowedTools', ...allowedTools);
    }
    args.push('--mcp-config', opts.tmpMcpPath, '--strict-mcp-config');
  }
  return args;
}

export class ClaudeCliAdapter implements AgentAdapter {
  readonly providerType = 'claude' as const;
  readonly isStatefulSession = true;

  private readonly activeControllers = new Map<string, AbortController>();

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const cliPath = ctx.agentProfile.config.cliPath?.trim() || 'claude';
    const permMode = mapTierToClaudeMode(ctx.effectiveTier);

    const sysAppend = [
      ctx.agentProfile.systemPrompt?.trim(),
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
    ]
      .filter(Boolean)
      .join('\n\n');

    let tmpMcpPath: string | null = null;
    if (ctx.resolvedPlugins.mcpServers.length > 0) {
      tmpMcpPath = writeTempMcpConfigFile(
        'weagent-claude-mcp-',
        ctx.resolvedPlugins.mcpServers,
      );
    }

    const linkedCtrl = new AbortController();
    const onAbort = () => linkedCtrl.abort();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    this.activeControllers.set(ctx.runId, linkedCtrl);

    const runOnce = async (resumeSessionId: string | null | undefined) => {
      const args = buildClaudeArgs({
        permMode,
        prompt: ctx.prompt,
        resumeSessionId,
        modelId: ctx.agentProfile.modelId,
        reasoningEffort: ctx.agentProfile.config.reasoningEffort,
        sysAppend,
        tmpMcpPath,
        mcpServers: ctx.resolvedPlugins.mcpServers,
      });

      let sessionId: string | null = resumeSessionId || null;
      let finalText = '';
      let streamed = false;
      let hadToolCalls = false;
      let claudeErrors: string[] = [];

      const res = await runDetachedCliProcess({
        command: cliPath,
        args,
        cwd: ctx.cwd,
        signal: linkedCtrl.signal,
        onStdoutLine: (line) => {
          const parsed = parseClaudeEventLine(line);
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
            claudeErrors = [...claudeErrors, ...parsed.errors];
            return;
          }

          for (const txt of parsed.textDeltas) {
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
        claudeErrors,
      };
    };

    try {
      let attempt = await runOnce(ctx.externalSessionId);

      if (
        !attempt.aborted &&
        ctx.externalSessionId &&
        !attempt.finalText &&
        !attempt.hadToolCalls &&
        (attempt.claudeErrors.some(isStaleSessionError) ||
          isStaleSessionError(attempt.stderr))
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

      if (attempt.claudeErrors.length > 0) {
        throw new Error(
          `Claude Code CLI 执行出错：${attempt.claudeErrors.join('; ')}`,
        );
      }

      if (attempt.exitCode !== 0 && !attempt.finalText) {
        throw new Error(
          `Claude Code CLI 执行失败（exit=${attempt.exitCode}）：${attempt.stderr || '请确认已安装 claude 并完成登录'}`,
        );
      }

      return {
        externalSessionId: attempt.sessionId,
        finalText: attempt.finalText,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/ENOENT/.test(msg)) {
        throw new Error(
          `未找到 claude 可执行文件（当前路径：${cliPath}）。请运行 "npm i -g @anthropic-ai/claude-code && claude"，或在联系人中指定正确的 CLI 路径。`,
        );
      }
      throw err;
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      this.activeControllers.delete(ctx.runId);
      cleanupTempFile(tmpMcpPath);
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
      const { stdout } = await execFileAsync('claude', ['--version'], {
        timeout: 3000,
      });
      return {
        providerType: 'claude',
        available: true,
        cliInstalled: true,
        version: stdout.trim(),
        message: `Claude Code CLI ${stdout.trim()} 已就绪`,
        defaultModels: [{ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
      };
    } catch {
      return {
        providerType: 'claude',
        available: false,
        cliInstalled: false,
        message: '未检测到 claude CLI（安装：npm i -g @anthropic-ai/claude-code）',
        defaultModels: [{ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
      };
    }
  }
}
