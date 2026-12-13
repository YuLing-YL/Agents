import crypto from 'node:crypto';
import type { ApprovalCardBlock, UnifiedEvent } from '@weagent/shared';
import type { ApprovalRequestInput } from '@weagent/adapters';

interface PendingEntry {
  approvalId: string;
  runId: string;
  chatId: string;
  agentProfileId: string;
  messageId: string;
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
      onCreated: (block: ApprovalCardBlock) => void;
      emit: (event: UnifiedEvent) => void;
    },
  ): Promise<'approved' | 'rejected'> {
    const approvalId = `apr_${crypto.randomUUID().slice(0, 10)}`;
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
      this.pending.set(approvalId, {
        approvalId,
        runId: params.runId,
        chatId: params.chatId,
        agentProfileId: params.agentProfileId,
        messageId: params.messageId,
        resolve,
      });
    });
  }

  resolveApproval(
    approvalId: string,
    decision: 'approved' | 'rejected',
  ): {
    found: boolean;
    entry?: Omit<PendingEntry, 'resolve'>;
  } {
    const entry = this.pending.get(approvalId);
    if (!entry) {
      return { found: false };
    }
    this.pending.delete(approvalId);
    entry.resolve(decision);
    return {
      found: true,
      entry: {
        approvalId: entry.approvalId,
        runId: entry.runId,
        chatId: entry.chatId,
        agentProfileId: entry.agentProfileId,
        messageId: entry.messageId,
      },
    };
  }

  abortByRunId(runId: string): string[] {
    const abortedIds: string[] = [];
    for (const [id, entry] of this.pending.entries()) {
      if (entry.runId === runId) {
        this.pending.delete(id);
        abortedIds.push(id);
        entry.resolve('rejected');
      }
    }
    return abortedIds;
  }
}
