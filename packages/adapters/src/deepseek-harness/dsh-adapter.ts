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

const DEFAULT_DSH_PATH =
  '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';

const DSH_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high'];

export const DEFAULT_DSH_MODELS: ProviderModelOption[] = [
  { id: 'deepseek-flash', name: 'DeepSeek Flash', supportedEfforts: DSH_EFFORTS, defaultEffort: 'default' },
  { id: 'deepseek-chat', name: 'DeepSeek Chat', supportedEfforts: DSH_EFFORTS, defaultEffort: 'default' },
  { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', supportedEfforts: DSH_EFFORTS, defaultEffort: 'default' },
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash', supportedEfforts: DSH_EFFORTS, defaultEffort: 'default' },
  { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', supportedEfforts: DSH_EFFORTS, defaultEffort: 'default' },
];

export function parseDshPatchModels(yamlText: string): ProviderModelOption[] {
  const models: ProviderModelOption[] = [];
  const seen = new Set<string>();
  const lines = yamlText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const idMatch = lines[i].match(/^(\s*)-\s+id:\s*['"]?([a-zA-Z0-9._-]+)['"]?\s*$/);
    if (!idMatch) continue;
    const baseIndent = idMatch[1].length;
    const id = idMatch[2];
    let name = id;
    let hasContextWindow = false;

    for (let j = i + 1; j < lines.length && j < i + 15; j++) {
      const next = lines[j];
      if (!next.trim()) continue;
      const indent = next.match(/^(\s*)/)?.[1].length ?? 0;
      if (indent <= baseIndent && next.trim().startsWith('-')) break;

      if (/^\s*contextWindow:\s*\d+/.test(next)) {
        hasContextWindow = true;
      }
      const nameMatch = next.match(/^\s*name:\s*['"]?([^'"\n]+)['"]?\s*$/);
      if (nameMatch) {
        name = nameMatch[1].trim();
      }
    }

    if (hasContextWindow && !seen.has(id)) {
      seen.add(id);
      models.push({
        id,
        name,
        supportedEfforts: DSH_EFFORTS,
        defaultEffort: 'default',
      });
    }
  }
  return models;
}

export function listDeepSeekHarnessModels(homeDir = os.homedir()): ProviderModelOption[] {
  const headlessPatch = path.join(homeDir, '.dsh/profiles/headless/cordis.patch.yml');
  const desktopPatch = path.join(homeDir, '.dsh/profiles/desktop/cordis.patch.yml');
  const merged = new Map<string, ProviderModelOption>();

  if (fs.existsSync(headlessPatch)) {
    try {
      const txt = fs.readFileSync(headlessPatch, 'utf8');
      for (const m of parseDshPatchModels(txt)) {
        merged.set(m.id, m);
      }
    } catch {
      // ignore read failure
    }
  }

  for (const fallback of DEFAULT_DSH_MODELS) {
    if (!merged.has(fallback.id)) {
      merged.set(fallback.id, fallback);
    }
  }

  if (fs.existsSync(desktopPatch)) {
    try {
      const txt = fs.readFileSync(desktopPatch, 'utf8');
      for (const m of parseDshPatchModels(txt)) {
        if (!merged.has(m.id)) {
          merged.set(m.id, m);
        }
      }
    } catch {
      // ignore read failure
    }
  }

  return Array.from(merged.values());
}

function extractAgentDefaultProviderFromYaml(yamlText: string): string | null {
  const lines = yamlText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*-\s+id:\s*['"]?agent-default-model['"]?\s*$/.test(lines[i])) {
      continue;
    }
    for (let j = i + 1; j < lines.length && j < i + 12; j++) {
      const next = lines[j];
      if (/^\s*-\s+id:/.test(next)) break;
      const provMatch = next.match(/^\s*provider:\s*['"]?([^'"\s#]+)['"]?\s*$/);
      if (provMatch && provMatch[1]) {
        return provMatch[1].trim();
      }
    }
  }
  return null;
}

export function resolveDshDefaultProvider(
  profile: string,
  customPatchPath?: string,
  homeDir = os.homedir(),
): string {
  const candidates = [
    customPatchPath?.trim() || '',
    path.join(homeDir, `.dsh/profiles/${profile}/cordis.patch.yml`),
  ].filter(Boolean);

  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const txt = fs.readFileSync(file, 'utf8');
      const found = extractAgentDefaultProviderFromYaml(txt);
      if (found) return found;
    } catch {
      // ignore read failure
    }
  }
  return 'deepseek-official';
}

