import type {
  HandoffCardBlock,
  HandoffStatus,
  UnifiedEvent,
} from '@weagent/shared';
import type { HandoffsRepository, MessagesRepository } from '@weagent/storage';

interface PendingHandoffEntry {
  handoffId: string;
  runId: string;
  pipelineId?: string;
  chatId: string;
  fromAgentId: string;
  messageId: string;
  resolve: (decision: {
    action: 'approved' | 'rejected';
    editedPrompt?: string;
  }) => void;
}

export class HandoffGate {
  private readonly pending = new Map<string, PendingHandoffEntry>();

  createAndAwaitHandoff(params: {
    runId: string;
    pipelineId?: string;
    chatId: string;
    fromAgentId: string;
    fromAgentName: string;
    toAgentId: string;
    toAgentName: string;
    messageId: string;
    hopIndex: number;
    summary: string;
    nextPrompt: string;
    artifactIds: string[];
    requiresApproval: boolean;
    handoffsRepo: HandoffsRepository;
    messagesRepo: MessagesRepository;
    emit: (event: UnifiedEvent) => void;
  }): {
    handoffId: string;
    card: HandoffCardBlock;
    decisionPromise?: Promise<{
      action: 'approved' | 'rejected';
      editedPrompt?: string;
    }>;
  } {
    const initialStatus: HandoffStatus = params.requiresApproval
      ? 'pending_approval'
      : 'running';

    const record = params.handoffsRepo.create({
      runId: params.runId,
      sourceChatId: params.chatId,
      targetChatId: params.chatId,
      fromAgentId: params.fromAgentId,
      toAgentId: params.toAgentId,
      hopIndex: params.hopIndex,
      summary: params.summary,
      prompt: params.nextPrompt,
      artifactIds: params.artifactIds,
      status: initialStatus,
    });

    const card: HandoffCardBlock = {
      type: 'handoff_card',
      handoffId: record.id,
      fromAgentId: params.fromAgentId,
      toAgentId: params.toAgentId,
      fromAgentName: params.fromAgentName,
      toAgentName: params.toAgentName,
      summary: params.summary,
      nextPrompt: params.nextPrompt,
      artifactIds: params.artifactIds,
      hopIndex: params.hopIndex,
      status: initialStatus,
    };

    const msg = params.messagesRepo.getById(params.messageId);
    if (msg) {
      params.messagesRepo.updateBlocksAndStatus(msg.id, [...msg.blocks, card]);
    }

    params.emit({
      type: 'handoff_created',
      runId: params.runId,
      chatId: params.chatId,
      agentProfileId: params.fromAgentId,
      messageId: params.messageId,
      handoff: card,
    });

    if (!params.requiresApproval) {
      return { handoffId: record.id, card };
    }

    const decisionPromise = new Promise<{
      action: 'approved' | 'rejected';
      editedPrompt?: string;
    }>((resolve) => {
      this.pending.set(record.id, {
        handoffId: record.id,
        runId: params.runId,
        pipelineId: params.pipelineId,
        chatId: params.chatId,
        fromAgentId: params.fromAgentId,
        messageId: params.messageId,
        resolve,
      });
    });

    return { handoffId: record.id, card, decisionPromise };
  }

  resolveHandoff(
    handoffId: string,
    decision: 'approved' | 'rejected',
    editedPrompt?: string,
  ): {
    found: boolean;
    entry?: Omit<PendingHandoffEntry, 'resolve'>;
  } {
    const entry = this.pending.get(handoffId);
    if (!entry) return { found: false };
    this.pending.delete(handoffId);
    entry.resolve({ action: decision, editedPrompt });
    return {
      found: true,
      entry: {
        handoffId: entry.handoffId,
        runId: entry.runId,
        pipelineId: entry.pipelineId,
        chatId: entry.chatId,
        fromAgentId: entry.fromAgentId,
        messageId: entry.messageId,
      },
    };
  }

  abortByRunId(runId: string): string[] {
    const aborted: string[] = [];
    for (const [id, entry] of this.pending.entries()) {
      if (entry.runId === runId) {
        this.pending.delete(id);
        aborted.push(id);
        entry.resolve({ action: 'rejected' });
      }
    }
    return aborted;
  }

  abortByPipelineId(pipelineId: string): Array<Omit<PendingHandoffEntry, 'resolve'>> {
    const aborted: Array<Omit<PendingHandoffEntry, 'resolve'>> = [];
    for (const [id, entry] of this.pending.entries()) {
      if (entry.pipelineId === pipelineId) {
        this.pending.delete(id);
        aborted.push({
          handoffId: entry.handoffId,
          runId: entry.runId,
          pipelineId: entry.pipelineId,
          chatId: entry.chatId,
          fromAgentId: entry.fromAgentId,
          messageId: entry.messageId,
        });
        entry.resolve({ action: 'rejected' });
      }
    }
    return aborted;
  }

  abortByChatId(chatId: string): Array<Omit<PendingHandoffEntry, 'resolve'>> {
    const aborted: Array<Omit<PendingHandoffEntry, 'resolve'>> = [];
    for (const [id, entry] of this.pending.entries()) {
      if (entry.chatId === chatId) {
        this.pending.delete(id);
        aborted.push({
          handoffId: entry.handoffId,
          runId: entry.runId,
          pipelineId: entry.pipelineId,
          chatId: entry.chatId,
          fromAgentId: entry.fromAgentId,
          messageId: entry.messageId,
        });
        entry.resolve({ action: 'rejected' });
      }
    }
    return aborted;
  }

  abortAll(): Array<Omit<PendingHandoffEntry, 'resolve'>> {
    const aborted: Array<Omit<PendingHandoffEntry, 'resolve'>> = [];
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      aborted.push({
        handoffId: entry.handoffId,
        runId: entry.runId,
        pipelineId: entry.pipelineId,
        chatId: entry.chatId,
        fromAgentId: entry.fromAgentId,
        messageId: entry.messageId,
      });
      entry.resolve({ action: 'rejected' });
    }
    return aborted;
  }
}
