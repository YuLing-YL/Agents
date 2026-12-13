import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AdapterHealth, PermissionTier, ToolCallBlock } from '@weagent/shared';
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

export class ClaudeCliAdapter implements AgentAdapter {
  readonly providerType = 'claude' as const;
  readonly isStatefulSession = true;

  private readonly activeControllers = new Map<string, AbortController>();

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const cliPath = ctx.agentProfile.config.cliPath?.trim() || 'claude';
    const permMode = mapTierToClaudeMode(ctx.effectiveTier);

    const args: string[] = [
      '-p',
      ctx.prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      permMode,
    ];

    if (ctx.externalSessionId) {
      args.push('--resume', ctx.externalSessionId);
    }
    if (ctx.agentProfile.modelId) {
      args.push('--model', ctx.agentProfile.modelId);
    }
    const effort = ctx.agentProfile.config.reasoningEffort;
    if (effort && effort !== 'default') {
      const mapped =
        effort === 'minimal' ? 'low' : effort === 'xhigh' ? 'high' : effort;
      args.push('--effort', mapped);
    }

    const sysAppend = [
      ctx.agentProfile.systemPrompt?.trim(),
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
    ]
      .filter(Boolean)
      .join('\n\n');
    if (sysAppend) {
      args.push('--append-system-prompt', sysAppend);
    }

    let tmpMcpPath: string | null = null;
    if (ctx.resolvedPlugins.mcpServers.length > 0) {
      tmpMcpPath = writeTempMcpConfigFile(
        'weagent-claude-mcp-',
        ctx.resolvedPlugins.mcpServers,
      );
      args.push('--mcp-config', tmpMcpPath, '--strict-mcp-config');
    }

    const linkedCtrl = new AbortController();
    const onAbort = () => linkedCtrl.abort();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    this.activeControllers.set(ctx.runId, linkedCtrl);

    let sessionId = ctx.externalSessionId;
    let finalText = '';
    let streamed = false;

    try {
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
            ctx.emit({
              type: 'tool_call_start',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              toolCall: tc,
            });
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

      if (res.aborted) {
        return { externalSessionId: sessionId, finalText, aborted: true };
      }

      if (res.exitCode !== 0 && !finalText) {
        throw new Error(
          `Claude Code CLI 执行失败（exit=${res.exitCode}）：${res.stderr || '请确认已安装 claude 并完成登录'}`,
        );
      }

      return { externalSessionId: sessionId, finalText };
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
