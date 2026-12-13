import crypto from 'node:crypto';
import type { ApprovalCardBlock, UnifiedEvent } from '@weagent/shared';
import type { ApprovalRequestInput } from '@weagent/adapters';

const DEFAULT_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

export function resolveApprovalTimeoutMs(overrideMs?: number): number {
  if (overrideMs !== undefined && Number.isFinite(overrideMs) && overrideMs > 0) {
    return overrideMs;
  }
  const envVal = Number(process.env.WEAGENT_APPROVAL_TIMEOUT_MS);
  if (Number.isFinite(envVal) && envVal > 0) {
    return envVal;
  }
  return DEFAULT_APPROVAL_TIMEOUT_MS;
}

export interface PendingApprovalMeta {
  approvalId: string;
  runId: string;
  chatId: string;
  agentProfileId: string;
  messageId: string;
  kind: string;
  title: string;
  pluginId?: string;
}

interface PendingEntry extends PendingApprovalMeta {
  timer: NodeJS.Timeout;
  resolve: (decision: 'approved' | 'rejected') => void;
}

export class ApprovalGate {
  private readonly pending = new Map<string, PendingEntry>();

  requestApproval(
    params: {
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      req: ApprovalRequestInput;
      timeoutMs?: number;
      onCreated: (block: ApprovalCardBlock) => void;
      onTimeout?: (meta: PendingApprovalMeta) => void;
      emit: (event: UnifiedEvent) => void;
    },
  ): Promise<'approved' | 'rejected'> {
    const approvalId = `apr_${crypto.randomUUID().slice(0, 10)}`;
    const now = Date.now();
    const timeoutMs = resolveApprovalTimeoutMs(params.timeoutMs);
    const expiresAt = now + timeoutMs;
    const rawInput = params.req.input as { pluginId?: unknown } | undefined;
    const pluginId =
      rawInput && typeof rawInput === 'object' && typeof rawInput.pluginId === 'string'
        ? rawInput.pluginId
        : undefined;

    const card: ApprovalCardBlock = {
      type: 'approval_card',
      approvalId,
      toolCallId: params.req.toolCallId,
      title: params.req.title,
      kind: params.req.kind,
      riskLevel: params.req.riskLevel,
      reason: params.req.reason,
      input: params.req.input,
      status: 'pending',
      createdAt: now,
      expiresAt,
    };

    params.onCreated(card);
    params.emit({
      type: 'approval_required',
      runId: params.runId,
      chatId: params.chatId,
      agentProfileId: params.agentProfileId,
      messageId: params.messageId,
      approval: card,
    });

    return new Promise<'approved' | 'rejected'>((resolve) => {
      const meta: PendingApprovalMeta = {
        approvalId,
        runId: params.runId,
        chatId: params.chatId,
        agentProfileId: params.agentProfileId,
        messageId: params.messageId,
        kind: params.req.kind,
        title: params.req.title,
        pluginId,
      };
      const timer = setTimeout(() => {
        if (!this.pending.delete(approvalId)) return;
        params.onTimeout?.(meta);
        resolve('rejected');
      }, timeoutMs);
      timer.unref();

      this.pending.set(approvalId, {
        ...meta,
        timer,
        resolve,
      });
    });
  }

  resolveApproval(
    approvalId: string,
    decision: 'approved' | 'rejected',
  ): {
    found: boolean;
    entry?: PendingApprovalMeta;
  } {
    const entry = this.pending.get(approvalId);
    if (!entry) {
      return { found: false };
    }
    this.pending.delete(approvalId);
    clearTimeout(entry.timer);
    entry.resolve(decision);
    return {
      found: true,
      entry: {
        approvalId: entry.approvalId,
        runId: entry.runId,
        chatId: entry.chatId,
        agentProfileId: entry.agentProfileId,
        messageId: entry.messageId,
        kind: entry.kind,
        title: entry.title,
        pluginId: entry.pluginId,
      },
    };
  }

  abortByRunId(runId: string): string[] {
    const abortedIds: string[] = [];
    for (const [id, entry] of this.pending.entries()) {
      if (entry.runId === runId) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        abortedIds.push(id);
        entry.resolve('rejected');
      }
    }
    return abortedIds;
  }
}
