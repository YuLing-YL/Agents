import crypto from 'node:crypto';
import type { ExternalHandoffCardBlock, UnifiedEvent } from '@weagent/shared';
import type { ExternalHandoffRequestInput } from '@weagent/adapters';

interface PendingExternalHandoff {
  handoffId: string;
  runId: string;
  chatId: string;
  agentProfileId: string;
  messageId: string;
  appName: string;
  appPath?: string;
  promptText: string;
  resolve: (res: { action: 'complete' | 'cancel'; replyText?: string }) => void;
}

export class ExternalHandoffGate {
  private readonly pending = new Map<string, PendingExternalHandoff>();

  requestExternalHandoff(params: {
    runId: string;
    chatId: string;
    agentProfileId: string;
    messageId: string;
    req: ExternalHandoffRequestInput;
    onCreated: (block: ExternalHandoffCardBlock) => void;
    emit: (event: UnifiedEvent) => void;
  }): Promise<{ action: 'complete' | 'cancel'; replyText?: string }> {
    const handoffId = `ehf_${crypto.randomUUID().slice(0, 10)}`;
    const card: ExternalHandoffCardBlock = {
      type: 'external_handoff_card',
      handoffId,
      appName: params.req.appName,
      appPath: params.req.appPath,
      promptText: params.req.promptText,
      status: 'waiting_reply',
    };

    params.onCreated(card);
    params.emit({
      type: 'external_handoff_required',
      runId: params.runId,
      chatId: params.chatId,
      agentProfileId: params.agentProfileId,
      messageId: params.messageId,
      handoff: card,
    });

    return new Promise((resolve) => {
      this.pending.set(handoffId, {
        handoffId,
        runId: params.runId,
        chatId: params.chatId,
        agentProfileId: params.agentProfileId,
        messageId: params.messageId,
        appName: params.req.appName,
        appPath: params.req.appPath,
        promptText: params.req.promptText,
        resolve,
      });
    });
  }

  getPendingPrompt(
    handoffId: string,
  ): { appName: string; appPath?: string; promptText: string } | null {
    const entry = this.pending.get(handoffId);
    if (!entry) return null;
    return {
      appName: entry.appName,
      appPath: entry.appPath,
      promptText: entry.promptText,
    };
  }

  resolveExternalHandoff(
    handoffId: string,
    resolution: { action: 'complete' | 'cancel'; replyText?: string },
  ): {
    found: boolean;
    entry?: Omit<PendingExternalHandoff, 'resolve'>;
  } {
    const entry = this.pending.get(handoffId);
    if (!entry) return { found: false };
    this.pending.delete(handoffId);
    entry.resolve(resolution);
    return {
      found: true,
      entry: {
        handoffId: entry.handoffId,
        runId: entry.runId,
        chatId: entry.chatId,
        agentProfileId: entry.agentProfileId,
        messageId: entry.messageId,
        appName: entry.appName,
        appPath: entry.appPath,
        promptText: entry.promptText,
      },
    };
  }

  abortByRunId(runId: string): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.runId === runId) {
        this.pending.delete(id);
        entry.resolve({ action: 'cancel' });
      }
    }
  }
}
