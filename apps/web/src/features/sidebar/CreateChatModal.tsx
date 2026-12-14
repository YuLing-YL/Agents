import { useState } from 'react';
import { UserPlus, X } from 'lucide-react';
import {
  PERMISSION_TIER_LABELS,
  type AgentProfile,
  type PermissionTier,
} from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { QuickCreateMemberForm } from '../contacts/QuickCreateMemberForm';

export function CreateChatModal({
  mode,
  onClose,
}: {
  mode: 'direct' | 'group';
  onClose: () => void;
}) {
  const { agents, projects, refreshChats, selectChat, pushToast } =
    useAppStore();

  const [title, setTitle] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>(
    mode === 'direct' && agents[0] ? [agents[0].id] : [],
  );
  const [projectId, setProjectId] = useState<string>('');
  const [ceiling, setCeiling] = useState<PermissionTier>('full_auto');
  const [creatingMember, setCreatingMember] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleCreatedNewMember = (agent: AgentProfile) => {
    setSelectedIds((prev) =>
      mode === 'direct'
        ? [agent.id]
        : prev.includes(agent.id)
          ? prev
          : [...prev, agent.id],
    );
    setCreatingMember(false);
  };

  const toggleMember = (id: string) => {
    if (mode === 'direct') {
      setSelectedIds([id]);
      return;
    }
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0) {
      pushToast('请至少选择一个联系人', 'error');
      return;
    }
    if (mode === 'group' && selectedIds.length < 2) {
      pushToast('群聊建议至少选择 2 位成员', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const { chat } = await api.createChat({
        type: mode,
        title: title.trim() || undefined,
        projectId: projectId || null,
        permissionCeiling: ceiling,
        memberAgentIds: selectedIds,
      });
      await refreshChats();
      await selectChat(chat.id);
      onClose();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '创建失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        className="w-full max-w-md rounded-xl border p-5 shadow-xl"
        style={{
          background: 'var(--bg-panel)',
          borderColor: 'var(--border-color)',
        }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold">
            {mode === 'direct' ? '新建单聊' : '发起多 Agent 群聊'}
          </h3>
          <button
            onClick={onClose}
            className="rounded p-1 hover:bg-black/10 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          {mode === 'group' && (
            <div>
              <label className="mb-1 block font-medium">群聊名称</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：缓存重构协同群（可留空自动生成）"
                className="w-full rounded-lg border px-3 py-2 outline-none"
                style={{
                  background: 'var(--bg-input)',
                  borderColor: 'var(--border-color)',
                }}
              />
            </div>
          )}

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="font-medium">
                选择{mode === 'direct' ? '对话联系人' : '群成员（可同源多实例）'}
              </label>
              <button
                type="button"
                onClick={() => setCreatingMember((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#07c160] hover:underline cursor-pointer"
              >
                <UserPlus className="h-3 w-3" />
                <span>{creatingMember ? '收起新建' : '+ 创建新成员'}</span>
              </button>
            </div>
            {creatingMember && (
              <div className="mb-2">
                <QuickCreateMemberForm
                  submitLabel="创建并勾选"
                  onCreated={handleCreatedNewMember}
                  onCancel={() => setCreatingMember(false)}
                />
              </div>
            )}
            <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-lg border p-2" style={{ borderColor: 'var(--border-color)' }}>
              {agents.map((a) => {
                const checked = selectedIds.includes(a.id);
                return (
                  <label
                    key={a.id}
                    className="flex items-center justify-between rounded-md px-2 py-1.5 cursor-pointer hover:bg-black/5"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type={mode === 'direct' ? 'radio' : 'checkbox'}
                        checked={checked}
                        onChange={() => toggleMember(a.id)}
                      />
                      <span className="font-medium">{a.name}</span>
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px]"
                        style={{
                          background: 'var(--bg-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {a.providerType}
                      </span>
                    </div>
                    <span style={{ color: 'var(--text-muted)' }}>
                      {PERMISSION_TIER_LABELS[a.permissionTier]}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block font-medium">绑定项目目录（可选）</label>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full rounded-lg border px-2.5 py-2 outline-none"
                style={{
                  background: 'var(--bg-input)',
                  borderColor: 'var(--border-color)',
                }}
              >
                <option value="">不绑定项目</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block font-medium">会话权限上限</label>
              <select
                value={ceiling}
                onChange={(e) => setCeiling(e.target.value as PermissionTier)}
                className="w-full rounded-lg border px-2.5 py-2 outline-none"
                style={{
                  background: 'var(--bg-input)',
                  borderColor: 'var(--border-color)',
                }}
              >
                {Object.entries(PERMISSION_TIER_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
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
              className="rounded-lg px-4 py-2 font-medium text-white cursor-pointer disabled:opacity-50"
              style={{ background: 'var(--accent-green)' }}
            >
              {submitting ? '创建中...' : '确认创建'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
