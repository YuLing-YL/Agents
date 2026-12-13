import type {
  AgentProfile,
  Artifact,
  ChatMember,
  ChatSummary,
  Message,
  MessageBlock,
} from '@weagent/shared';
import type { HistoryTurnMessage } from '@weagent/adapters';
import { buildGroupAwarenessBlock } from './group-routing.js';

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

export interface HandoffTurnContext {
  fromAgentName: string;
  fromText: string;
  fromMessageId?: string;
  summary?: string;
  nextPrompt?: string;
  artifactIds?: string[];
  originalUserRequest: string;
}

export interface BuiltContext {
  prompt: string;
  history: HistoryTurnMessage[];
}

export interface SelfMountCatalogItem {
  id: string;
  name: string;
  kind: 'skill' | 'mcp_server';
  description?: string;
}

function formatSelfMountCatalogBlock(
  catalog?: SelfMountCatalogItem[],
): string {
  if (!catalog || catalog.length === 0) return '';
  const lines = catalog.slice(0, 20).map((item) => {
    const kindLabel = item.kind === 'skill' ? 'Skill' : 'MCP';
    const desc = item.description ? ` — ${item.description.slice(0, 100)}` : '';
    return `- [${kindLabel}] ${item.name} (id: ${item.id})${desc}`;
  });
  return `<available_plugins_catalog>
当前联系人在本会话之外，插件库还有以下未挂载的扩展能力。如当前任务确实需要，可调用 agent-hub MCP 的 \`mount_plugin\`（传入 id 或名称，\`skill\` 免审批立即读取全文，\`mcp_server\` 经用户确认后可用 \`call_mounted_mcp_tool\` 当回合直接调用）；若不需要请忽略：
${lines.join('\n')}
</available_plugins_catalog>`;
}

export function buildAgentPromptAndHistory(params: {
  chat: ChatSummary;
  member: ChatMember;
  agentProfile: AgentProfile;
  userMessage: Message;
  quotedArtifacts: Artifact[];
  chatMessages: Message[];
  isStatefulSession: boolean;
  excludeMessageId?: string;
  handoffContext?: HandoffTurnContext;
  pipelineNextTargetNames?: string[];
  selfMountCatalog?: SelfMountCatalogItem[];
}): BuiltContext {
  const {
    chat,
    member,
    agentProfile,
    userMessage,
    quotedArtifacts,
    chatMessages,
    isStatefulSession,
    excludeMessageId,
    handoffContext,
    pipelineNextTargetNames,
    selfMountCatalog,
  } = params;

  const userText = extractPlainText(userMessage.blocks);
  const artifactPrefix = formatArtifactSection(quotedArtifacts);
  const selfMountBlock = formatSelfMountCatalogBlock(selfMountCatalog);
  const groupAwareness =
    chat.type === 'group' ? buildGroupAwarenessBlock(agentProfile, chat) : '';

  const step0PipelineHint =
    pipelineNextTargetNames && pipelineNextTargetNames.length > 0
      ? `【协同接力提示】本轮只需要你（${agentProfile.name}）先完成你自己的部分，不要替 ${pipelineNextTargetNames.join('、')} 提前回答，也不要在终端调用对方软件。你输出完成后，系统会自动把你的回复接力转交给 ${pipelineNextTargetNames.join('、')}。`
      : '';

  const handoffBlock = handoffContext
    ? [
        `<original_user_request>\n${handoffContext.originalUserRequest}\n</original_user_request>`,
        `<handoff_from_collaborator from="${handoffContext.fromAgentName}">\n${handoffContext.summary ? `[交接摘要]: ${handoffContext.summary}\n\n` : ''}${handoffContext.fromText}\n</handoff_from_collaborator>`,
        handoffContext.nextPrompt
          ? `<handoff_instruction>\n${handoffContext.nextPrompt}\n</handoff_instruction>\n请严格结合上方「${handoffContext.fromAgentName}」的交接内容与指令执行任务。如果到此已完成用户的需求，请直接输出最终结果，不要再 @ 其他成员或重复调用 handoff_task。`
          : `请直接基于上方「${handoffContext.fromAgentName}」刚刚发出的实际内容完成属于你（${agentProfile.name}）的任务，严禁自己重新编造或篡改对方发来的内容。如果到这里已经完成用户的需求，请直接输出最终结果，不要再 @ 其他成员以免循环触发。`,
      ].join('\n\n')
    : '';

  // Exclude the trigger userMessage, current streaming placeholder, handoff source (when injected explicitly), and unfinished/errored placeholders
  const priorMessages = chatMessages.filter(
    (m) =>
      m.id !== userMessage.id &&
      m.id !== excludeMessageId &&
      m.id !== handoffContext?.fromMessageId &&
      m.status === 'done',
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
      handoffContext || pipelineNextTargetNames?.length ? groupAwareness : '',
      selfMountBlock,
      unseenLines.length > 0
        ? `<group_delta_context>\n${unseenLines.join('\n')}\n</group_delta_context>`
        : '',
      artifactPrefix,
      handoffBlock || [step0PipelineHint, userText].filter(Boolean).join('\n\n'),
    ].filter(Boolean);

    return {
      prompt: promptParts.join('\n\n'),
      history: [],
    };
  }

  // Stateless Chat API or fresh session: pass scoped history strictly from this chat_id
  const scopedHistoryMessages = priorMessages
    .filter((m) => m.senderType !== 'system')
    .slice(-24);

  const history: HistoryTurnMessage[] = scopedHistoryMessages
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

  // CLI adapters only read ctx.prompt (they don't replay ctx.history), so inject scoped prior context into prompt on first stateful turn
  const freshCliHistoryBlock =
    isStatefulSession && !handoffContext && history.length > 0
      ? `<group_history_context>\n${scopedHistoryMessages
          .slice(-12)
          .map((m) => {
            const senderName =
              m.senderType === 'user'
                ? '用户'
                : chat.members.find(
                    (cm) => cm.agentProfileId === m.senderAgentId,
                  )?.profile?.name || '协作者';
            const txt = extractPlainText(m.blocks);
            return txt ? `[${senderName}]: ${txt}` : '';
          })
          .filter(Boolean)
          .join('\n')}\n</group_history_context>`
      : '';

  const promptParts = [
    groupAwareness,
    selfMountBlock,
    freshCliHistoryBlock,
    artifactPrefix,
    handoffBlock || [step0PipelineHint, userText].filter(Boolean).join('\n\n'),
  ].filter(Boolean);

  return {
    prompt: promptParts.join('\n\n'),
    history,
  };
}
