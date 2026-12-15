import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  classifyToolCallRisk,
  type ResolvedMcpServer,
  type ToolCallBlock,
} from '@weagent/shared';
import type { AdapterRunContext, AdapterTurnResult } from './base.js';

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
  optionId?: string;
  id?: string;
  name?: string;
  kind?: string;
}

export interface AcpWorkerInstance {
  key: string;
  child: ChildProcessWithoutNullStreams;
  command: string;
  argsKey: string;
  cwd: string;
  pluginsFingerprint: string;
  configSignature: string;
  sessionId: string | null;
  nextRpcId: number;
  lineBuffer: string;
  stderrTail: string;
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
  hadActivity: boolean;
  onActivity: (() => void) | null;
  awaitingApprovalCount: number;
  closed: boolean;
}

export interface AcpTurnOptions {
  command: string;
  prefixArgs?: string[];
  spawnArgs: string[];
  env?: NodeJS.ProcessEnv;
  configSignature?: string;
  mcpServers: ResolvedMcpServer[];
  sessionNewMeta?: Record<string, unknown>;
  modelId?: string;
  modeId?: string;
  buildPromptText: (isNewSession: boolean) => string;
  firstEventTimeoutMs?: number;
  onTimeoutBeforeRetry?: () => Promise<void>;
  mapError?: (err: Error) => Error;
  clientName?: string;
  clientVersion?: string;
}

export function isWeAgentHubToolCall(kind: string, title: string): boolean {
  return /agent[-_]hub|\b(list_available_plugins|mount_plugin|call_mounted_mcp_tool|list_chat_members|list_project_artifacts|read_artifact|handoff_task|post_message)\b/i.test(
    `${kind} ${title}`,
  );
}

