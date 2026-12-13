import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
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
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';
import { runDetachedCliProcess } from '../cli-process.js';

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
  const cliPath = customCliPath?.trim() || DEFAULT_WORKBUDDY_CLI_MJS;
  if (!fs.existsSync(cliPath)) {
    return DEFAULT_WORKBUDDY_MODELS;
  }
  try {
    const isJs = cliPath.endsWith('.mjs') || cliPath.endsWith('.js');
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

function formatMcpConfigJson(servers: ResolvedMcpServer[]): string {
  const mcpServers: Record<string, unknown> = {};
  for (const s of servers) {
    if (s.transport === 'http') {
      mcpServers[s.name] = {
        type: 'http',
        url: s.url,
        headers: s.headers,
      };
    } else {
      mcpServers[s.name] = {
        command: s.command,
        args: s.args || [],
        env: s.env,
      };
    }
  }
  return JSON.stringify({ mcpServers }, null, 2);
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

export class WorkBuddyCliAdapter implements AgentAdapter {
  readonly providerType = 'workbuddy' as const;
  readonly isStatefulSession = true;

  private readonly activeControllers = new Map<string, AbortController>();

  private resolveCli(customPath?: string): { command: string; prefixArgs: string[] } {
    const target = resolveWorkBuddyCliPath(customPath);
    if (target.endsWith('.mjs') || target.endsWith('.js') || target.endsWith('.cjs')) {
      return { command: process.execPath, prefixArgs: [target] };
    }
    return { command: target, prefixArgs: [] };
  }

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const { command, prefixArgs } = this.resolveCli(ctx.agentProfile.config.cliPath);
    const permMode = mapTierToWorkBuddyMode(ctx.effectiveTier);

    const args: string[] = [
      ...prefixArgs,
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      permMode,
    ];

    if (ctx.cwd) {
      args.push('--add-dir', ctx.cwd);
    }
    if (ctx.agentProfile.modelId) {
      args.push('--model', ctx.agentProfile.modelId);
    }
    const effort = ctx.agentProfile.config.reasoningEffort;
    if (effort && effort !== 'default') {
      args.push('--effort', effort);
    }
    if (ctx.externalSessionId) {
      args.push('--resume', ctx.externalSessionId);
    }

    let tmpMcpPath: string | null = null;
    if (ctx.resolvedPlugins.mcpServers.length > 0) {
      tmpMcpPath = path.join(
        os.tmpdir(),
        `weagent-wb-mcp-${crypto.randomUUID().slice(0, 8)}.json`,
      );
      fs.writeFileSync(
        tmpMcpPath,
        formatMcpConfigJson(ctx.resolvedPlugins.mcpServers),
        { mode: 0o600 },
      );
      args.push('--mcp-config', tmpMcpPath, '--strict-mcp-config');
    }

    const promptParts = [
      ctx.agentProfile.systemPrompt?.trim()
        ? `[系统人设]\n${ctx.agentProfile.systemPrompt.trim()}`
        : '',
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
      ctx.prompt,
    ].filter(Boolean);
    args.push(promptParts.join('\n\n'));

    const linkedCtrl = new AbortController();
    const onAbort = () => linkedCtrl.abort();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    this.activeControllers.set(ctx.runId, linkedCtrl);

    let sessionId = ctx.externalSessionId;
    let finalText = '';
    let streamed = false;
    let wbErrors: string[] = [];

    try {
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
            wbErrors = parsed.errors;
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

      if (res.aborted) {
        return { externalSessionId: sessionId, finalText, aborted: true };
      }

      if (wbErrors.length > 0) {
        const joined = wbErrors.join('; ');
        if (/Authentication required|login/i.test(joined)) {
          const authErr = new Error(
            `WorkBuddy CLI 尚未完成登录授权（WorkBuddy.app 内置的 codebuddy-lite-wb.mjs 为无交互精简版，不支持直接 /login）。请在终端运行 "npm install -g @tencent-ai/codebuddy-code && codebuddy" 完成一次浏览器登录后重试。(${joined})`,
          ) as Error & { authRequired?: boolean };
          authErr.authRequired = true;
          throw authErr;
        }
        throw new Error(`WorkBuddy CLI 执行出错：${joined}`);
      }

      if (res.exitCode !== 0 && !finalText) {
        throw new Error(
          `WorkBuddy CLI 退出码 ${res.exitCode}：${res.stderr || '请检查 WorkBuddy 登录状态'}`,
        );
      }

      return { externalSessionId: sessionId, finalText };
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      this.activeControllers.delete(ctx.runId);
      if (tmpMcpPath && fs.existsSync(tmpMcpPath)) {
        try {
          fs.unlinkSync(tmpMcpPath);
        } catch {
          // ignore
        }
      }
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
    const models = await listWorkBuddyModels();
    if (!fs.existsSync(DEFAULT_WORKBUDDY_CLI_MJS)) {
      return {
        providerType: 'workbuddy',
        available: false,
        cliInstalled: false,
        message: '未检测到 WorkBuddy CLI',
        defaultModels: models,
      };
    }
    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [DEFAULT_WORKBUDDY_CLI_MJS, '--version'],
        { timeout: 4000 },
      );
      const version = stdout.trim();
      return {
        providerType: 'workbuddy',
        available: true,
        cliInstalled: true,
        version,
        message: `WorkBuddy CLI v${version} 已就绪`,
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
