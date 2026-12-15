import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  REASONING_EFFORT_ORDER,
  type AdapterHealth,
  type PermissionTier,
  type ProviderModelOption,
  type ReasoningEffort,
  type ToolCallBlock,
} from '@weagent/shared';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';
import { runDetachedCliProcess } from '../cli-process.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_CHATGPT_BUNDLED_CODEX =
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';

export function resolveCodexCliPath(customPath?: string): string {
  if (customPath?.trim()) return customPath.trim();
  if (fs.existsSync(DEFAULT_CHATGPT_BUNDLED_CODEX)) {
    return DEFAULT_CHATGPT_BUNDLED_CODEX;
  }
  return 'codex';
}

export const DEFAULT_CODEX_MODELS: ProviderModelOption[] = [
  {
    id: 'gpt-5-codex',
    name: 'GPT-5 Codex',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
  },
  {
    id: 'o3',
    name: 'o3',
    supportedEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
];

const VALID_EFFORTS = new Set<string>(REASONING_EFFORT_ORDER);

export function listCodexCachedModels(homeDir = os.homedir()): ProviderModelOption[] {
  const cacheFile = path.join(homeDir, '.codex/models_cache.json');
  if (fs.existsSync(cacheFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as {
        models?: Array<{
          slug?: string;
          display_name?: string;
          default_reasoning_level?: string;
          supported_reasoning_levels?: Array<{ effort?: string }>;
        }>;
      };
      const items = (parsed.models || [])
        .filter((m) => typeof m.slug === 'string' && m.slug.trim())
        .map((m) => {
          const efforts = (m.supported_reasoning_levels || [])
            .map((l) => String(l.effort || '').toLowerCase())
            .filter((e): e is ReasoningEffort => VALID_EFFORTS.has(e));
          const def =
            m.default_reasoning_level &&
            VALID_EFFORTS.has(m.default_reasoning_level.toLowerCase())
              ? (m.default_reasoning_level.toLowerCase() as ReasoningEffort)
              : undefined;
          return {
            id: m.slug!,
            name: m.display_name || m.slug!,
            supportedEfforts: efforts,
            defaultEffort: def,
          };
        });
      if (items.length > 0) return items;
    } catch {
      // fallback
    }
  }
  return DEFAULT_CODEX_MODELS;
}

export function isCodexStaleSessionError(msg: string): boolean {
  return /No conversation found|session(?:_id|\s+id)?\s+not\s+found|thread(?:_id|\s+id)?\s+not\s+found|could not find (?:thread|session)|unknown session/i.test(
    msg,
  );
}

export interface ParsedCodexEvent {
  sessionId?: string;
  textDelta?: string;
  thinkingDelta?: string;
  toolEnd?: ToolCallBlock;
  errorMessage?: string;
}

export function parseCodexEventLine(line: string): ParsedCodexEvent | null {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }

  const type = String(obj.type || '');
  if (type === 'thread.started' && typeof obj.thread_id === 'string') {
    return { sessionId: obj.thread_id };
  }

  if (type === 'error' && typeof obj.message === 'string') {
    return { errorMessage: obj.message };
  }

  if (type === 'turn.failed') {
    const err = obj.error as { message?: string } | undefined;
    return { errorMessage: err?.message || 'Codex turn failed' };
  }

  if (type === 'item.completed' && obj.item && typeof obj.item === 'object') {
    const item = obj.item as Record<string, unknown>;
    const itemType = String(item.type || '');
    const id = String(item.id || `codex_${Date.now()}`);

    if (itemType === 'agent_message' && typeof item.text === 'string') {
      return { textDelta: item.text };
    }
    if (itemType === 'reasoning' && typeof item.text === 'string') {
      return { thinkingDelta: item.text };
    }
    if (itemType === 'command_execution') {
      return {
        toolEnd: {
          type: 'tool_call',
          toolCallId: id,
          title: `执行命令: ${String(item.command || '')}`.slice(0, 80),
          kind: 'execute',
          status: item.exit_code === 0 ? 'completed' : 'failed',
          input: { command: item.command },
          output: item.aggregated_output,
        },
      };
    }
    if (itemType === 'file_change') {
      const changes = Array.isArray(item.changes)
        ? (item.changes as Array<{ path?: string }>)
        : [];
      const paths = changes.map((c) => c.path || '').filter(Boolean);
      return {
        toolEnd: {
          type: 'tool_call',
          toolCallId: id,
          title: `修改文件 (${paths.length})`,
          kind: 'edit',
          status: item.status === 'failed' ? 'failed' : 'completed',
          locations: paths,
          output: changes,
        },
      };
    }
    if (itemType === 'mcp_tool_call') {
      const server = String(item.server || 'mcp');
      const tool = String(item.tool || 'tool');
      const status =
        item.status === 'failed' || item.error ? 'failed' : 'completed';
      const output = item.error ?? item.result;
      return {
        toolEnd: {
          type: 'tool_call',
          toolCallId: id,
          title: `${server}:${tool}`,
          kind: 'mcp_tool',
          status,
          input: item.arguments,
          output,
        },
      };
    }
  }

  return null;
}

