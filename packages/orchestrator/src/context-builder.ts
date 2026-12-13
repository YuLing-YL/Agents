import type {
  AgentProfile,
  Artifact,
  ChatMember,
  ChatSummary,
  Message,
  MessageBlock,
} from '@weagent/shared';
import type { HistoryTurnMessage } from '@weagent/adapters';

function extractPlainText(blocks: MessageBlock[]): string {
  return blocks
    .map((b) => {
      if (b.type === 'text') return b.text;
      if (b.type === 'artifact_ref') return `[引用产物: ${b.title}]`;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

function formatArtifactSection(artifacts: Artifact[]): string {
  if (artifacts.length === 0) return '';
  const parts = artifacts.map((art) => {
    if (art.type === 'file_list' && art.payload.files?.length) {
      const list = art.payload.files
        .map((f) => `- [${f.action}] ${f.path}`)
        .join('\n');
      return `### 引用产物：${art.title} (${art.type})\n${list}`;
    }
    const content = art.payload.content || '';
    return `### 引用产物：${art.title} (${art.type})\n${content}`;
  });
  return `<referenced_artifacts>\n${parts.join('\n\n')}\n</referenced_artifacts>`;
}

export interface BuiltContext {
  prompt: string;
  history: HistoryTurnMessage[];
}

export function buildAgentPromptAndHistory(params: {
  chat: ChatSummary;
  member: ChatMember;
  agentProfile: AgentProfile;
  userMessage: Message;
  quotedArtifacts: Artifact[];
  chatMessages: Message[];
  isStatefulSession: boolean;
}): BuiltContext {
  const {
    chat,
    member,
    agentProfile,
    userMessage,
    quotedArtifacts,
    chatMessages,
    isStatefulSession,
  } = params;

  const userText = extractPlainText(userMessage.blocks);
  const artifactPrefix = formatArtifactSection(quotedArtifacts);

  // Exclude the current userMessage & any currently streaming placeholders
  const priorMessages = chatMessages.filter(
    (m) =>
      m.id !== userMessage.id &&
      m.createdAt <= userMessage.createdAt &&
      m.status !== 'streaming',
  );

  // If this agent already has an active stateful external session, send only incremental delta since last_seen_message_id
  if (isStatefulSession && member.externalSessionId) {
    let deltaStartIdx = 0;
    if (member.lastSeenMessageId) {
      const idx = priorMessages.findIndex(
        (m) => m.id === member.lastSeenMessageId,
      );
      if (idx !== -1) deltaStartIdx = idx + 1;
    }
    const unseen = priorMessages
      .slice(deltaStartIdx)
      .filter((m) => m.senderType !== 'system');

    const unseenLines = unseen
      .map((m) => {
        const senderName =
          m.senderType === 'user'
            ? '用户'
            : chat.members.find((cm) => cm.agentProfileId === m.senderAgentId)
                ?.profile?.name || '协作者';
        const txt = extractPlainText(m.blocks);
        return txt ? `[${senderName}]: ${txt}` : '';
      })
      .filter(Boolean);

    const promptParts = [
      unseenLines.length > 0
        ? `<group_delta_context>\n${unseenLines.join('\n')}\n</group_delta_context>`
        : '',
      artifactPrefix,
      userText,
    ].filter(Boolean);

    return {
      prompt: promptParts.join('\n\n'),
      history: [],
    };
  }

  // Stateless Chat API or fresh session: pass scoped history strictly from this chat_id
  const history: HistoryTurnMessage[] = priorMessages
    .filter((m) => m.senderType !== 'system')
    .slice(-24)
    .map((m) => {
      const txt = extractPlainText(m.blocks);
      if (m.senderType === 'user') {
        return { role: 'user' as const, content: txt };
      }
      const isSelf = m.senderAgentId === agentProfile.id;
      const senderName =
        chat.members.find((cm) => cm.agentProfileId === m.senderAgentId)
          ?.profile?.name || 'Agent';
      return {
        role: isSelf ? ('assistant' as const) : ('user' as const),
        name: isSelf ? undefined : senderName,
        content: txt,
      };
    })
    .filter((h) => h.content.trim().length > 0);

  const promptParts = [artifactPrefix, userText].filter(Boolean);

  return {
    prompt: promptParts.join('\n\n'),
    history,
  };
}
