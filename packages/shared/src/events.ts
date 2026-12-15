import type {
  ApprovalCardBlock,
  ApprovalStatus,
  Artifact,
  ChatSummary,
  CliAuthStatusItem,
  ExternalHandoffCardBlock,
  ExternalHandoffStatus,
  HandoffCardBlock,
  HandoffStatus,
  Message,
  ToolCallBlock,
} from './models.js';

export type MemberActivityState = 'idle' | 'running' | 'waiting_approval' | 'error';

export type UnifiedEvent =
  | {
      type: 'hello';
      serverTime: number;
      version: string;
    }
  | {
      type: 'pong';
      serverTime: number;
    }
  | {
      type: 'run_started';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
    }
  | {
      type: 'session_bound';
      runId: string;
      chatId: string;
      agentProfileId: string;
      externalSessionId: string;
    }
  | {
      type: 'text_delta';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: 'thinking_delta';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: 'tool_call_start';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      toolCall: ToolCallBlock;
    }
  | {
      type: 'tool_call_update';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      toolCallId: string;
      status: ToolCallBlock['status'];
      title?: string;
      output?: unknown;
      locations?: string[];
    }
  | {
      type: 'tool_call_end';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      toolCallId: string;
      status: 'completed' | 'failed';
      output?: unknown;
      locations?: string[];
    }
  | {
      type: 'approval_required';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      approval: ApprovalCardBlock;
    }
  | {
      type: 'approval_resolved';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      approvalId: string;
      status: ApprovalStatus;
    }
  | {
      type: 'external_handoff_required';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      handoff: ExternalHandoffCardBlock;
    }
  | {
      type: 'external_handoff_resolved';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      handoffId: string;
      status: ExternalHandoffStatus;
    }
  | {
      type: 'handoff_created';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      handoff: HandoffCardBlock;
    }
  | {
      type: 'handoff_resolved';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      handoffId: string;
      status: HandoffStatus;
      nextPrompt?: string;
    }
  | {
      type: 'message_created';
      chatId: string;
      message: Message;
    }
  | {
      type: 'message_completed';
      runId: string;
      chatId: string;
      agentProfileId: string;
      message: Message;
    }
  | {
      type: 'run_error';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
      error: string;
      authRequired?: boolean;
    }
  | {
      type: 'run_aborted';
      runId: string;
      chatId: string;
      agentProfileId: string;
      messageId: string;
    }
  | {
      type: 'artifact_created';
      projectId: string | null;
      chatId: string;
      artifact: Artifact;
    }
  | {
      type: 'chat_updated';
      chat: ChatSummary;
    }
  | {
      type: 'member_status_changed';
      chatId: string;
      agentProfileId: string;
      state: MemberActivityState;
    }
  | {
      type: 'cli_auth_updated';
      checkedAt: number;
      checking: boolean;
      items: CliAuthStatusItem[];
    };