function mapTierToSandbox(tier: PermissionTier): string {
  switch (tier) {
    case 'read_only':
      return 'read-only';
    case 'ask_all_writes':
    case 'ask_high_risk':
      return 'workspace-write';
    case 'full_auto':
      return 'danger-full-access';
  }
}

export function buildCodexExecArgs(
  ctx: AdapterRunContext,
  resumeSessionIdOverride?: string | null,
): string[] {
  const sandbox = mapTierToSandbox(ctx.effectiveTier);
  const promptParts = [
    ctx.agentProfile.systemPrompt?.trim()
      ? `[系统人设]\n${ctx.agentProfile.systemPrompt.trim()}`
      : '',
    ctx.resolvedPlugins.skillsPromptAppend?.trim(),
    ctx.prompt,
  ].filter(Boolean);
  const fullPrompt = promptParts.join('\n\n');

  const resumeId =
    resumeSessionIdOverride === undefined
      ? ctx.externalSessionId
      : resumeSessionIdOverride;

  const args: string[] = resumeId
    ? ['exec', 'resume', resumeId, '--json', '--skip-git-repo-check']
    : [
        'exec',
        '--json',
        '--skip-git-repo-check',
        '-C',
        ctx.cwd,
        '--sandbox',
        sandbox,
      ];

  if (ctx.agentProfile.modelId) {
    args.push('-m', ctx.agentProfile.modelId);
  }
  const effort = ctx.agentProfile.config.reasoningEffort;
  if (effort && effort !== 'default') {
    args.push('-c', `model_reasoning_effort=${effort}`);
  }
  // Ensure headless codex exec never stalls on interactive approval_policy from user config.toml
  args.push('-c', 'approval_policy="never"');
  for (const s of ctx.resolvedPlugins.mcpServers) {
    const safeName = s.name.replace(/[^a-zA-Z0-9_]/g, '_');
    if (s.transport === 'http' && s.url) {
      args.push('-c', `mcp_servers.${safeName}.url=${JSON.stringify(s.url)}`);
      if (s.headers) {
        for (const [hk, hv] of Object.entries(s.headers)) {
          const safeHeaderKey = hk.replace(/[^a-zA-Z0-9_-]/g, '_');
          args.push(
            '-c',
            `mcp_servers.${safeName}.http_headers.${safeHeaderKey}=${JSON.stringify(hv)}`,
          );
        }
      }
    } else if (s.transport === 'stdio' && s.command) {
      args.push(
        '-c',
        `mcp_servers.${safeName}.command=${JSON.stringify(s.command)}`,
      );
      if (s.args && s.args.length > 0) {
        args.push(
          '-c',
          `mcp_servers.${safeName}.args=${JSON.stringify(s.args)}`,
        );
      }
      if (s.env) {
        for (const [ek, ev] of Object.entries(s.env)) {
          const safeEnvKey = ek.replace(/[^a-zA-Z0-9_]/g, '_');
          args.push(
            '-c',
            `mcp_servers.${safeName}.env.${safeEnvKey}=${JSON.stringify(ev)}`,
          );
        }
      }
    }
  }
  args.push(fullPrompt);
  return args;
}

