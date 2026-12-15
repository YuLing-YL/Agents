import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import {
  classifyToolCallRisk,
  groupAntigravityModels,
  resolveAntigravityModelId,
  type AdapterHealth,
  type PermissionTier,
  type ProviderModelOption,
  type ResolvedMcpServer,
  type ToolCallBlock,
} from '@weagent/shared';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';

const execFileAsync = promisify(execFile);

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

interface WorkerInstance {
  key: string;
  child: ChildProcessWithoutNullStreams;
  cliPath: string;
  cwd: string;
  pluginsFingerprint: string;
  sessionId: string | null;
  nextRpcId: number;
  lineBuffer: string;
  pendingRpcs: Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
    }
  >;
  activeCtx: AdapterRunContext | null;
  activeToolCalls: Map<string, ToolCallBlock>;
  accumulatedText: string;
  closed: boolean;
}

export const DEFAULT_AGY_MODELS: Array<{ id: string; name: string }> = [
  { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
  { id: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
  { id: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
  { id: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
  { id: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
  { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
  { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { id: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
  { id: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
  { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  { id: 'claude-sonnet-5-5-low', name: 'Claude Sonnet 5.5 (Low)' },
  { id: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
  { id: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' },
];

export const GROUPED_DEFAULT_AGY_MODELS: ProviderModelOption[] =
  groupAntigravityModels(DEFAULT_AGY_MODELS);

function mapToolStatus(status: unknown): ToolCallBlock['status'] {
  const s = String(status || '').toLowerCase();
  if (s === 'completed' || s === 'done' || s === 'succeeded') return 'completed';
  if (s === 'failed' || s === 'error' || s === 'cancelled') return 'failed';
  if (s === 'in_progress' || s === 'running') return 'running';
  return 'pending';
}

export function isWeAgentHubToolCall(kind: string, title: string): boolean {
  return /agent[-_]hub|\b(list_available_plugins|mount_plugin|call_mounted_mcp_tool|list_chat_members|list_project_artifacts|read_artifact|handoff_task|post_message)\b/i.test(
    `${kind} ${title}`,
  );
}

function mapTierToAcpMode(tier: PermissionTier): string {
  switch (tier) {
    case 'read_only':
      return 'default';
    case 'ask_all_writes':
      return 'default';
    case 'ask_high_risk':
      return 'auto';
    case 'full_auto':
      return 'auto';
  }
}

function formatAcpMcpServers(servers: ResolvedMcpServer[]): unknown[] {
  return servers.map((srv) => {
    if (srv.transport === 'http') {
      return {
        type: 'http',
        name: srv.name,
        url: srv.url,
        headers: Object.entries(srv.headers || {}).map(([name, value]) => ({
          name,
          value,
        })),
      };
    }
    return {
      name: srv.name,
      command: srv.command,
      args: srv.args || [],
      env: Object.entries(srv.env || {}).map(([name, value]) => ({
        name,
        value,
      })),
    };
  });
}

function pickOptionId(
  options: AcpPermissionOption[],
  preferredKinds: string[],
): string | null {
  for (const kind of preferredKinds) {
    const found = options.find((o) => o.kind === kind);
    if (found) return found.optionId;
  }
  return null;
}

export class AntigravityAcpAdapter implements AgentAdapter {
  readonly providerType = 'antigravity' as const;
  readonly isStatefulSession = true;

  private readonly workers = new Map<string, WorkerInstance>();
  private readonly runToWorkerKey = new Map<string, string>();
  private cachedModels: ProviderModelOption[] | null = null;
  private cachedModelsAt = 0;

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const key = `${ctx.chatId}:${ctx.agentProfile.id}`;
    const cliPath = ctx.agentProfile.config.cliPath?.trim() || 'agy';

    let worker = this.workers.get(key);
    if (
      worker &&
      (worker.closed ||
        worker.cwd !== ctx.cwd ||
        worker.pluginsFingerprint !== ctx.resolvedPlugins.fingerprint ||
        worker.cliPath !== cliPath)
    ) {
      await this.terminateWorker(worker);
      this.workers.delete(key);
      worker = undefined;
    }

    if (!worker) {
      worker = await this.spawnAndInitWorker({
        key,
        cliPath,
        cwd: ctx.cwd,
        pluginsFingerprint: ctx.resolvedPlugins.fingerprint,
      });
      this.workers.set(key, worker);
    }

    const systemAppendParts = [
      ctx.agentProfile.systemPrompt?.trim(),
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
      ctx.effectiveTier === 'read_only'
        ? '【严格只读约束】当前会话处于只读模式，禁止创建、修改、删除任何文件或执行改变状态的命令。'
        : '',
    ].filter(Boolean);
    const systemAppend = systemAppendParts.join('\n\n');

    const mcpServers = formatAcpMcpServers(ctx.resolvedPlugins.mcpServers);

    // Ensure session exists or resume bound externalSessionId
    if (!worker.sessionId) {
      let boundId: string | null = null;

      if (ctx.externalSessionId) {
        try {
          await this.rpc(worker, 'session/load', {
            sessionId: ctx.externalSessionId,
            cwd: ctx.cwd,
            mcpServers,
          });
          boundId = ctx.externalSessionId;
        } catch {
          boundId = null;
        }
      }

      if (!boundId) {
        const res = (await this.rpc(worker, 'session/new', {
          cwd: ctx.cwd,
          mcpServers,
          _meta: systemAppend
            ? { antigravity: { systemPrompt: { append: systemAppend } } }
            : undefined,
        })) as { sessionId?: string };

        if (!res?.sessionId) {
          throw new Error('Antigravity ACP session/new 未返回 sessionId');
        }
        boundId = res.sessionId;
      }

      worker.sessionId = boundId;
      ctx.emit({
        type: 'session_bound',
        runId: ctx.runId,
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfile.id,
        externalSessionId: boundId,
      });
    }

    if (ctx.agentProfile.modelId) {
      const grouped = this.cachedModels || GROUPED_DEFAULT_AGY_MODELS;
      const resolvedModelId = resolveAntigravityModelId(
        ctx.agentProfile.modelId,
        ctx.agentProfile.config.reasoningEffort,
        grouped,
      );
      try {
        await this.rpc(worker, 'session/set_model', {
          sessionId: worker.sessionId,
          modelId: resolvedModelId,
        });
      } catch {
        // Model selection fallback if CLI rejects specific model ID
      }
    }

    try {
      await this.rpc(worker, 'session/set_mode', {
        sessionId: worker.sessionId,
        modeId: mapTierToAcpMode(ctx.effectiveTier),
      });
    } catch {
      // Ignore if mode setting unsupported
    }

    worker.activeCtx = ctx;
    worker.activeToolCalls.clear();
    worker.accumulatedText = '';
    this.runToWorkerKey.set(ctx.runId, key);

    const onAbort = () => {
      void this.abort(ctx.runId);
    };
    ctx.signal.addEventListener('abort', onAbort, { once: true });

    try {
      const promptResult = (await this.rpc(worker, 'session/prompt', {
        sessionId: worker.sessionId,
        prompt: [{ type: 'text', text: ctx.prompt }],
      })) as { stopReason?: string };

      const aborted =
        ctx.signal.aborted || promptResult?.stopReason === 'cancelled';

      return {
        externalSessionId: worker.sessionId,
        finalText: worker.accumulatedText,
        aborted,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (ctx.signal.aborted) {
        return {
          externalSessionId: worker.sessionId,
          finalText: worker.accumulatedText,
          aborted: true,
        };
      }
      if (/login|unauthenticated|unauthorized|auth|credential/i.test(msg)) {
        const authErr = new Error(
          `Antigravity 订阅登录态可能已失效，请在终端执行 "agy login" 后重试。(${msg})`,
        ) as Error & { authRequired?: boolean };
        authErr.authRequired = true;
        throw authErr;
      }
      throw err;
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      this.runToWorkerKey.delete(ctx.runId);
      if (worker.activeCtx === ctx) {
        worker.activeCtx = null;
      }
    }
  }

  async abort(runId: string): Promise<void> {
    const key = this.runToWorkerKey.get(runId);
    if (!key) return;
    const worker = this.workers.get(key);
    if (!worker || worker.closed) return;

    if (worker.sessionId) {
      try {
        this.sendNotification(worker, 'session/cancel', {
          sessionId: worker.sessionId,
        });
      } catch {
        // ignore
      }
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        void this.terminateWorker(worker).then(() => {
          this.workers.delete(key);
          resolve();
        });
      }, 1500);

      const check = setInterval(() => {
        if (!worker.activeCtx || worker.closed) {
          clearTimeout(timer);
          clearInterval(check);
          resolve();
        }
      }, 100);
    });
  }

  async disposeSession(chatId: string, agentProfileId: string): Promise<void> {
    const key = `${chatId}:${agentProfileId}`;
    const worker = this.workers.get(key);
    if (worker) {
      await this.terminateWorker(worker);
      this.workers.delete(key);
    }
  }

  async disposeAll(): Promise<void> {
    const all = Array.from(this.workers.values());
    this.workers.clear();
    this.runToWorkerKey.clear();
    await Promise.all(all.map((w) => this.terminateWorker(w)));
  }

  async listModels(cliPath = 'agy'): Promise<ProviderModelOption[]> {
    if (this.cachedModels && Date.now() - this.cachedModelsAt < 60_000) {
      return this.cachedModels;
    }
    try {
      const { stdout } = await execFileAsync(cliPath, ['models'], {
        timeout: 3500,
      });
      const models: Array<{ id: string; name: string }> = [];
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('Fetching')) continue;
        const parts = trimmed.split(/\t+/);
        if (parts.length >= 2) {
          models.push({ id: parts[0].trim(), name: parts[1].trim() });
        }
      }
      if (models.length > 0) {
        const grouped = groupAntigravityModels(models);
        this.cachedModels = grouped;
        this.cachedModelsAt = Date.now();
        return grouped;
      }
    } catch {
      // fallback
    }
    this.cachedModels = GROUPED_DEFAULT_AGY_MODELS;
    this.cachedModelsAt = Date.now();
    return GROUPED_DEFAULT_AGY_MODELS;
  }

  async healthCheck(): Promise<AdapterHealth> {
    try {
      const { stdout } = await execFileAsync('agy', ['--version'], {
        timeout: 5000,
      });
      const version = stdout.trim();
      const models = await this.listModels('agy');
      return {
        providerType: 'antigravity',
        available: true,
        cliInstalled: true,
        version,
        message: `Antigravity CLI v${version} 已就绪 (ACP 协议)`,
        defaultModels: models,
      };
    } catch (err) {
      return {
        providerType: 'antigravity',
        available: false,
        cliInstalled: false,
        message: `未检测到 agy CLI: ${err instanceof Error ? err.message : String(err)}`,
        defaultModels: GROUPED_DEFAULT_AGY_MODELS,
      };
    }
  }

  private async spawnAndInitWorker(opts: {
    key: string;
    cliPath: string;
    cwd: string;
    pluginsFingerprint: string;
  }): Promise<WorkerInstance> {
    const child = spawn(
      opts.cliPath,
      ['acp', '--stdio', '--include-default-customizations=false'],
      {
        cwd: opts.cwd,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    const worker: WorkerInstance = {
      key: opts.key,
      child,
      cliPath: opts.cliPath,
      cwd: opts.cwd,
      pluginsFingerprint: opts.pluginsFingerprint,
      sessionId: null,
      nextRpcId: 1,
      lineBuffer: '',
      pendingRpcs: new Map(),
      activeCtx: null,
      activeToolCalls: new Map(),
      accumulatedText: '',
      closed: false,
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.handleStdoutChunk(worker, chunk);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', () => {
      // Suppress noisy stderr unless process crashes unexpectedly
    });

    child.on('exit', (code, signal) => {
      worker.closed = true;
      const err = new Error(
        `agy acp 进程已退出 (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
      );
      for (const pending of worker.pendingRpcs.values()) {
        pending.reject(err);
      }
      worker.pendingRpcs.clear();
    });

    child.on('error', (err) => {
      worker.closed = true;
      for (const pending of worker.pendingRpcs.values()) {
        pending.reject(err);
      }
      worker.pendingRpcs.clear();
    });

    await this.rpc(worker, 'initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
      },
      clientInfo: { name: 'weagent', version: '0.1.0' },
    });

    return worker;
  }

  private handleStdoutChunk(worker: WorkerInstance, chunk: string): void {
    worker.lineBuffer += chunk;
    let newlineIdx: number;
    while ((newlineIdx = worker.lineBuffer.indexOf('\n')) !== -1) {
      const line = worker.lineBuffer.slice(0, newlineIdx).trim();
      worker.lineBuffer = worker.lineBuffer.slice(newlineIdx + 1);
      if (!line) continue;

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (typeof msg.id === 'number' && !msg.method) {
        // JSON-RPC response to our request
        const resp = msg as unknown as JsonRpcResponse;
        const pending = worker.pendingRpcs.get(resp.id);
        if (pending) {
          worker.pendingRpcs.delete(resp.id);
          if (resp.error) {
            pending.reject(new Error(resp.error.message));
          } else {
            pending.resolve(resp.result);
          }
        }
      } else if (typeof msg.id === 'number' && typeof msg.method === 'string') {
        // Server-initiated RPC request (e.g., session/request_permission)
        void this.handleServerRequest(
          worker,
          msg.id,
          msg.method,
          (msg.params || {}) as Record<string, unknown>,
        );
      } else if (typeof msg.method === 'string') {
        // Notification
        this.handleNotification(
          worker,
          msg as unknown as JsonRpcNotification,
        );
      }
    }
  }

  private handleNotification(
    worker: WorkerInstance,
    notif: JsonRpcNotification,
  ): void {
    const ctx = worker.activeCtx;
    if (!ctx) return;

    if (notif.method !== 'session/update') return;
    const update = notif.params?.update as Record<string, unknown> | undefined;
    if (!update) return;

    const kind = String(update.sessionUpdate || '');

    if (kind === 'agent_message_chunk') {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type === 'text' && typeof content.text === 'string') {
        worker.accumulatedText += content.text;
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: content.text,
        });
      }
    } else if (kind === 'agent_thought_chunk') {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type === 'text' && typeof content.text === 'string') {
        ctx.emit({
          type: 'thinking_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: content.text,
        });
      }
    } else if (kind === 'tool_call') {
      const toolCallId = String(update.toolCallId || '');
      if (!toolCallId) return;
      const locations = Array.isArray(update.locations)
        ? update.locations.map((l) =>
            typeof l === 'string' ? l : String((l as { path?: string }).path || ''),
          ).filter(Boolean)
        : undefined;

      const block: ToolCallBlock = {
        type: 'tool_call',
        toolCallId,
        title: String(update.title || update.kind || '工具调用'),
        kind: String(update.kind || 'tool'),
        status: mapToolStatus(update.status),
        input: update.rawInput,
        locations,
      };
      worker.activeToolCalls.set(toolCallId, block);
      ctx.emit({
        type: 'tool_call_start',
        runId: ctx.runId,
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfile.id,
        messageId: ctx.messageId,
        toolCall: block,
      });
    } else if (kind === 'tool_call_update') {
      const toolCallId = String(update.toolCallId || '');
      if (!toolCallId) return;
      const status = mapToolStatus(update.status);
      const locations = Array.isArray(update.locations)
        ? update.locations.map((l) =>
            typeof l === 'string' ? l : String((l as { path?: string }).path || ''),
          ).filter(Boolean)
        : undefined;
      const output = update.rawOutput ?? update.content;

      if (status === 'completed' || status === 'failed') {
        ctx.emit({
          type: 'tool_call_end',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          toolCallId,
          status,
          output,
          locations,
        });
      } else {
        ctx.emit({
          type: 'tool_call_update',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          toolCallId,
          status,
          title: typeof update.title === 'string' ? update.title : undefined,
          output,
          locations,
        });
      }
    }
  }

  private async handleServerRequest(
    worker: WorkerInstance,
    reqId: number,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    if (method !== 'session/request_permission') {
      this.sendResponse(worker, reqId, undefined, {
        code: -32601,
        message: `Method not implemented: ${method}`,
      });
      return;
    }

    const ctx = worker.activeCtx;
    const options = (Array.isArray(params.options)
      ? params.options
      : []) as AcpPermissionOption[];
    const toolCall = (params.toolCall || {}) as {
      toolCallId?: string;
      title?: string;
      kind?: string;
      rawInput?: unknown;
    };

    const allowOptionId = pickOptionId(options, ['allow_once', 'allow_always']);
    const rejectOptionId = pickOptionId(options, ['reject_once', 'reject_always']);

    if (!ctx || ctx.signal.aborted) {
      this.sendResponse(worker, reqId, {
        outcome: { outcome: 'cancelled' },
      });
      return;
    }

    const tier = ctx.effectiveTier;
    const title = toolCall.title || '执行敏感操作';
    const kind = toolCall.kind || 'execute';
    const risk = classifyToolCallRisk(kind, title, toolCall.rawInput);

    let decision: 'approved' | 'rejected' = 'approved';

    if (isWeAgentHubToolCall(kind, title)) {
      decision = 'approved';
    } else if (tier === 'full_auto') {
      decision = 'approved';
    } else if (tier === 'read_only') {
      decision = risk.isMutating ? 'rejected' : 'approved';
    } else if (tier === 'ask_high_risk') {
      if (risk.riskLevel === 'high') {
        decision = await ctx.requestApproval({
          toolCallId: toolCall.toolCallId,
          title,
          kind,
          riskLevel: risk.riskLevel,
          reason: risk.reason,
          input: toolCall.rawInput,
        });
      } else {
        decision = 'approved';
      }
    } else if (tier === 'ask_all_writes') {
      if (risk.isMutating) {
        decision = await ctx.requestApproval({
          toolCallId: toolCall.toolCallId,
          title,
          kind,
          riskLevel: risk.riskLevel,
          reason: risk.reason,
          input: toolCall.rawInput,
        });
      } else {
        decision = 'approved';
      }
    }

    if (ctx.signal.aborted) {
      this.sendResponse(worker, reqId, {
        outcome: { outcome: 'cancelled' },
      });
      return;
    }

    const chosenId =
      decision === 'approved' ? allowOptionId : rejectOptionId;
    if (chosenId) {
      this.sendResponse(worker, reqId, {
        outcome: { outcome: 'selected', optionId: chosenId },
      });
    } else {
      this.sendResponse(worker, reqId, {
        outcome: { outcome: 'cancelled' },
      });
    }
  }

  private rpc(
    worker: WorkerInstance,
    method: string,
    params?: unknown,
  ): Promise<unknown> {
    if (worker.closed) {
      return Promise.reject(new Error('agy acp worker already closed'));
    }
    const id = worker.nextRpcId++;
    const payload: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      params,
    };
    return new Promise((resolve, reject) => {
      worker.pendingRpcs.set(id, { resolve, reject });
      try {
        worker.child.stdin.write(JSON.stringify(payload) + '\n');
      } catch (err) {
        worker.pendingRpcs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private sendNotification(
    worker: WorkerInstance,
    method: string,
    params?: unknown,
  ): void {
    if (worker.closed) return;
    worker.child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n',
    );
  }

  private sendResponse(
    worker: WorkerInstance,
    id: number,
    result?: unknown,
    error?: { code: number; message: string },
  ): void {
    if (worker.closed) return;
    const payload = error
      ? { jsonrpc: '2.0', id, error }
      : { jsonrpc: '2.0', id, result };
    worker.child.stdin.write(JSON.stringify(payload) + '\n');
  }

  private async terminateWorker(worker: WorkerInstance): Promise<void> {
    if (worker.closed) return;
    worker.closed = true;
    const pid = worker.child.pid;
    if (pid) {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        try {
          worker.child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 1200);
        worker.child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}
