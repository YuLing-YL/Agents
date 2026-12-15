import { useState } from 'react';
import {
  BookmarkPlus,
  Brain,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Forward,
  Loader2,
  Quote,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  PERMISSION_TIER_LABELS,
  type ChatMember,
  type Message,
} from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { ApprovalCard } from '../cards/ApprovalCard';
import { ExternalHandoffCard } from '../cards/ExternalHandoffCard';
import { HandoffCard } from '../cards/HandoffCard';
import { ToolCallCard } from '../cards/ToolCallCard';

function ThinkingBlockView({
  text,
  isStreaming = false,
}: {
  text: string;
  isStreaming?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="my-1.5 w-full min-w-0 max-w-full overflow-hidden rounded-md border text-xs"
      style={{
        background: 'var(--bg-subtle)',
        borderColor: 'var(--border-color)',
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left cursor-pointer"
        style={{ color: 'var(--text-secondary)' }}
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
        )}
        {isStreaming ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#07c160]" />
        ) : (
          <Brain className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{isStreaming ? '正在思考...' : '思考过程'}</span>
      </button>
      {open && (
        <div
          className="border-t px-2.5 py-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[11px] leading-relaxed"
          style={{
            borderColor: 'var(--border-color)',
            color: 'var(--text-secondary)',
          }}
        >
          {text}
        </div>
      )}
    </div>
  );
}

export function MessageBubble({
  message,
  members,
  projectId,
  onForward,
}: {
  message: Message;
  members: ChatMember[];
  projectId: string | null;
  onForward: (msg: Message) => void;
}) {
  const { addQuotedArtifact, loadProjectContext, pushToast } = useAppStore();
  const [savingArtifact, setSavingArtifact] = useState(false);

  if (message.senderType === 'system') {
    const sysText = message.blocks
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    return (
      <div className="my-3 flex justify-center">
        <div
          className="max-w-lg rounded-full px-3.5 py-1 text-[11px]"
          style={{
            background: 'var(--bg-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          {sysText}
        </div>
      </div>
    );
  }

  const isUser = message.senderType === 'user';
  const senderProfile = isUser
    ? null
    : members.find((m) => m.agentProfileId === message.senderAgentId)?.profile;

  const plainText = message.blocks
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n');

  const handleCopy = async () => {
    if (!plainText) return;
    await navigator.clipboard.writeText(plainText);
    pushToast('已复制到剪贴板', 'success');
  };

  const handleSaveAndQuote = async (alsoQuote: boolean) => {
    setSavingArtifact(true);
    try {
      const { artifact } = await api.saveMessageAsArtifact(message.id, {
        visibility: 'project',
      });
      if (projectId) {
        await loadProjectContext(projectId);
      }
      if (alsoQuote) {
        addQuotedArtifact(message.chatId, artifact);
        pushToast('已引用到当前输入框', 'success');
      } else {
        pushToast('已保存到右侧项目产物库', 'success');
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '操作失败', 'error');
    } finally {
      setSavingArtifact(false);
    }
  };

  return (
    <div
      className={`group flex w-full min-w-0 items-start gap-2.5 my-3 ${
        isUser ? 'flex-row-reverse' : 'flex-row'
      }`}
    >
      {/* Avatar */}
      <div
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-xs font-bold text-white shadow-xs"
        style={{
          background: isUser
            ? '#4b5563'
            : senderProfile?.kind === 'chat'
              ? '#3b82f6'
              : '#07c160',
        }}
      >
        {isUser ? '我' : senderProfile?.avatar || 'AI'}
      </div>

      {/* Content Column */}
      <div
        className={`flex min-w-0 max-w-[min(78%,760px)] flex-col ${
          isUser ? 'items-end' : 'items-start'
        }`}
      >
        {/* Sender Name & Badge */}
        {!isUser && (
          <div className="mb-1 flex items-center gap-1.5 text-[11px]">
            <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
              {senderProfile?.name || 'Agent'}
            </span>
            {senderProfile && (
              <span
                className="rounded px-1.5 py-0.2 text-[10px]"
                style={{
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                {senderProfile.providerType} ·{' '}
                {PERMISSION_TIER_LABELS[senderProfile.permissionTier]}
              </span>
            )}
            {message.status === 'streaming' && (
              <Loader2 className="h-3 w-3 animate-spin text-[#07c160]" />
            )}
          </div>
        )}

        {/* Bubble */}
        <div
          className="relative max-w-full min-w-0 overflow-hidden rounded-xl px-3.5 py-2.5 text-[13.5px] leading-relaxed shadow-xs"
          style={{
            background: isUser ? 'var(--bubble-user)' : 'var(--bubble-agent)',
            color: isUser
              ? 'var(--bubble-user-text)'
              : 'var(--bubble-agent-text)',
          }}
        >
          {message.blocks.length === 0 && message.status === 'streaming' && (
            <div className="flex items-center gap-1.5 text-xs opacity-60">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#07c160]" />
              <span>正在思考...</span>
            </div>
          )}

          {message.blocks.map((block, idx) => {
            if (block.type === 'artifact_ref') {
              return (
                <div
                  key={idx}
                  className="mb-1.5 flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs"
                  style={{
                    background: isUser
                      ? 'rgba(255,255,255,0.45)'
                      : 'var(--bg-subtle)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  <FileText className="h-3.5 w-3.5 text-[#07c160]" />
                  <span>引用产物：{block.title}</span>
                </div>
              );
            }
            if (block.type === 'thinking') {
              const isThinkingStreaming =
                message.status === 'streaming' &&
                idx === message.blocks.length - 1;
              return (
                <ThinkingBlockView
                  key={idx}
                  text={block.text}
                  isStreaming={isThinkingStreaming}
                />
              );
            }
            if (block.type === 'tool_call') {
              return <ToolCallCard key={block.toolCallId + idx} block={block} />;
            }
            if (block.type === 'approval_card') {
              return <ApprovalCard key={block.approvalId} block={block} />;
            }
            if (block.type === 'handoff_card') {
              return <HandoffCard key={block.handoffId} block={block} />;
            }
            if (block.type === 'external_handoff_card') {
              return (
                <ExternalHandoffCard
                  key={block.handoffId}
                  block={block}
                  projectId={projectId}
                />
              );
            }
            if (block.type === 'text') {
              return (
                <div
                  key={idx}
                  className="prose prose-sm min-w-0 max-w-full overflow-hidden break-words [overflow-wrap:anywhere] dark:prose-invert [&_:not(pre)>code]:break-all [&_:not(pre)>code]:whitespace-pre-wrap [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:whitespace-pre-wrap [&_pre]:break-words [&_pre]:rounded-lg [&_pre]:bg-neutral-900 [&_pre]:p-3 [&_pre]:text-neutral-100 [&_code]:text-[12px] [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_a]:break-all"
                >
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {block.text}
                  </ReactMarkdown>
                </div>
              );
            }
            return null;
          })}
        </div>

        {/* Hover Actions */}
        {message.status !== 'streaming' && (
          <div className="mt-1 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 text-[11px]">
            {plainText && (
              <button
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
                title="复制文本"
              >
                <Copy className="h-3 w-3" />
                <span>复制</span>
              </button>
            )}
            <button
              disabled={savingArtifact}
              onClick={() => handleSaveAndQuote(true)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
              title="引用到当前输入框"
            >
              <Quote className="h-3 w-3" />
              <span>引用</span>
            </button>
            <button
              onClick={() => onForward(message)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
              title="一键转发给指定 Agent 或会话"
            >
              <Forward className="h-3 w-3" />
              <span>转发</span>
            </button>
            <button
              disabled={savingArtifact}
              onClick={() => handleSaveAndQuote(false)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
              title="保存到项目产物库"
            >
              <BookmarkPlus className="h-3 w-3" />
              <span>存产物</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
