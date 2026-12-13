import { useRef, useState } from 'react';
import { FileText, Send, Square, X } from 'lucide-react';
import type { ChatSummary } from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

export function Composer({ chat }: { chat: ChatSummary }) {
  const {
    quotedArtifactsByChat,
    removeQuotedArtifact,
    clearQuotedArtifacts,
    runningRunsByChat,
    pushToast,
  } = useAppStore();

  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionedIds, setMentionedIds] = useState<string[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const quoted = quotedArtifactsByChat[chat.id] || [];
  const runningIds = runningRunsByChat[chat.id] || [];

  const mentionCandidates =
    chat.type === 'group' && mentionQuery !== null
      ? chat.members.filter((m) =>
          (m.profile?.name || '')
            .toLowerCase()
            .includes(mentionQuery.toLowerCase()),
        )
      : [];

  const handleTextChange = (val: string) => {
    setText(val);
    if (chat.type === 'group') {
      const cursor = textareaRef.current?.selectionStart ?? val.length;
      const before = val.slice(0, cursor);
      const match = before.match(/@([^\s@]*)$/);
      if (match) {
        setMentionQuery(match[1]);
        setMentionIdx(0);
      } else {
        setMentionQuery(null);
      }
    }
  };

  const insertMention = (agentId: string, name: string) => {
    const cursor = textareaRef.current?.selectionStart ?? text.length;
    const before = text.slice(0, cursor);
    const after = text.slice(cursor);
    const replaced = before.replace(/@([^\s@]*)$/, `@${name} `);
    setText(replaced + after);
    setMentionedIds((prev) => (prev.includes(agentId) ? prev : [...prev, agentId]));
    setMentionQuery(null);
    textareaRef.current?.focus();
  };

  const handleSend = async () => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setSending(true);
    try {
      const quotedIds = quoted.map((a) => a.id);
      setText('');
      setMentionQuery(null);
      await api.sendMessage(chat.id, {
        content: trimmed,
        mentionedAgentIds: mentionedIds,
        quotedArtifactIds: quotedIds,
      });
      setMentionedIds([]);
      clearQuotedArtifacts(chat.id);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '发送失败', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleAbortChatRuns = async () => {
    await Promise.all(runningIds.map((rid) => api.abortRun(rid)));
    pushToast('已停止当前会话生成', 'info');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionQuery !== null && mentionCandidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionCandidates.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx(
          (i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length,
        );
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const picked = mentionCandidates[mentionIdx];
        if (picked?.profile) {
          insertMention(picked.agentProfileId, picked.profile.name);
        }
        return;
      }
      if (e.key === 'Escape') {
        setMentionQuery(null);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  return (
    <div
      className="relative border-t px-4 py-3"
      style={{
        background: 'var(--bg-panel)',
        borderColor: 'var(--border-color)',
      }}
    >
      {/* @ Mention Autocomplete Popup */}
      {mentionQuery !== null && mentionCandidates.length > 0 && (
        <div
          className="absolute bottom-full left-4 mb-2 w-64 rounded-lg border py-1 shadow-xl text-xs z-30"
          style={{
            background: 'var(--bg-panel)',
            borderColor: 'var(--border-color)',
          }}
        >
          <div
            className="px-3 py-1 text-[10px]"
            style={{ color: 'var(--text-muted)' }}
          >
            选择要 @提及 的群成员
          </div>
          {mentionCandidates.map((m, idx) => (
            <button
              key={m.agentProfileId}
              type="button"
              onClick={() =>
                m.profile && insertMention(m.agentProfileId, m.profile.name)
              }
              className="flex w-full items-center justify-between px-3 py-1.5 text-left cursor-pointer"
              style={{
                background:
                  idx === mentionIdx ? 'var(--bg-sidebar-active)' : 'transparent',
              }}
            >
              <span className="font-medium">{m.profile?.name}</span>
              <span style={{ color: 'var(--text-muted)' }}>
                {m.profile?.providerType}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Quoted Artifacts Chips */}
      {quoted.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {quoted.map((art) => (
            <span
              key={art.id}
              className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px]"
              style={{
                background: 'var(--bg-subtle)',
                borderColor: 'var(--border-color)',
              }}
            >
              <FileText className="h-3 w-3 text-[#07c160]" />
              <span>{art.title}</span>
              <button
                onClick={() => removeQuotedArtifact(chat.id, art.id)}
                className="ml-0.5 hover:text-red-500 cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      <textarea
        ref={textareaRef}
        rows={3}
        value={text}
        onChange={(e) => handleTextChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={
          chat.type === 'group'
            ? '输入指令，使用 @成员名 指定 Agent 执行（Enter 发送，Shift+Enter 换行）'
            : `给 ${chat.title} 发送消息（Enter 发送，Shift+Enter 换行）`
        }
        className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed outline-none"
        style={{ color: 'var(--text-primary)' }}
      />

      <div className="mt-1.5 flex items-center justify-between">
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {chat.type === 'group' && (
            <span>提示：输入 @ 可快捷补全群成员</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {runningIds.length > 0 && (
            <button
              type="button"
              onClick={handleAbortChatRuns}
              className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs font-medium text-red-500 hover:bg-red-500/10 cursor-pointer"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <Square className="h-3 w-3 fill-current" />
              <span>停止生成</span>
            </button>
          )}
          <button
            type="button"
            disabled={!text.trim() || sending}
            onClick={() => void handleSend()}
            className="inline-flex items-center gap-1.5 rounded-md px-4 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-40"
            style={{ background: 'var(--accent-green)' }}
          >
            <Send className="h-3.5 w-3.5" />
            <span>发送</span>
          </button>
        </div>
      </div>
    </div>
  );
}
