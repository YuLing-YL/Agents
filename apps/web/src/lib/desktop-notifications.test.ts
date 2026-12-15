import { describe, expect, it } from 'vitest';
import type { Message, UnifiedEvent } from '@weagent/shared';
import {
  DEFAULT_WEB_NOTIFICATION_PREFS,
  evaluateNotificationForEvent,
  extractMessagePreview,
} from './desktop-notifications.js';

function makeAgentMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg_1',
    chatId: 'chat_1',
    senderType: 'agent',
    senderAgentId: 'agent_1',
    replyToId: null,
    runId: 'run_1',
    blocks: [{ type: 'text', text: '已完成   src/app.ts\n修复并验证通过' }],
    status: 'done',
    createdAt: Date.now(),
    ...overrides,
  };
}

describe('desktop-notifications', () => {
  it('extracts clean single-line previews and truncates long replies', () => {
    expect(
      extractMessagePreview([
        { type: 'thinking', text: 'internal thoughts' },
        { type: 'text', text: '  第一行  \n  第二行  ' },
      ]),
    ).toBe('第一行 第二行');

    const longText = 'A'.repeat(120);
    const preview = extractMessagePreview([{ type: 'text', text: longText }], 20);
    expect(preview.length).toBeLessThanOrEqual(20);
    expect(preview.endsWith('…')).toBe(true);
  });

  it('triggers urgent notifications for approvals when unfocused or viewing a different chat/tab', () => {
    const approvalEvent: UnifiedEvent = {
      type: 'approval_required',
      runId: 'run_1',
      chatId: 'chat_1',
      agentProfileId: 'agent_1',
      messageId: 'msg_1',
      approval: {
        type: 'approval_card',
        approvalId: 'apr_1',
        kind: 'bash',
        title: '运行 rm -rf dist',
        riskLevel: 'high',
        status: 'pending',
      },
    };

    // Focused and actively viewing chat_1 -> suppressed
    expect(
      evaluateNotificationForEvent(approvalEvent, {
        prefs: DEFAULT_WEB_NOTIFICATION_PREFS,
        windowFocused: true,
        activeNav: 'chats',
        activeChatId: 'chat_1',
        chatTitle: '研发群',
        agentName: 'Codex',
      }),
    ).toBeNull();

    // Focused, but viewing a different chat -> notifies urgently
    const diffChat = evaluateNotificationForEvent(approvalEvent, {
      prefs: DEFAULT_WEB_NOTIFICATION_PREFS,
      windowFocused: true,
      activeNav: 'chats',
      activeChatId: 'chat_2',
      chatTitle: '研发群',
      agentName: 'Codex',
    });
    expect(diffChat).toMatchObject({
      id: 'apr_1',
      kind: 'approval',
      chatId: 'chat_1',
      messageId: 'msg_1',
      urgent: true,
    });

    // Focused, but on contacts tab -> notifies urgently
    expect(
      evaluateNotificationForEvent(approvalEvent, {
        prefs: DEFAULT_WEB_NOTIFICATION_PREFS,
        windowFocused: true,
        activeNav: 'contacts',
        activeChatId: 'chat_1',
        chatTitle: '研发群',
        agentName: 'Codex',
      }),
    ).not.toBeNull();
  });

  it('triggers urgent notification for pending_approval handoffs only', () => {
    const pendingHandoff: UnifiedEvent = {
      type: 'handoff_created',
      runId: 'run_1',
      chatId: 'chat_1',
      agentProfileId: 'agent_1',
      messageId: 'msg_1',
      handoff: {
        type: 'handoff_card',
        handoffId: 'hoff_1',
        fromAgentId: 'agent_1',
        fromAgentName: 'Codex',
        toAgentId: 'agent_2',
        toAgentName: 'Antigravity',
        hopIndex: 1,
        summary: '已完成后端接口改造',
        nextPrompt: '请补充前端联调',
        artifactIds: [],
        status: 'pending_approval',
      },
    };

    const payload = evaluateNotificationForEvent(pendingHandoff, {
      prefs: DEFAULT_WEB_NOTIFICATION_PREFS,
      windowFocused: false,
      activeNav: 'chats',
      activeChatId: 'chat_1',
      chatTitle: '联调群',
    });
    expect(payload).toMatchObject({
      id: 'hoff_1',
      kind: 'handoff_approval',
      urgent: true,
    });

    // Running (auto-approved) handoff should not pop an approval notification
    const autoHandoff: UnifiedEvent = {
      ...pendingHandoff,
      handoff: { ...pendingHandoff.handoff, status: 'running' },
    };
    expect(
      evaluateNotificationForEvent(autoHandoff, {
        prefs: DEFAULT_WEB_NOTIFICATION_PREFS,
        windowFocused: false,
        activeNav: 'chats',
        activeChatId: 'chat_1',
      }),
    ).toBeNull();
  });

  it('respects unfocused-only and master toggle for completion & error events', () => {
    const completedEvent: UnifiedEvent = {
      type: 'message_completed',
      runId: 'run_1',
      chatId: 'chat_1',
      agentProfileId: 'agent_1',
      message: makeAgentMessage(),
    };

    // Focused + notifyOnlyWhenUnfocused=true -> suppressed
    expect(
      evaluateNotificationForEvent(completedEvent, {
        prefs: DEFAULT_WEB_NOTIFICATION_PREFS,
        windowFocused: true,
        activeNav: 'chats',
        activeChatId: 'chat_2',
      }),
    ).toBeNull();

    // Focused + notifyOnlyWhenUnfocused=false -> notifies
    expect(
      evaluateNotificationForEvent(completedEvent, {
        prefs: {
          ...DEFAULT_WEB_NOTIFICATION_PREFS,
          notifyOnlyWhenUnfocused: false,
        },
        windowFocused: true,
        activeNav: 'chats',
        activeChatId: 'chat_2',
        chatTitle: '单聊',
        agentName: 'Antigravity',
      }),
    ).toMatchObject({
      kind: 'task_complete',
      title: '任务已完成：单聊',
      urgent: false,
    });

    const errorEvent: UnifiedEvent = {
      type: 'run_error',
      runId: 'run_2',
      chatId: 'chat_1',
      agentProfileId: 'agent_1',
      messageId: 'msg_2',
      error: 'CLI 进程异常退出',
    };

    expect(
      evaluateNotificationForEvent(errorEvent, {
        prefs: DEFAULT_WEB_NOTIFICATION_PREFS,
        windowFocused: false,
        activeNav: 'chats',
        activeChatId: 'chat_1',
        chatTitle: '单聊',
        agentName: 'Codex',
      }),
    ).toMatchObject({
      kind: 'task_error',
      title: '执行出错：单聊',
    });

    // Master switch off suppresses all
    expect(
      evaluateNotificationForEvent(errorEvent, {
        prefs: { ...DEFAULT_WEB_NOTIFICATION_PREFS, notificationsEnabled: false },
        windowFocused: false,
        activeNav: 'chats',
        activeChatId: 'chat_1',
      }),
    ).toBeNull();
  });
});