export function buildDshModelPatchYaml(opts: {
  provider: string;
  model: string;
  reasoningEffort?: ReasoningEffort;
}): string {
  const safeProvider = opts.provider.trim().replace(/['"\r\n]/g, '') || 'deepseek-official';
  const safeModel = opts.model.trim().replace(/['"\r\n]/g, '') || 'deepseek-flash';
  const lines = [
    `- id: agent-default-model`,
    `  config:`,
    `    provider: ${JSON.stringify(safeProvider)}`,
    `    model: ${JSON.stringify(safeModel)}`,
  ];
  if (opts.reasoningEffort && opts.reasoningEffort !== 'default') {
    lines.push(`    reasoningEffort: ${JSON.stringify(opts.reasoningEffort)}`);
  }
  return lines.join('\n') + '\n';
}

export function buildDshMcpPatchYaml(servers: ResolvedMcpServer[]): string {
  if (servers.length === 0) return '';
  const blocks: string[] = [];

  for (let idx = 0; idx < servers.length; idx += 1) {
    const s = servers[idx]!;
    const safeName =
      s.name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32) || `mcp_${idx}`;

    if (s.transport === 'http' && s.url) {
      const lines = [
        `- id: ${JSON.stringify(`weagent-mcp-${safeName}-${idx}`)}`,
        `  name: '@deepseek-ai/dsh-mcp-client'`,
        `  config:`,
        `    serverName: ${JSON.stringify(safeName)}`,
        `    toolLoading: "eager"`,
        `    transport: "streamable-http"`,
        `    url: ${JSON.stringify(s.url)}`,
      ];
      const headerEntries = Object.entries(s.headers || {});
      if (headerEntries.length > 0) {
        lines.push(`    headers:`);
        for (const [k, v] of headerEntries) {
          lines.push(`      ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
        }
      }
      blocks.push(lines.join('\n'));
    } else if (s.transport === 'stdio' && s.command) {
      const lines = [
        `- id: ${JSON.stringify(`weagent-mcp-${safeName}-${idx}`)}`,
        `  name: '@deepseek-ai/dsh-mcp-client'`,
        `  config:`,
        `    serverName: ${JSON.stringify(safeName)}`,
        `    toolLoading: "eager"`,
        `    transport: "stdio"`,
        `    command: ${JSON.stringify(s.command)}`,
      ];
      if (s.args && s.args.length > 0) {
        lines.push(`    args:`);
        for (const arg of s.args) {
          lines.push(`      - ${JSON.stringify(arg)}`);
        }
      }
      const envEntries = Object.entries(s.env || {});
      if (envEntries.length > 0) {
        lines.push(`    env:`);
        for (const [k, v] of envEntries) {
          lines.push(`      ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
        }
      }
      blocks.push(lines.join('\n'));
    }
  }

  return blocks.length > 0 ? blocks.join('\n') + '\n' : '';
}

export interface ParsedDshEvent {
  sessionId?: string;
  textDelta?: string;
  thinkingDelta?: string;
  toolStart?: ToolCallBlock;
  toolEnd?: {
    toolCallId: string;
    status: 'completed' | 'failed';
    output?: unknown;
  };
  finalText?: string;
  errorMessage?: string;
  errorCode?: string;
}

export function parseDshEventLine(line: string): ParsedDshEvent | null {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }

  const type = String(obj.type || '');
  if (type === 'session' && typeof obj.sessionId === 'string') {
    return { sessionId: obj.sessionId };
  }

  if (
    type === 'text' ||
    type === 'delta' ||
    type === 'text_delta' ||
    type === 'assistant_delta'
  ) {
    const delta =
      typeof obj.delta === 'string'
        ? obj.delta
        : typeof obj.text === 'string'
          ? obj.text
          : '';
    return delta ? { textDelta: delta } : null;
  }

  if (type === 'thinking' || type === 'reasoning' || type === 'thinking_delta') {
    const delta =
      typeof obj.delta === 'string'
        ? obj.delta
        : typeof obj.text === 'string'
          ? obj.text
          : '';
    return delta ? { thinkingDelta: delta } : null;
  }

  if (type === 'tool_call' || type === 'tool_start') {
    const id = String(obj.toolCallId || obj.id || `dsh_tc_${Date.now()}`);
    return {
      toolStart: {
        type: 'tool_call',
        toolCallId: id,
        title: String(obj.title || obj.name || '工具调用'),
        kind: String(obj.kind || obj.name || 'tool'),
        status: 'running',
        input: obj.input ?? obj.arguments,
      },
    };
  }

  if (type === 'tool_result' || type === 'tool_end') {
    const id = String(obj.toolCallId || obj.tool_use_id || obj.id || '');
    if (!id) return null;
    return {
      toolEnd: {
        toolCallId: id,
        status: obj.error ? 'failed' : 'completed',
        output: obj.output ?? obj.result ?? obj.content ?? obj.error,
      },
    };
  }

  if (type === 'final') {
    const reason = obj.reason as
      | { kind?: string; error?: { message?: string; code?: string } }
      | undefined;
    if (reason?.kind === 'error' && reason.error) {
      return {
        errorMessage: reason.error.message || 'DeepSeek Harness 执行出错',
        errorCode: reason.error.code,
      };
    }
    const text = typeof obj.text === 'string' ? obj.text : '';
    return { finalText: text };
  }

  return null;
}

export function mapTierToDshFlags(tier: PermissionTier): {
  permissionMode: string;
  approvalPolicy: 'ask' | 'never';
} {
  // Headless mode runs without an interactive TTY; approval prompts would hang or fail tool calls.
  switch (tier) {
    case 'read_only':
      return { permissionMode: 'read-only', approvalPolicy: 'never' };
    case 'ask_all_writes':
      return { permissionMode: 'workspace-write', approvalPolicy: 'never' };
    case 'ask_high_risk':
      return { permissionMode: 'workspace-write', approvalPolicy: 'never' };
    case 'full_auto':
      return { permissionMode: 'danger-full-access', approvalPolicy: 'never' };
  }
}

export class DeepSeekHarnessAdapter implements AgentAdapter {
  readonly providerType = 'deepseek_harness' as const;
  readonly isStatefulSession = true;

  private readonly activeControllers = new Map<string, AbortController>();

  private resolveCliPath(customPath?: string): string {
    if (customPath?.trim()) return customPath.trim();
    if (fs.existsSync(DEFAULT_DSH_PATH)) return DEFAULT_DSH_PATH;
    return 'dsh';
  }

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const cliPath = this.resolveCliPath(ctx.agentProfile.config.cliPath);
    const profile = ctx.agentProfile.config.dshProfile?.trim() || 'headless';
    const patchPath = ctx.agentProfile.config.dshPatchPath?.trim();
    const { permissionMode, approvalPolicy } = mapTierToDshFlags(
      ctx.effectiveTier,
    );

    const promptParts = [
      ctx.agentProfile.systemPrompt?.trim()
        ? `[系统人设]\n${ctx.agentProfile.systemPrompt.trim()}`
        : '',
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
      ctx.prompt,
    ].filter(Boolean);
    const fullPrompt = promptParts.join('\n\n');

    const args: string[] = ['--profile', profile];
    if (patchPath) {
      args.push('--patch', patchPath);
    }

    let tmpModelPatch: string | null = null;
    let tmpMcpPatch: string | null = null;
    const effort = ctx.agentProfile.config.reasoningEffort;
    const hasEffort = Boolean(effort && effort !== 'default');
    const modelId = ctx.agentProfile.modelId?.trim();
    if (modelId || hasEffort) {
      tmpModelPatch = path.join(
        os.tmpdir(),
        `weagent-dsh-model-${crypto.randomUUID().slice(0, 8)}.yml`,
      );
      const resolvedProvider = resolveDshDefaultProvider(profile, patchPath);
      const yamlContent = buildDshModelPatchYaml({
        provider: resolvedProvider,
        model: modelId || 'deepseek-flash',
        reasoningEffort: effort,
      });
      fs.writeFileSync(tmpModelPatch, yamlContent, { mode: 0o600 });
      args.push('--patch', tmpModelPatch);
    }

    if (ctx.resolvedPlugins.mcpServers.length > 0) {
      const mcpPatchYaml = buildDshMcpPatchYaml(ctx.resolvedPlugins.mcpServers);
      if (mcpPatchYaml) {
        tmpMcpPatch = path.join(
          os.tmpdir(),
          `weagent-dsh-mcp-${crypto.randomUUID().slice(0, 8)}.yml`,
        );
        fs.writeFileSync(tmpMcpPatch, mcpPatchYaml, { mode: 0o600 });
        args.push('--patch', tmpMcpPatch);
      }
    }

    args.push('--json');
    if (ctx.externalSessionId) {
      args.push('--session-id', ctx.externalSessionId);
    }
    args.push('--permission-mode', permissionMode);
    args.push('--approval-policy', approvalPolicy);
    if (ctx.cwd) {
      args.push('--add-dir', ctx.cwd);
    }
    args.push(fullPrompt);

    const linkedCtrl = new AbortController();
    const onParentAbort = () => linkedCtrl.abort();
    ctx.signal.addEventListener('abort', onParentAbort, { once: true });
    this.activeControllers.set(ctx.runId, linkedCtrl);

    let boundSessionId = ctx.externalSessionId;
    let accumulatedText = '';
    let streamedDelta = false;
    let dshError: { message: string; code?: string } | null = null;

    try {
      const env = { ...process.env };
      if (ctx.apiKey) {
        env.DEEPSEEK_API_KEY = ctx.apiKey;
      }

      const res = await runDetachedCliProcess({
        command: cliPath,
        args,
        cwd: ctx.cwd,
        env,
        signal: linkedCtrl.signal,
        onStdoutLine: (line) => {
          const parsed = parseDshEventLine(line);
          if (!parsed) return;

          if (parsed.sessionId && parsed.sessionId !== boundSessionId) {
            boundSessionId = parsed.sessionId;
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

          if (parsed.textDelta) {
            streamedDelta = true;
            accumulatedText += parsed.textDelta;
            ctx.emit({
              type: 'text_delta',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              delta: parsed.textDelta,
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
            dshError = {
              message: parsed.errorMessage,
              code: parsed.errorCode,
            };
          } else if (parsed.finalText && !streamedDelta) {
            accumulatedText = parsed.finalText;
            ctx.emit({
              type: 'text_delta',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              delta: parsed.finalText,
            });
          }
        },
      });

      if (res.aborted) {
        return {
          externalSessionId: boundSessionId,
          finalText: accumulatedText,
          aborted: true,
        };
      }

      if (dshError) {
        const errObj = dshError as { message: string; code?: string };
        if (errObj.code === 'MISSING_CREDENTIAL') {
          throw new Error(
            `DeepSeek Harness headless 模式尚未配置模型凭据（dsh 限制 desktop 配置仅客户端独占）。请在通讯录编辑该联系人填入可选的 DEEPSEEK_API_KEY（钥匙串加密保存），或配置 ~/.dsh/profiles/headless。(${errObj.message})`,
          );
        }
        if (errObj.code === 'ACCOUNT_SIGN_IN_REQUIRED') {
          throw new Error(
            `DeepSeek Harness headless 账号尚未登录，或请切换回 deepseek-official 并在联系人填写可选的 DEEPSEEK_API_KEY。(${errObj.message})`,
          );
        }
        throw new Error(`DeepSeek Harness 执行失败：${errObj.message}`);
      }

      if (res.exitCode !== 0 && !accumulatedText) {
        throw new Error(
          `DeepSeek Harness 退出码 ${res.exitCode}：${res.stderr || '未知错误'}`,
        );
      }

      return {
        externalSessionId: boundSessionId,
        finalText: accumulatedText,
      };
    } finally {
      ctx.signal.removeEventListener('abort', onParentAbort);
      this.activeControllers.delete(ctx.runId);
      if (tmpModelPatch && fs.existsSync(tmpModelPatch)) {
        try {
          fs.unlinkSync(tmpModelPatch);
        } catch {
          // ignore
        }
      }
      if (tmpMcpPatch && fs.existsSync(tmpMcpPatch)) {
        try {
          fs.unlinkSync(tmpMcpPatch);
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
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort();
    }
    this.activeControllers.clear();
  }

  async healthCheck(): Promise<AdapterHealth> {
    const cliPath = this.resolveCliPath();
    const models = listDeepSeekHarnessModels();
    try {
      const { stdout } = await execFileAsync(cliPath, ['--version'], {
        timeout: 4000,
      });
      const version = stdout.trim();
      return {
        providerType: 'deepseek_harness',
        available: true,
        cliInstalled: true,
        version,
        message: `DeepSeek Harness CLI v${version} 已就绪`,
        defaultModels: models,
      };
    } catch {
      return {
        providerType: 'deepseek_harness',
        available: false,
        cliInstalled: false,
        message: '未检测到 DeepSeek Harness CLI (dsh)',
        defaultModels: models,
      };
    }
  }
}
