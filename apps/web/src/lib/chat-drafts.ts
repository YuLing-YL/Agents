export type DraftSegment =
  | { type: 'text'; text: string }
  | { type: 'mention'; agentId: string; name: string };

export interface ChatDraft {
  segments: DraftSegment[];
  text: string;
  mentionedAgentIds: string[];
  dispatchMode?: 'sequential' | 'parallel';
  updatedAt: number;
}

const CHAT_DRAFTS_STORAGE_KEY = 'weagent_chat_drafts_v1';

export function serializeDraftSegments(segments: DraftSegment[]): {
  text: string;
  mentionedAgentIds: string[];
} {
  let text = '';
  const mentionedIds: string[] = [];
  const seen = new Set<string>();

  for (const seg of segments) {
    if (seg.type === 'text') {
      text += seg.text.replace(/\u00a0/g, ' ');
    } else {
      text += `@${seg.name}`;
      if (!seen.has(seg.agentId)) {
        seen.add(seg.agentId);
        mentionedIds.push(seg.agentId);
      }
    }
  }

  return { text, mentionedAgentIds: mentionedIds };
}

export function parseTextToDraftSegments(
  text: string,
  members: Array<{ agentId: string; name: string }>,
): DraftSegment[] {
  if (!text) return [];
  const sorted = [...members]
    .filter((m) => m.name.trim().length > 0)
    .sort((a, b) => b.name.length - a.name.length);

  if (sorted.length === 0) {
    return [{ type: 'text', text }];
  }

  const segments: DraftSegment[] = [];
  let i = 0;
  let buffer = '';

  const flushText = () => {
    if (buffer) {
      segments.push({ type: 'text', text: buffer });
      buffer = '';
    }
  };

  while (i < text.length) {
    if (text[i] === '@') {
      const rest = text.slice(i + 1);
      const matched = sorted.find((m) => {
        if (!rest.startsWith(m.name)) return false;
        const afterChar = rest[m.name.length];
        return (
          afterChar === undefined ||
          /[\s,，。.:：;；!?！？]/.test(afterChar)
        );
      });
      if (matched) {
        flushText();
        segments.push({
          type: 'mention',
          agentId: matched.agentId,
          name: matched.name,
        });
        i += 1 + matched.name.length;
        continue;
      }
    }
    buffer += text[i];
    i += 1;
  }
  flushText();
  return segments;
}

export function loadAllChatDrafts(): Record<string, ChatDraft> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(CHAT_DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, ChatDraft>;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, ChatDraft> = {};
    for (const [chatId, draft] of Object.entries(parsed)) {
      if (draft && typeof draft.text === 'string' && draft.text.trim()) {
        clean[chatId] = draft;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveAllChatDrafts(drafts: Record<string, ChatDraft>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CHAT_DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
  } catch {
    // ignore storage quota errors
  }
}
