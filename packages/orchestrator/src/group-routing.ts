import type { AgentProfile, ChatMember, ChatSummary } from '@weagent/shared';

export interface OrderedMention {
  member: ChatMember;
  index: number;
  endIndex: number;
  matchedInText: boolean;
}

const PARALLEL_GAP_RE = /^([\s,，、；;和与跟&]|and|or)*$/i;

export function findOrderedMentions(
  text: string,
  members: ChatMember[],
  explicitIds?: string[],
): OrderedMention[] {
  const candidates = members
    .filter((m) => Boolean(m.profile?.name?.trim()))
    .map((m) => ({
      member: m,
      name: m.profile!.name.trim(),
    }))
    // Match longer names first so "@WorkBuddy CLI" takes precedence over "@WorkBuddy"
    .sort((a, b) => b.name.length - a.name.length);

  const lowerText = text.toLowerCase();
  const occupied: Array<[number, number]> = [];
  const matched = new Map<string, OrderedMention>();

  const isOccupied = (start: number, end: number) =>
    occupied.some(([s, e]) => start < e && end > s);

  for (const cand of candidates) {
    const needle = `@${cand.name.toLowerCase()}`;
    let pos = 0;
    while (pos < lowerText.length) {
      const idx = lowerText.indexOf(needle, pos);
      if (idx === -1) break;
      const endIdx = idx + needle.length;
      if (!isOccupied(idx, endIdx)) {
        occupied.push([idx, endIdx]);
        if (!matched.has(cand.member.agentProfileId)) {
          matched.set(cand.member.agentProfileId, {
            member: cand.member,
            index: idx,
            endIndex: endIdx,
            matchedInText: true,
          });
        }
        break;
      }
      pos = idx + 1;
    }
  }

  const ordered = Array.from(matched.values()).sort((a, b) => a.index - b.index);

  if (explicitIds?.length) {
    for (const id of explicitIds) {
      if (matched.has(id)) continue;
      const member = members.find((m) => m.agentProfileId === id);
      if (member) {
        ordered.push({
          member,
          index: Number.MAX_SAFE_INTEGER,
          endIndex: Number.MAX_SAFE_INTEGER,
          matchedInText: false,
        });
        matched.set(id, ordered[ordered.length - 1]);
      }
    }
  }

  return ordered;
}

export function detectSequentialHandoff(
  text: string,
  mentions: OrderedMention[],
): boolean {
  if (mentions.length < 2) return false;
  if (text.includes('->') || text.includes('→')) return true;

  const textMentions = mentions.filter((m) => m.matchedInText);
  if (textMentions.length < 2) return false;

  for (let i = 0; i < textMentions.length - 1; i++) {
    const gap = text.slice(
      textMentions[i].endIndex,
      textMentions[i + 1].index,
    );
    if (!PARALLEL_GAP_RE.test(gap)) {
      return true;
    }
  }
  return false;
}

const RECIPROCAL_INTENT_RE =
  /相互|互相|彼此|轮流|来回|交替|循环|乒乓|辩论|互评|对答|接龙|你问我答|出题.{0,8}(?:回答|作答|解答|回复)/i;

const EXPLICIT_ROUND_COUNT_RE =
  /(?:(来回|互相|相互|彼此)\s*)?(\d+)\s*(?:(轮|回合|次))/;

export function detectReciprocalLoop(
  text: string,
  mentions: OrderedMention[],
): { enabled: boolean; requestedTurns?: number } {
  if (mentions.length < 2) {
    return { enabled: false };
  }
  if (!RECIPROCAL_INTENT_RE.test(text)) {
    return { enabled: false };
  }

  let requestedTurns: number | undefined;
  const roundMatch = text.match(EXPLICIT_ROUND_COUNT_RE);
  if (roundMatch) {
    const rawCount = Number(roundMatch[2]);
    if (Number.isFinite(rawCount) && rawCount > 0) {
      const hasPerPairPrefix =
        Boolean(roundMatch[1]) ||
        /来回|轮/.test(roundMatch[3] || '');
      const hasTotalPrefix = /共|总共|一共/.test(
        text.slice(Math.max(0, (roundMatch.index ?? 0) - 4), roundMatch.index ?? 0),
      );
      if (hasTotalPrefix) {
        requestedTurns = Math.max(mentions.length, rawCount);
      } else if (hasPerPairPrefix && rawCount <= 10) {
        requestedTurns = rawCount * mentions.length;
      } else {
        requestedTurns = Math.max(mentions.length, rawCount);
      }
    }
  }

  return { enabled: true, requestedTurns };
}

export function findAutoHandoffTargets(
  replyText: string,
  senderAgentId: string,
  members: ChatMember[],
): ChatMember[] {
  const withoutCodeBlocks = replyText.replace(/```[\s\S]*?```/g, ' ');
  const mentions = findOrderedMentions(withoutCodeBlocks, members);
  return mentions
    .map((m) => m.member)
    .filter((m) => m.agentProfileId !== senderAgentId);
}

export function buildGroupAwarenessBlock(
  agentProfile: AgentProfile,
  chat: ChatSummary,
): string {
  const memberList = chat.members
    .map((m) =>
      m.profile?.name ? `${m.profile.name}(id=${m.agentProfileId})` : '',
    )
    .filter(Boolean)
    .join('、');

  return [
    '<group_chat_rules>',
    `你正在 WeAgent 多成员群聊「${chat.title}」中协作。`,
    `你的群昵称是：${agentProfile.name} (id=${agentProfile.id})`,
    `群内全部成员：${memberList || agentProfile.name}`,
    '1. 群聊成员通过本聊天界面直接对话与接力，严禁在本地终端执行 which / ps / cli 等命令试图直接启动或探测其他成员对应的软件。',
    '2. 请只完成属于你自己的部分，直接输出内容，不要代替其他成员提前作答。',
    '3. 若环境已挂载 `agent-hub` MCP 工具，可通过 `list_chat_members`、`list_project_artifacts`、`read_artifact`、`post_message`、`handoff_task` 进行结构化交接；或在正文中用 `@成员名` 指派下一棒。若你的任务是最终回答，请不要再调用 `handoff_task` 或 `@其他成员`。',
    '</group_chat_rules>',
  ].join('\n');
}
