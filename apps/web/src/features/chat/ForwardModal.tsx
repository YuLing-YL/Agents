import { useState } from 'react';
import { Send, X } from 'lucide-react';
import type { Message } from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

export function ForwardModal({
  message,
  sourceProjectId,
  onClose,
}: {
  message: Message;
  sourceProjectId: string | null;
  onClose: () => void;
}) {
  const { agents, chats, projects, selectChat, refreshChats, pushToast } =
    useAppStore();

  const [mode, setMode] = useState<'agent' | 'chat'>('agent');
  const [targetAgentId, setTargetAgentId] = useState(agents[0]?.id || '');
  const [targetChatId, setTargetChatId] = useState(chats[0]?.id || '');
  const [targetProjectId, setTargetProjectId] = useState<string>(
    sourceProjectId || '',
  );
  const [extraPrompt, setExtraPrompt] = useState(
    '请基于以上内容继续执行 / 审查并落地修改。',
  );
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await api.forwardMessage(message.id, {
        targetChatId: mode === 'chat' ? targetChatId : undefined,
        targetAgentProfileId: mode === 'agent' ? targetAgentId : undefined,
        targetProjectId: mode === 'agent' ? targetProjectId || null : undefined,
        extraPrompt,
      });
      await refreshChats();
      await selectChat(res.targetChat.id);
      pushToast(`已转发给「${res.targetChat.title}」并开始执行`, 'success');
      onClose();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '转发失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        className="w-full max-w-md rounded-xl border p-5 shadow-xl text-xs"
        style={{
          background: 'var(--bg-panel)',
          borderColor: 'var(--border-color)',
        }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold">一键转发并交接任务</h3>
          <button
            onClick={onClose}
            className="rounded p-1 hover:bg-black/10 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setMode('agent')}
              className="flex-1 rounded-lg border py-1.5 font-medium cursor-pointer"
              style={{
                borderColor:
                  mode === 'agent'
                    ? 'var(--accent-green)'
                    : 'var(--border-color)',
                color:
                  mode === 'agent'
                    ? 'var(--accent-green)'
                    : 'var(--text-secondary)',
              }}
            >
              转发给联系人（自动直达）
            </button>
            <button
              type="button"
              onClick={() => setMode('chat')}
              className="flex-1 rounded-lg border py-1.5 font-medium cursor-pointer"
              style={{
                borderColor:
                  mode === 'chat'
                    ? 'var(--accent-green)'
                    : 'var(--border-color)',
                color:
                  mode === 'chat'
                    ? 'var(--accent-green)'
                    : 'var(--text-secondary)',
              }}
            >
              转发到已有会话
            </button>
          </div>

          {mode === 'agent' ? (
            <>
              <div>
                <label className="mb-1 block font-medium">目标 Agent / Chat</label>
                <select
                  value={targetAgentId}
                  onChange={(e) => setTargetAgentId(e.target.value)}
                  className="w-full rounded-lg border px-3 py-2 outline-none"
                  style={{
                    background: 'var(--bg-input)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.providerType})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">
                  目标工作区项目（确保在指定目录修改代码）
                </label>
                <select
                  value={targetProjectId}
                  onChange={(e) => setTargetProjectId(e.target.value)}
                  className="w-full rounded-lg border px-3 py-2 outline-none"
                  style={{
                    background: 'var(--bg-input)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  <option value="">不绑定项目</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.rootPath})
                    </option>
                  ))}
                </select>
              </div>
            </>
          ) : (
            <div>
              <label className="mb-1 block font-medium">目标会话</label>
              <select
                value={targetChatId}
                onChange={(e) => setTargetChatId(e.target.value)}
                className="w-full rounded-lg border px-3 py-2 outline-none"
                style={{
                  background: 'var(--bg-input)',
                  borderColor: 'var(--border-color)',
                }}
              >
                {chats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} {c.project ? `[${c.project.name}]` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="mb-1 block font-medium">附带指令</label>
            <textarea
              rows={3}
              value={extraPrompt}
              onChange={(e) => setExtraPrompt(e.target.value)}
              className="w-full rounded-lg border px-3 py-2 outline-none resize-none"
              style={{
                background: 'var(--bg-input)',
                borderColor: 'var(--border-color)',
              }}
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border px-4 py-2 cursor-pointer"
              style={{ borderColor: 'var(--border-color)' }}
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-medium text-white cursor-pointer disabled:opacity-50"
              style={{ background: 'var(--accent-green)' }}
            >
              <Send className="h-3.5 w-3.5" />
              <span>{submitting ? '转发中...' : '立即转发并执行'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