export function formatAcpMcpServers(servers: ResolvedMcpServer[]): unknown[] {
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

function mapToolStatus(status: unknown): ToolCallBlock['status'] {
  const s = String(status || '').toLowerCase();
  if (s === 'completed' || s === 'done' || s === 'succeeded') return 'completed';
  if (s === 'failed' || s === 'error' || s === 'cancelled') return 'failed';
  if (s === 'in_progress' || s === 'running') return 'running';
  return 'pending';
}

export function pickAcpPermissionOptionId(
  options: AcpPermissionOption[],
  preferredKinds: string[],
): string | null {
  for (const kind of preferredKinds) {
    const found = options.find((o) => o.kind === kind);
    const optId = found?.optionId ?? found?.id;
    if (optId) return optId;
  }

  const isAllow = preferredKinds.some((k) => k.startsWith('allow'));
  const pattern = isAllow
    ? /allow|approve|accept|confirm|yes/i
    : /reject|deny|decline|cancel|no/i;
  for (const opt of options) {
    const hay = `${opt.kind || ''} ${opt.optionId || ''} ${opt.id || ''} ${opt.name || ''}`;
    if (pattern.test(hay)) {
      const optId = opt.optionId ?? opt.id;
      if (optId) return optId;
    }
  }
  return null;
}

function extractTextFromUpdateContent(raw: unknown): string {
  if (!raw) return '';
  if (Array.isArray(raw)) {
    return raw
      .map((item) => extractTextFromUpdateContent(item))
      .join('');
  }
  if (typeof raw === 'object') {
    const obj = raw as { type?: string; text?: string };
    if (obj.type === 'text' && typeof obj.text === 'string') {
      return obj.text;
    }
  }
  return '';
}

export class AcpWorkerPool {
  private readonly workers = new Map<string, AcpWorkerInstance>();
  private readonly runToWorkerKey = new Map<string, string>();
  private readonly providerLabel: string;

  constructor(providerLabel: string) {
    this.providerLabel = providerLabel;
  }

  async runTurn(
    ctx: AdapterRunContext,
    opts: AcpTurnOptions,
  ): Promise<AdapterTurnResult> {
    const key = `${ctx.chatId}:${ctx.agentProfile.id}`;
    const fullArgs = [...(opts.prefixArgs || []), ...opts.spawnArgs];
    const argsKey = JSON.stringify(fullArgs);
    const configSignature = opts.configSignature || '';

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let worker = this.workers.get(key);
      if (
        worker &&
        (worker.closed ||
          worker.cwd !== ctx.cwd ||
          worker.pluginsFingerprint !== ctx.resolvedPlugins.fingerprint ||
          worker.command !== opts.command ||
          worker.argsKey !== argsKey ||
          worker.configSignature !== configSignature)
      ) {
        await this.terminateWorker(worker);
        this.workers.delete(key);
        worker = undefined;
      }

      if (!worker) {
        worker = await this.spawnAndInitWorker({
          key,
          command: opts.command,
          args: fullArgs,
          argsKey,
          cwd: ctx.cwd,
          env: opts.env,
          pluginsFingerprint: ctx.resolvedPlugins.fingerprint,
          configSignature,
          clientName: opts.clientName || 'weagent',
          clientVersion: opts.clientVersion || '0.1.0',
        });
        this.workers.set(key, worker);
      }

      const mcpServers = formatAcpMcpServers(opts.mcpServers);
      let isNewSession = false;

      if (!worker.sessionId) {
        let boundId: string | null = null;
        if (ctx.externalSessionId && attempt === 0) {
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
          isNewSession = true;
          const res = (await this.rpc(worker, 'session/new', {
            cwd: ctx.cwd,
            mcpServers,
            ...(opts.sessionNewMeta ? { _meta: opts.sessionNewMeta } : {}),
          })) as { sessionId?: string };

          if (!res?.sessionId) {
            throw new Error(
              `${this.providerLabel} ACP session/new 未返回 sessionId`,
            );
          }
          boundId = res.sessionId;
        }

        worker.sessionId = boundId;
        if (boundId !== ctx.externalSessionId) {
          ctx.emit({
            type: 'session_bound',
            runId: ctx.runId,
            chatId: ctx.chatId,
            agentProfileId: ctx.agentProfile.id,
            externalSessionId: boundId,
          });
        }
      }

      if (opts.modelId) {
        try {
          await this.rpc(worker, 'session/set_model', {
            sessionId: worker.sessionId,
            modelId: opts.modelId,
          });
        } catch {
          // Ignore if CLI does not support dynamic set_model
        }
      }

      if (opts.modeId) {
        try {
          await this.rpc(worker, 'session/set_mode', {
            sessionId: worker.sessionId,
            modeId: opts.modeId,
          });
        } catch {
          // Ignore if mode setting unsupported
        }
      }

      worker.activeCtx = ctx;
      worker.activeToolCalls.clear();
      worker.accumulatedText = '';
      worker.hadActivity = false;
      worker.awaitingApprovalCount = 0;
      this.runToWorkerKey.set(ctx.runId, key);

      let timedOutWaitingForFirstEvent = false;
      let firstEventTimer: ReturnType<typeof setTimeout> | null = null;

      const clearFirstEventTimer = () => {
        if (firstEventTimer !== null) {
          clearTimeout(firstEventTimer);
          firstEventTimer = null;
        }
      };

      const startWatchdog = () => {
        if (
          !opts.firstEventTimeoutMs ||
          opts.firstEventTimeoutMs <= 0 ||
          worker?.hadActivity ||
          worker?.awaitingApprovalCount > 0 ||
          ctx.signal.aborted
        ) {
          return;
        }
        clearFirstEventTimer();
        firstEventTimer = setTimeout(() => {
          if (
            worker &&
            !worker.hadActivity &&
            worker.awaitingApprovalCount === 0 &&
            !ctx.signal.aborted
          ) {
            timedOutWaitingForFirstEvent = true;
            void this.terminateWorker(worker);
            this.workers.delete(key);
          }
        }, opts.firstEventTimeoutMs);
        firstEventTimer.unref?.();
      };

      worker.onActivity = () => {
        clearFirstEventTimer();
      };
      startWatchdog();

      const onAbort = () => {
        clearFirstEventTimer();
        void this.abort(ctx.runId);
      };
      ctx.signal.addEventListener('abort', onAbort, { once: true });

      try {
        const promptText = opts.buildPromptText(isNewSession);
        const promptResult = (await this.rpc(worker, 'session/prompt', {
          sessionId: worker.sessionId,
          prompt: [{ type: 'text', text: promptText }],
        })) as { stopReason?: string };

        const aborted =
          ctx.signal.aborted || promptResult?.stopReason === 'cancelled';

        return {
          externalSessionId: worker.sessionId,
          finalText: worker.accumulatedText,
          aborted,
        };
      } catch (err) {
        if (ctx.signal.aborted) {
          return {
            externalSessionId: worker.sessionId,
            finalText: worker.accumulatedText,
            aborted: true,
          };
        }
        if (timedOutWaitingForFirstEvent) {
          if (attempt === 0) {
            await opts.onTimeoutBeforeRetry?.();
            continue;
          }
          throw new Error(
            `${this.providerLabel} ACP 长时间无响应（已自动重启并重试一次仍超时），请检查网络或账号状态后重试。`,
          );
        }
        const errorObj = err instanceof Error ? err : new Error(String(err));
        throw opts.mapError ? opts.mapError(errorObj) : errorObj;
      } finally {
        clearFirstEventTimer();
        worker.onActivity = null;
        ctx.signal.removeEventListener('abort', onAbort);
        this.runToWorkerKey.delete(ctx.runId);
        if (worker.activeCtx === ctx) {
          worker.activeCtx = null;
        }
      }
    }

    throw new Error(`${this.providerLabel} ACP 执行失败`);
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

  private async spawnAndInitWorker(opts: {
    key: string;
    command: string;
    args: string[];
    argsKey: string;
    cwd: string;
    env?: NodeJS.ProcessEnv;
    pluginsFingerprint: string;
    configSignature: string;
    clientName: string;
    clientVersion: string;
  }): Promise<AcpWorkerInstance> {
    const child = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      env: opts.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const worker: AcpWorkerInstance = {
      key: opts.key,
      child,
      command: opts.command,
      argsKey: opts.argsKey,
      cwd: opts.cwd,
      pluginsFingerprint: opts.pluginsFingerprint,
      configSignature: opts.configSignature,
      sessionId: null,
      nextRpcId: 1,
      lineBuffer: '',
      stderrTail: '',
      pendingRpcs: new Map(),
      activeCtx: null,
      activeToolCalls: new Map(),
      accumulatedText: '',
      hadActivity: false,
      onActivity: null,
      awaitingApprovalCount: 0,
      closed: false,
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.handleStdoutChunk(worker, chunk);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      worker.stderrTail = (worker.stderrTail + chunk).slice(-4096);
    });

    child.on('exit', (code, signal) => {
      worker.closed = true;
      const tail = worker.stderrTail.trim();
      const err = new Error(
        `${this.providerLabel} acp 进程已退出 (code=${code ?? 'null'}, signal=${signal ?? 'null'})${tail ? `: ${tail}` : ''}`,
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

    try {
      await this.rpc(worker, 'initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
        },
        clientInfo: { name: opts.clientName, version: opts.clientVersion },
      });
    } catch (err) {
      await this.terminateWorker(worker);
      throw err;
    }

    return worker;
  }

  private handleStdoutChunk(worker: AcpWorkerInstance, chunk: string): void {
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

      if (
        (typeof msg.id === 'number' || typeof msg.id === 'string') &&
        !msg.method
      ) {
        const respId = Number(msg.id);
        const resp = msg as unknown as JsonRpcResponse;
        const pending = worker.pendingRpcs.get(respId);
        if (pending) {
          worker.pendingRpcs.delete(respId);
          if (resp.error) {
            pending.reject(new Error(resp.error.message));
          } else {
            pending.resolve(resp.result);
          }
        }
      } else if (
        (typeof msg.id === 'number' || typeof msg.id === 'string') &&
        typeof msg.method === 'string'
      ) {
        void this.handleServerRequest(
          worker,
          msg.id,
          msg.method,
          (msg.params || {}) as Record<string, unknown>,
        );
      } else if (typeof msg.method === 'string') {
        this.handleNotification(
          worker,
          msg as unknown as JsonRpcNotification,
        );
      }
    }
  }

  private markActivity(worker: AcpWorkerInstance): void {
    if (!worker.hadActivity) {
      worker.hadActivity = true;
      worker.onActivity?.();
    }
  }

  private handleNotification(
    worker: AcpWorkerInstance,
    notif: JsonRpcNotification,
  ): void {
    const ctx = worker.activeCtx;
    if (!ctx) return;

    if (notif.method !== 'session/update') return;
    const update = notif.params?.update as Record<string, unknown> | undefined;
    if (!update) return;

    const kind = String(update.sessionUpdate || '');

    if (kind === 'agent_message_chunk') {
      const text = extractTextFromUpdateContent(update.content);
      if (text) {
        this.markActivity(worker);
        worker.accumulatedText += text;
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: text,
        });
      }
    } else if (kind === 'agent_thought_chunk') {
      const text = extractTextFromUpdateContent(update.content);
      if (text) {
        this.markActivity(worker);
        ctx.emit({
          type: 'thinking_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: text,
        });
      }
    } else if (kind === 'tool_call') {
      const toolCallId = String(update.toolCallId || '');
      if (!toolCallId) return;
      this.markActivity(worker);
      const locations = Array.isArray(update.locations)
        ? update.locations
            .map((l) =>
              typeof l === 'string'
                ? l
                : String((l as { path?: string }).path || ''),
            )
            .filter(Boolean)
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
      this.markActivity(worker);
      const status = mapToolStatus(update.status);
      const locations = Array.isArray(update.locations)
        ? update.locations
            .map((l) =>
              typeof l === 'string'
                ? l
                : String((l as { path?: string }).path || ''),
            )
            .filter(Boolean)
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
    worker: AcpWorkerInstance,
    reqId: number | string,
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

    const allowOptionId = pickAcpPermissionOptionId(options, [
      'allow_once',
      'allow_always',
    ]);
    const rejectOptionId = pickAcpPermissionOptionId(options, [
      'reject_once',
      'reject_always',
    ]);

    if (!ctx || ctx.signal.aborted) {
      this.sendResponse(worker, reqId, {
        outcome: { outcome: 'cancelled' },
      });
      return;
    }

    this.markActivity(worker);

    const tier = ctx.effectiveTier;
    const title = toolCall.title || '执行敏感操作';
    const kind = toolCall.kind || 'execute';
    const risk = classifyToolCallRisk(kind, title, toolCall.rawInput);

    let decision: 'approved' | 'rejected' = 'approved';

    const requestUserApproval = async () => {
      worker.awaitingApprovalCount += 1;
      try {
        return await ctx.requestApproval({
          toolCallId: toolCall.toolCallId,
          title,
          kind,
          riskLevel: risk.riskLevel,
          reason: risk.reason,
          input: toolCall.rawInput,
        });
      } finally {
        worker.awaitingApprovalCount = Math.max(
          0,
          worker.awaitingApprovalCount - 1,
        );
      }
    };

    if (isWeAgentHubToolCall(kind, title)) {
      decision = 'approved';
    } else if (tier === 'full_auto') {
      decision = 'approved';
    } else if (tier === 'read_only') {
      decision = risk.isMutating ? 'rejected' : 'approved';
    } else if (tier === 'ask_high_risk') {
      if (risk.riskLevel === 'high') {
        decision = await requestUserApproval();
      } else {
        decision = 'approved';
      }
    } else if (tier === 'ask_all_writes') {
      if (risk.isMutating) {
        decision = await requestUserApproval();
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
    worker: AcpWorkerInstance,
    method: string,
    params?: unknown,
  ): Promise<unknown> {
    if (worker.closed) {
      return Promise.reject(
        new Error(`${this.providerLabel} acp worker already closed`),
      );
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
    worker: AcpWorkerInstance,
    method: string,
    params?: unknown,
  ): void {
    if (worker.closed) return;
    worker.child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n',
    );
  }

  private sendResponse(
    worker: AcpWorkerInstance,
    id: number | string,
    result?: unknown,
    error?: { code: number; message: string },
  ): void {
    if (worker.closed) return;
    const payload = error
      ? { jsonrpc: '2.0', id, error }
      : { jsonrpc: '2.0', id, result };
    worker.child.stdin.write(JSON.stringify(payload) + '\n');
  }

  private async terminateWorker(worker: AcpWorkerInstance): Promise<void> {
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
