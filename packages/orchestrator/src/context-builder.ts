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

export const CONTEXT_RESET_MARKER = '[上下文已重置]';

export interface HandoffTurnContext {
  fromAgentName: string;
  fromText: string;
  fromMessageId?: string;
  summary?: string;
  nextPrompt?: string;
  artifactIds?: string[];
  originalUserRequest: string;
  roundInfo?: {
    currentTurn: number;
    totalTurns: number;
    nextTargetName?: string;
  };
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
  previousTurnAborted?: boolean;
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
        handoffContext.roundInfo
          ? handoffContext.roundInfo.currentTurn <
            handoffContext.roundInfo.totalTurns
            ? `<reciprocal_round_instruction current="${handoffContext.roundInfo.currentTurn}" total="${handoffContext.roundInfo.totalTurns}">\n当前为多轮互答第 ${handoffContext.roundInfo.currentTurn}/${handoffContext.roundInfo.totalTurns} 轮：请先直接回应上方「${handoffContext.fromAgentName}」发来的内容或问题，再按用户要求向「${handoffContext.roundInfo.nextTargetName || handoffContext.fromAgentName}」提出你的下一轮问题或回应。请只完成你这一轮的发言，不要替对方提前作答；你完成后系统会自动转交下一棒。\n</reciprocal_round_instruction>`
            : `<reciprocal_round_instruction current="${handoffContext.roundInfo.currentTurn}" total="${handoffContext.roundInfo.totalTurns}">\n当前为多轮互答第 ${handoffContext.roundInfo.currentTurn}/${handoffContext.roundInfo.totalTurns} 轮（最后一轮）：请直接完成对上方「${handoffContext.fromAgentName}」的最终回应并收尾总结，无需再向对方发起新一轮提问。\n</reciprocal_round_instruction>`
          : handoffContext.nextPrompt
            ? `<handoff_instruction>\n${handoffContext.nextPrompt}\n</handoff_instruction>\n请严格结合上方「${handoffContext.fromAgentName}」的交接内容与指令执行任务。如果到此已完成用户的需求，请直接输出最终结果，不要再 @ 其他成员或重复调用 handoff_task。`
            : `请直接基于上方「${handoffContext.fromAgentName}」刚刚发出的实际内容完成属于你（${agentProfile.name}）的任务，严禁自己重新编造或篡改对方发来的内容。如果到这里已经完成用户的需求，请直接输出最终结果，不要再 @ 其他成员以免循环触发。`,
      ].join('\n\n')
    : '';

  // Truncate prior history after the most recent manual context reset marker
  let lastResetIdx = -1;
  for (let i = chatMessages.length - 1; i >= 0; i--) {
    const m = chatMessages[i];
    if (
      m.senderType === 'system' &&
      extractPlainText(m.blocks).includes(CONTEXT_RESET_MARKER)
    ) {
      lastResetIdx = i;
      break;
    }
  }
  const scopedMessages =
    lastResetIdx >= 0 ? chatMessages.slice(lastResetIdx + 1) : chatMessages;

  // Exclude user prompts whose ONLY corresponding agent reply was aborted (no completed reply)
  const abortedReplyToIds = new Set<string>();
  const completedReplyToIds = new Set<string>();
  for (const m of scopedMessages) {
    if (m.senderType === 'agent' && m.replyToId) {
      if (m.status === 'aborted') abortedReplyToIds.add(m.replyToId);
      else if (m.status === 'done') completedReplyToIds.add(m.replyToId);
    }
  }

  // Exclude the trigger userMessage, current streaming placeholder, handoff source (when injected explicitly), unfinished placeholders, and aborted orphaned user prompts
  const priorMessages = scopedMessages.filter(
    (m) =>
      m.id !== userMessage.id &&
      m.id !== excludeMessageId &&
      m.id !== handoffContext?.fromMessageId &&
      m.status === 'done' &&
      !(
        m.senderType === 'user' &&
        abortedReplyToIds.has(m.id) &&
        !completedReplyToIds.has(m.id)
      ),
  );

  const interruptNoticeBlock = params.previousTurnAborted
    ? '<task_interrupted_notice>\n你上一轮正在执行的任务已被用户主动打断并作废。请彻底放弃之前未完成的步骤、计划或遗留目标，严禁继续执行旧任务，仅专注响应下方用户的新指令。\n</task_interrupted_notice>'
    : '';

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
      interruptNoticeBlock,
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
    interruptNoticeBlock,
    freshCliHistoryBlock,
    artifactPrefix,
    handoffBlock || [step0PipelineHint, userText].filter(Boolean).join('\n\n'),
  ].filter(Boolean);

  return {
    prompt: promptParts.join('\n\n'),
    history,
  };
}
