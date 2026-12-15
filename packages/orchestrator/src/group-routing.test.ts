import { describe, expect, it } from 'vitest';
import type { ChatMember } from '@weagent/shared';
import {
  detectReciprocalLoop,
  detectSequentialHandoff,
  findAutoHandoffTargets,
  findOrderedMentions,
} from './group-routing.js';

function makeMember(id: string, name: string): ChatMember {
  return {
    chatId: 'chat_1',
    agentProfileId: id,
    externalSessionId: null,
    lastSeenMessageId: null,
    worktreePath: null,
    pluginOverrides: {},
    joinedAt: 0,
    profile: {
      id,
      name,
      avatar: 'A',
      kind: 'agent',
      providerType: 'antigravity',
      modelId: 'gemini-4-neon',
      systemPrompt: '',
      permissionTier: 'ask_high_risk',
      handoffRequiresApproval: false,
      config: {},
      createdAt: 0,
    },
  };
}

describe('group routing & mention detection', () => {
  // Intentionally put WorkBuddy CLI BEFORE Antigravity to verify order comes from text, not join order
  const members = [
    makeMember('agent_wb', 'WorkBuddy CLI'),
    makeMember('agent_agy', 'Antigravity'),
    makeMember('agent_wb_short', 'WorkBuddy'),
  ];

  it('orders mentions strictly by text appearance and prefers longest matching name', () => {
    const text = '@Antigravity 出个谜语然后发给@WorkBuddy CLI 让他回答';
    const mentions = findOrderedMentions(text, members, ['agent_wb', 'agent_agy']);
    expect(mentions.map((m) => m.member.agentProfileId)).toEqual([
      'agent_agy',
      'agent_wb',
    ]);
    expect(detectSequentialHandoff(text, mentions)).toBe(true);
  });

  it('treats -> chains as sequential and bare adjacent mentions as parallel', () => {
    const arrowText = '@WorkBuddy -> @Antigravity 请审查';
    const arrowMentions = findOrderedMentions(arrowText, members);
    expect(detectSequentialHandoff(arrowText, arrowMentions)).toBe(true);

    const parallelBare = '@Antigravity @WorkBuddy CLI 分别回答这个问题';
    const parallelMentions = findOrderedMentions(parallelBare, members);
    expect(parallelMentions.map((m) => m.member.agentProfileId)).toEqual([
      'agent_agy',
      'agent_wb',
    ]);
    expect(detectSequentialHandoff(parallelBare, parallelMentions)).toBe(false);

    const parallelConj = '@Antigravity 和 @WorkBuddy CLI 对比一下两种方案';
    const conjMentions = findOrderedMentions(parallelConj, members);
    expect(detectSequentialHandoff(parallelConj, conjMentions)).toBe(false);
  });

  it('extracts auto-handoff targets from reply while ignoring self-mentions and code blocks', () => {
    const reply = [
      '这是我的代码片段：',
      '```ts',
      '// @WorkBuddy should be ignored inside code fence',
      '```',
      '@Antigravity 自言自语忽略掉，请 @WorkBuddy CLI 来审查。',
    ].join('\n');

    const targets = findAutoHandoffTargets(reply, 'agent_agy', members);
    expect(targets.map((t) => t.agentProfileId)).toEqual(['agent_wb']);
  });

  it('detects reciprocal loop intent and extracts explicit round counts', () => {
    const q1 = '@Antigravity @WorkBuddy CLI 相互出题并回答';
    const m1 = findOrderedMentions(q1, members);
    expect(detectReciprocalLoop(q1, m1)).toEqual({
      enabled: true,
      requestedTurns: undefined,
    });

    const q2 = '@Antigravity @WorkBuddy CLI 互相辩论 3 轮';
    const m2 = findOrderedMentions(q2, members);
    expect(detectReciprocalLoop(q2, m2)).toEqual({
      enabled: true,
      requestedTurns: 6,
    });

    const q3 = '@Antigravity @WorkBuddy CLI 请解释什么是 WAL';
    const m3 = findOrderedMentions(q3, members);
    expect(detectReciprocalLoop(q3, m3)).toEqual({ enabled: false });
  });
});
