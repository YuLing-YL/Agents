import { describe, expect, it } from 'vitest';
import type { Message } from '@weagent/shared';
import {
  parseTextToDraftSegments,
  serializeDraftSegments,
} from './chat-drafts.js';
import {
  formatAcceleratorForDisplay,
  keyboardEventToAccelerator,
} from './shortcut-recorder.js';
import { extractPendingApprovalIds } from '../stores/useAppStore.js';

describe('shortcut-recorder, chat-drafts & approval expiry filtering', () => {
  it('converts keyboard events to Electron accelerators and formats display labels', () => {
    expect(
      keyboardEventToAccelerator(
        {
          key: '%',
          code: 'Digit5',
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
        },
        true,
      ),
    ).toEqual({
      accelerator: 'CommandOrControl+Shift+5',
      isModifierOnly: false,
    });

    expect(
      keyboardEventToAccelerator(
        {
          key: '∑',
          code: 'KeyW',
          metaKey: true,
          ctrlKey: false,
          altKey: true,
          shiftKey: false,
        },
        true,
      ),
    ).toEqual({
      accelerator: 'CommandOrControl+Alt+W',
      isModifierOnly: false,
    });

    expect(
      keyboardEventToAccelerator(
        {
          key: 'Shift',
          code: 'ShiftLeft',
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
        },
        true,
      ).isModifierOnly,
    ).toBe(true);

    expect(
      keyboardEventToAccelerator(
        {
          key: 'a',
          code: 'KeyA',
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: true,
        },
        true,
      ).accelerator,
    ).toBeNull();

    expect(formatAcceleratorForDisplay('CommandOrControl+Shift+5', true)).toBe(
      '⌘ + ⇧ + 5',
    );
    expect(formatAcceleratorForDisplay('', true)).toBe('已禁用');
  });

  it('serializes and parses inline @mention pill segments cleanly', () => {
    const serialized = serializeDraftSegments([
      { type: 'mention', agentId: 'a1', name: '豆包 CLI' },
      { type: 'text', text: ' 请帮忙检查 -> ' },
      { type: 'mention', agentId: 'a2', name: 'Antigravity' },
      { type: 'text', text: ' 写单测' },
    ]);
    expect(serialized).toEqual({
      text: '@豆包 CLI 请帮忙检查 -> @Antigravity 写单测',
      mentionedAgentIds: ['a1', 'a2'],
    });

    const parsed = parseTextToDraftSegments(serialized.text, [
      { agentId: 'a1', name: '豆包 CLI' },
      { agentId: 'a2', name: 'Antigravity' },
    ]);
    expect(parsed).toEqual([
      { type: 'mention', agentId: 'a1', name: '豆包 CLI' },
      { type: 'text', text: ' 请帮忙检查 -> ' },
      { type: 'mention', agentId: 'a2', name: 'Antigravity' },
      { type: 'text', text: ' 写单测' },
    ]);
  });

  it('excludes expired or non-streaming approval cards from pending badges', () => {
    const now = 10_000;
    const messages: Message[] = [
      {
        id: 'm1',
        chatId: 'c1',
        senderType: 'agent',
        senderAgentId: 'a1',
        replyToId: null,
        runId: 'r1',
        status: 'done',
        createdAt: 1000,
        blocks: [
          {
            type: 'approval_card',
            approvalId: 'apr_stale_done',
            title: 'Done message stale pending',
            kind: 'mcp_tool',
            riskLevel: 'high',
            status: 'pending',
            expiresAt: 20_000,
          },
        ],
      },
      {
        id: 'm2',
        chatId: 'c1',
        senderType: 'agent',
        senderAgentId: 'a1',
        replyToId: null,
        runId: 'r2',
        status: 'streaming',
        createdAt: 2000,
        blocks: [
          {
            type: 'approval_card',
            approvalId: 'apr_expired',
            title: 'Expired streaming pending',
            kind: 'mcp_tool',
            riskLevel: 'high',
            status: 'pending',
            expiresAt: 9_000,
          },
          {
            type: 'approval_card',
            approvalId: 'apr_active',
            title: 'Active pending',
            kind: 'mcp_tool',
            riskLevel: 'high',
            status: 'pending',
            expiresAt: 20_000,
          },
        ],
      },
    ];

    expect(extractPendingApprovalIds(messages, now)).toEqual(['apr_active']);
  });
});