export class CodexCliAdapter implements AgentAdapter {
  readonly providerType = 'codex' as const;
  readonly isStatefulSession = true;

  private readonly activeControllers = new Map<string, AbortController>();

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const cliPath = resolveCodexCliPath(ctx.agentProfile.config.cliPath);

    const linkedCtrl = new AbortController();
    const onAbort = () => linkedCtrl.abort();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    this.activeControllers.set(ctx.runId, linkedCtrl);

    const runOnce = async (resumeSessionIdOverride?: string | null) => {
      const args = buildCodexExecArgs(ctx, resumeSessionIdOverride);
      let sessionId =
        resumeSessionIdOverride === undefined
          ? ctx.externalSessionId
          : resumeSessionIdOverride;
      let finalText = '';
      let codexErr: string | null = null;

      const res = await runDetachedCliProcess({
        command: cliPath,
        args,
        cwd: ctx.cwd,
        signal: linkedCtrl.signal,
        onStdoutLine: (line) => {
          const parsed = parseCodexEventLine(line);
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

          if (parsed.toolEnd) {
            ctx.emit({
              type: 'tool_call_start',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              toolCall: parsed.toolEnd,
            });
          }

          if (parsed.textDelta) {
            finalText += (finalText ? '\n' : '') + parsed.textDelta;
            ctx.emit({
              type: 'text_delta',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              delta: parsed.textDelta,
            });
          }

          if (parsed.errorMessage) {
            codexErr = parsed.errorMessage;
          }
        },
      });

      return { res, sessionId, finalText, codexErr };
    };

    try {
      let attempt = await runOnce(ctx.externalSessionId);

      if (
        !attempt.res.aborted &&
        ctx.externalSessionId &&
        !attempt.finalText &&
        (attempt.codexErr || attempt.res.exitCode !== 0) &&
        isCodexStaleSessionError(attempt.codexErr || attempt.res.stderr || '')
      ) {
        attempt = await runOnce(null);
      }

      if (attempt.res.aborted) {
        return {
          externalSessionId: attempt.sessionId,
          finalText: attempt.finalText,
          aborted: true,
        };
      }

      if (attempt.codexErr) {
        throw new Error(`Codex 执行错误：${attempt.codexErr}`);
      }

      if (attempt.res.exitCode !== 0 && !attempt.finalText) {
        throw new Error(
          `Codex CLI 启动或执行失败（exit=${attempt.res.exitCode}）：${attempt.res.stderr || '请确认已安装 codex 并运行 codex login'}`,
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
          `未找到 codex 可执行文件（当前路径：${cliPath}）。请运行 "npm i -g @openai/codex && codex login"，或在联系人中指定正确的 CLI 路径。`,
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
    const cliPath = resolveCodexCliPath();
    const models = listCodexCachedModels();
    try {
      const { stdout } = await execFileAsync(cliPath, ['--version'], {
        timeout: 3000,
      });
      return {
        providerType: 'codex',
        available: true,
        cliInstalled: true,
        version: stdout.trim(),
        message: `Codex CLI ${stdout.trim()} 已就绪`,
        defaultModels: models,
      };
    } catch {
      return {
        providerType: 'codex',
        available: false,
        cliInstalled: false,
        message: '未检测到 codex CLI（安装：npm i -g @openai/codex && codex login）',
        defaultModels: models,
      };
    }
  }
}
