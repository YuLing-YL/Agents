import { useState } from 'react';
import { UserMinus, UserPlus, Users, X } from 'lucide-react';
import {
  PERMISSION_TIER_LABELS,
  computeEffectivePermissionTier,
  type AgentProfile,
  type ChatSummary,
} from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { QuickCreateMemberForm } from '../contacts/QuickCreateMemberForm';

export function GroupMembersModal({
  chat,
  onClose,
}: {
  chat: ChatSummary;
  onClose: () => void;
}) {
  const { agents, refreshChats, pushToast } = useAppStore();
  const [creatingNew, setCreatingNew] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const memberIds = new Set(chat.members.map((m) => m.agentProfileId));
  const availableAgents = agents.filter((a) => !memberIds.has(a.id));

  const handleAddExisting = async (agent: AgentProfile) => {
    setBusyId(agent.id);
    try {
      await api.addChatMember(chat.id, agent.id);
      await refreshChats();
      pushToast(`已将「${agent.name}」加入群聊`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '添加失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (agentId: string, name: string) => {
    if (chat.members.length <= 1) {
      pushToast('群聊至少需保留 1 位成员', 'error');
      return;
    }
    setBusyId(agentId);
    try {
      await api.removeChatMember(chat.id, agentId);
      await refreshChats();
      pushToast(`已将「${name}」移出群聊`, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '移除失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreatedAndAdd = async (agent: AgentProfile) => {
    try {
      await api.addChatMember(chat.id, agent.id);
      await refreshChats();
      setCreatingNew(false);
      pushToast(`已创建并拉入「${agent.name}」`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '入群失败', 'error');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        className="w-full max-w-lg max-h-[85vh] flex flex-col rounded-xl border p-5 shadow-xl text-xs"
        style={{
          background: 'var(--bg-panel)',
          borderColor: 'var(--border-color)',
        }}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-[#07c160]" />
            <h3 className="text-base font-semibold">
              管理群成员（{chat.members.length} 人）
            </h3>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 hover:bg-black/10 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto pr-1">
          {/* Current Members */}
          <div className="space-y-2">
            <div className="font-semibold">当前群成员</div>
            <div className="space-y-1.5">
              {chat.members.map((m) => {
                const prof = m.profile;
                if (!prof) return null;
                const effTier = computeEffectivePermissionTier(
                  prof.permissionTier,
                  chat.permissionCeiling,
                );
                return (
                  <div
                    key={prof.id}
                    className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2"
                    style={{
                      background: 'var(--bg-sidebar)',
                      borderColor: 'var(--border-color)',
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#07c160]/15 font-semibold text-[#07c160]">
                        {prof.avatar}
                      </div>
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{prof.name}</div>
                        <div
                          className="truncate text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {prof.providerType} · {prof.modelId} ·{' '}
                          {PERMISSION_TIER_LABELS[effTier]}
                        </div>
                      </div>
                    </div>
                    {chat.members.length > 1 && (
                      <button
                        type="button"
                        disabled={busyId === prof.id}
                        onClick={() => void handleRemove(prof.id, prof.name)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium text-red-500 hover:bg-red-500/10 cursor-pointer disabled:opacity-40"
                        style={{ borderColor: 'var(--border-color)' }}
                      >
                        <UserMinus className="h-3 w-3" />
                        <span>移除</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Add Existing or Create New Member */}
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--border-color)' }}>
            <div className="flex items-center justify-between">
              <div className="font-semibold">添加群成员</div>
              {!creatingNew && (
                <button
                  type="button"
                  onClick={() => setCreatingNew(true)}
                  className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium text-white cursor-pointer"
                  style={{ background: 'var(--accent-green)' }}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>创建新成员</span>
                </button>
              )}
            </div>

            {creatingNew && (
              <QuickCreateMemberForm
                submitLabel="创建并加入群聊"
                onCreated={handleCreatedAndAdd}
                onCancel={() => setCreatingNew(false)}
              />
            )}

            {availableAgents.length === 0 ? (
              <div
                className="rounded-lg border border-dashed p-3 text-center text-[11px]"
                style={{
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-muted)',
                }}
              >
                所有已有联系人均已在本群中；可点击右上角「创建新成员」直接新建同源或多引擎成员加入。
              </div>
            ) : (
              <div className="space-y-1.5">
                {availableAgents.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2"
                    style={{ borderColor: 'var(--border-color)' }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-black/5 font-semibold">
                        {a.avatar}
                      </div>
                      <div className="min-w-0">
                        <div className="truncate font-medium">{a.name}</div>
                        <div
                          className="truncate text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {a.providerType} · {a.modelId}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === a.id}
                      onClick={() => void handleAddExisting(a)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium text-[#07c160] hover:bg-[#07c160]/10 cursor-pointer disabled:opacity-40"
                      style={{ borderColor: 'var(--border-color)' }}
                    >
                      <UserPlus className="h-3 w-3" />
                      <span>加入</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
