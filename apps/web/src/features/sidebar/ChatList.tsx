import { useState } from 'react';
import {
  Folder,
  MessageSquarePlus,
  Pin,
  Plus,
  Radar,
  Search,
  Trash2,
  Users,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { CreateChatModal } from './CreateChatModal';

export function ChatList() {
  const {
    chats,
    activeChatId,
    selectChat,
    runningRunsByChat,
    pendingApprovalsByChat,
    draftsByChat,
    clearChatDraft,
    refreshChats,
    setDiscoveryModalOpen,
    pushToast,
  } = useAppStore();

  const [query, setQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'direct' | 'group' | null>(null);

  const filtered = chats.filter((c) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      c.title.toLowerCase().includes(q) ||
      (c.project?.name || '').toLowerCase().includes(q) ||
      (c.lastMessagePreview || '').toLowerCase().includes(q)
    );
  });

  const handleTogglePin = async (
    e: React.MouseEvent,
    chatId: string,
    pinned: boolean,
  ) => {
    e.stopPropagation();
    await api.updateChat(chatId, { pinned: !pinned });
    await refreshChats();
  };

  const handleDeleteChat = async (e: React.MouseEvent, chatId: string) => {
    e.stopPropagation();
    await api.deleteChat(chatId);
    clearChatDraft(chatId);
    await refreshChats();
    pushToast('会话已删除', 'info');
  };

  return (
    <div
      className="flex h-full w-68 shrink-0 flex-col border-r select-none"
      style={{
        background: 'var(--bg-sidebar)',
        borderColor: 'var(--border-color)',
      }}
    >
      {/* Search + Add Bar */}
      <div
        className="flex items-center gap-2 px-3 pt-4 pb-2.5 border-b app-drag-region"
        style={{ borderColor: 'var(--border-color)' }}
      >
        <div
          className="flex flex-1 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs app-no-drag"
          style={{ background: 'var(--bg-subtle)' }}
        >
          <Search
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: 'var(--text-muted)' }}
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索会话或项目"
            className="w-full bg-transparent outline-none"
            style={{ color: 'var(--text-primary)' }}
          />
        </div>

        <div className="relative app-no-drag">
          <button
            onClick={() => setMenuOpen((v) => !v)}
            className="flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer hover:opacity-80"
            style={{
              background: 'var(--bg-subtle)',
              color: 'var(--text-primary)',
            }}
            title="发起新对话 / 群聊"
          >
            <Plus className="h-4 w-4" />
          </button>

          {menuOpen && (
            <div
              className="absolute right-0 top-9 z-30 w-36 rounded-lg border py-1 shadow-lg text-xs"
              style={{
                background: 'var(--bg-panel)',
                borderColor: 'var(--border-color)',
              }}
            >
              <button
                onClick={() => {
                  setMenuOpen(false);
                  setModalMode('direct');
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-black/5 cursor-pointer"
              >
                <MessageSquarePlus className="h-3.5 w-3.5 text-[#07c160]" />
                <span>新建单聊</span>
              </button>
              <button
                onClick={() => {
                  setMenuOpen(false);
                  setModalMode('group');
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-black/5 cursor-pointer"
              >
                <Users className="h-3.5 w-3.5 text-[#07c160]" />
                <span>发起群聊</span>
              </button>
              <button
                onClick={() => {
                  setMenuOpen(false);
                  setDiscoveryModalOpen(true);
                }}
                className="flex w-full items-center gap-2 border-t px-3 py-2 text-left hover:bg-black/5 cursor-pointer"
                style={{ borderColor: 'var(--border-color)' }}
              >
                <Radar className="h-3.5 w-3.5 text-[#07c160]" />
                <span>扫描本机 AI</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Chat List */}
      <div className="flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div
            className="px-4 py-10 text-center text-xs"
            style={{ color: 'var(--text-muted)' }}
          >
            暂无匹配会话，点击右上角「+」创建
          </div>
        ) : (
          filtered.map((chat) => {
            const active = chat.id === activeChatId;
            const runningCount = (runningRunsByChat[chat.id] || []).length;
            const pendingApprovalCount = (
              pendingApprovalsByChat[chat.id] || []
            ).length;
            const draftText = !active
              ? (draftsByChat[chat.id]?.text || '').trim()
              : '';
            const firstMember = chat.members[0]?.profile;

            return (
              <div
                key={chat.id}
                onClick={() => void selectChat(chat.id)}
                className="group relative flex items-center gap-2.5 px-3 py-2.5 cursor-pointer transition-colors"
                style={{
                  background: active
                    ? 'var(--bg-sidebar-active)'
                    : chat.pinned
                      ? 'rgba(7, 193, 96, 0.04)'
                      : 'transparent',
                }}
              >
                {/* Avatar */}
                <div className="relative shrink-0">
                  {chat.type === 'group' ? (
                    <div className="grid h-10 w-10 grid-cols-2 gap-0.5 rounded-md bg-neutral-300/60 p-0.5 overflow-hidden">
                      {chat.members.slice(0, 4).map((m) => (
                        <div
                          key={m.agentProfileId}
                          className="flex items-center justify-center rounded-[2px] bg-[#07c160] text-[9px] font-bold text-white"
                        >
                          {m.profile?.avatar || 'A'}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div
                      className="flex h-10 w-10 items-center justify-center rounded-md text-sm font-bold text-white"
                      style={{
                        background:
                          firstMember?.kind === 'chat' ? '#3b82f6' : '#07c160',
                      }}
                    >
                      {firstMember?.avatar || 'AI'}
                    </div>
                  )}

                  {pendingApprovalCount > 0 ? (
                    <span
                      className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold text-white animate-pulse"
                      title={`${pendingApprovalCount} 项待审批`}
                    >
                      !
                    </span>
                  ) : (
                    chat.unreadCount > 0 &&
                    !active && (
                      <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#fa5151] px-1 text-[10px] font-semibold text-white">
                        {chat.unreadCount > 99 ? '99+' : chat.unreadCount}
                      </span>
                    )
                  )}

                  {runningCount > 0 && (
                    <span
                      className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white bg-[#07c160] animate-pulse"
                      title="正在流式运行中"
                    />
                  )}
                </div>

                {/* Title & Preview */}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate text-[13px] font-medium">
                        {chat.title}
                      </span>
                      {pendingApprovalCount > 0 && (
                        <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-amber-600">
                          待审批 {pendingApprovalCount}
                        </span>
                      )}
                    </div>
                    <span
                      className="shrink-0 text-[10px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {new Date(chat.updatedAt).toLocaleTimeString('zh-CN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>

                  <div className="mt-0.5 flex items-center gap-1.5">
                    {chat.project && (
                      <span
                        className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.2 text-[10px]"
                        style={{
                          background: 'var(--bg-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <Folder className="h-2.5 w-2.5" />
                        {chat.project.name}
                      </span>
                    )}
                    <span
                      className="truncate text-[11px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {runningCount > 0 ? (
                        '正在思考与生成...'
                      ) : draftText ? (
                        <>
                          <span className="font-medium text-[#fa5151]">
                            [草稿]{' '}
                          </span>
                          <span>{draftText}</span>
                        </>
                      ) : (
                        chat.lastMessagePreview || '点击开始对话'
                      )}
                    </span>
                  </div>
                </div>

                {/* Hover Actions */}
                <div className="hidden group-hover:flex items-center gap-1 shrink-0">
                  <button
                    onClick={(e) => handleTogglePin(e, chat.id, chat.pinned)}
                    className="rounded p-1 hover:bg-black/10 cursor-pointer"
                    title={chat.pinned ? '取消置顶' : '置顶会话'}
                  >
                    <Pin
                      className={`h-3 w-3 ${
                        chat.pinned ? 'text-[#07c160]' : 'text-neutral-400'
                      }`}
                    />
                  </button>
                  <button
                    onClick={(e) => handleDeleteChat(e, chat.id)}
                    className="rounded p-1 text-neutral-400 hover:bg-red-500/10 hover:text-red-500 cursor-pointer"
                    title="删除会话"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {modalMode && (
        <CreateChatModal mode={modalMode} onClose={() => setModalMode(null)} />
      )}
    </div>
  );
}
