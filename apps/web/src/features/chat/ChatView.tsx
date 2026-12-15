import { useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  OctagonX,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Users,
} from 'lucide-react';
import type { Message } from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { Composer } from './Composer';
import { ForwardModal } from './ForwardModal';
import { GroupMembersModal } from './GroupMembersModal';
import { MessageBubble } from './MessageBubble';

export function ChatView() {
  const {
    chats,
    activeChatId,
    messagesByChat,
    projects,
    runningRunsByChat,
    rightPanelOpen,
    setRightPanelOpen,
    highlightedMessageId,
    refreshChats,
    refreshProjects,
    loadProjectContext,
    pushToast,
  } = useAppStore();

  const chat = chats.find((c) => c.id === activeChatId) || null;
  const totalRunning = Object.values(runningRunsByChat).reduce(
    (acc, ids) => acc + ids.length,
    0,
  );

  const handleHeaderAbortAll = async () => {
    try {
      const res = await api.abortAll();
      pushToast(`已急停终止 ${res.count} 个运行中任务`, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '急停失败', 'error');
    }
  };
  const messages = chat ? messagesByChat[chat.id] || [] : [];

  const [forwardingMsg, setForwardingMsg] = useState<Message | null>(null);
  const [bindingDirOpen, setBindingDirOpen] = useState(false);
  const [membersModalOpen, setMembersModalOpen] = useState(false);
  const [resettingContext, setResettingContext] = useState(false);
  const [dirInput, setDirInput] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (highlightedMessageId) {
      const target = messagesContainerRef.current?.querySelector(
        `[data-message-id="${highlightedMessageId}"]`,
      );
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat?.id, messages.length, highlightedMessageId]);

  if (!chat) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center text-sm"
        style={{ background: 'var(--bg-chat)', color: 'var(--text-muted)' }}
      >
        请从左侧选择一个会话，或点击「+」新建单聊 / 群聊
      </div>
    );
  }

  const handleBindProject = async (projectId: string | null) => {
    try {
      await api.updateChat(chat.id, { projectId });
      await refreshChats();
      if (projectId) {
        await loadProjectContext(projectId);
      }
      pushToast(projectId ? '已绑定项目工作区' : '已解绑项目工作区', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '绑定失败', 'error');
    }
  };

  const handleBindNewDirectory = async () => {
    let targetPath = dirInput.trim();
    if (!targetPath && window.weagentDesktop?.pickDirectory) {
      const picked = await window.weagentDesktop.pickDirectory();
      if (picked) targetPath = picked;
    }
    if (!targetPath) return;

    try {
      const { project } = await api.createProject(targetPath);
      await refreshProjects();
      await handleBindProject(project.id);
      setDirInput('');
      setBindingDirOpen(false);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '目录无效', 'error');
    }
  };

  const handlePickNativeDir = async () => {
    if (!window.weagentDesktop?.pickDirectory) return;
    const picked = await window.weagentDesktop.pickDirectory();
    if (!picked) return;
    try {
      const { project } = await api.createProject(picked);
      await refreshProjects();
      await handleBindProject(project.id);
      setBindingDirOpen(false);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '目录绑定失败', 'error');
    }
  };

  const handleResetContext = async () => {
    if (resettingContext) return;
    setResettingContext(true);
    try {
      await api.resetChatContext(chat.id);
      await refreshChats();
      pushToast('已清空当前会话上下文，下条消息将开启全新对话', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '清空上下文失败', 'error');
    } finally {
      setResettingContext(false);
    }
  };

  return (
    <div
      className="flex flex-1 min-w-0 flex-col h-full"
      style={{ background: 'var(--bg-chat)' }}
    >
      {/* Top Chat Header */}
      <header
        className="flex h-14 shrink-0 items-center justify-between border-b px-4 app-drag-region"
        style={{
          background: 'var(--bg-chat)',
          borderColor: 'var(--border-color)',
        }}
      >
        <div className="flex items-center gap-3 min-w-0 app-no-drag">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-[15px] font-semibold">{chat.title}</h2>
              {chat.type === 'group' && (
                <button
                  type="button"
                  onClick={() => setMembersModalOpen(true)}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] hover:opacity-80 cursor-pointer"
                  style={{
                    background: 'var(--bg-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                  title="点击管理群成员（添加 / 移除 / 创建新成员）"
                >
                  <Users className="h-3 w-3 text-[#07c160]" />
                  <span>{chat.members.length}人 · 管理成员</span>
                </button>
              )}
            </div>
          </div>

          {/* Project Binder Pill */}
          <div className="relative">
            <button
              onClick={() => setBindingDirOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs cursor-pointer hover:opacity-80"
              style={{
                background: 'var(--bg-panel)',
                borderColor: 'var(--border-color)',
                color: chat.project
                  ? 'var(--text-primary)'
                  : 'var(--text-muted)',
              }}
              title={
                chat.project
                  ? `当前绑定目录：${chat.project.rootPath}`
                  : '点击绑定本地项目目录'
              }
            >
              <FolderOpen className="h-3.5 w-3.5 text-[#07c160]" />
              <span className="max-w-44 truncate">
                {chat.project ? chat.project.name : '绑定本地项目目录'}
              </span>
            </button>

            {bindingDirOpen && (
              <div
                className="absolute left-0 top-9 z-40 w-80 rounded-xl border p-3 shadow-xl text-xs space-y-2.5"
                style={{
                  background: 'var(--bg-panel)',
                  borderColor: 'var(--border-color)',
                }}
              >
                <div className="font-semibold">绑定会话工作区目录</div>

                {projects.length > 0 && (
                  <div className="space-y-1">
                    <div style={{ color: 'var(--text-muted)' }}>选择已有项目：</div>
                    <select
                      value={chat.projectId || ''}
                      onChange={(e) => {
                        void handleBindProject(e.target.value || null);
                        setBindingDirOpen(false);
                      }}
                      className="w-full rounded-md border px-2 py-1.5 outline-none"
                      style={{
                        background: 'var(--bg-input)',
                        borderColor: 'var(--border-color)',
                      }}
                    >
                      <option value="">（不绑定项目）</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} — {p.rootPath}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-color)' }}>
                  <div style={{ color: 'var(--text-muted)' }}>添加新本地目录：</div>
                  <div className="flex gap-1.5">
                    <input
                      value={dirInput}
                      onChange={(e) => setDirInput(e.target.value)}
                      placeholder="/Users/.../my-project"
                      className="flex-1 rounded-md border px-2 py-1.5 outline-none"
                      style={{
                        background: 'var(--bg-input)',
                        borderColor: 'var(--border-color)',
                      }}
                    />
                    <button
                      onClick={() => void handleBindNewDirectory()}
                      className="rounded-md px-2.5 py-1.5 font-medium text-white cursor-pointer"
                      style={{ background: 'var(--accent-green)' }}
                    >
                      绑定
                    </button>
                  </div>
                  {window.weagentDesktop?.isElectron && (
                    <button
                      onClick={() => void handlePickNativeDir()}
                      className="w-full rounded-md border py-1.5 font-medium cursor-pointer hover:bg-black/5"
                      style={{ borderColor: 'var(--border-color)' }}
                    >
                      在 Finder 中选择文件夹...
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {totalRunning > 0 && (
          <button
            onClick={() => void handleHeaderAbortAll()}
            className="mr-1.5 inline-flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700 cursor-pointer app-no-drag"
            title={`急停中止全部 ${totalRunning} 个进行中任务`}
          >
            <OctagonX className="h-3.5 w-3.5" />
            <span>急停 ({totalRunning})</span>
          </button>
        )}

        <div className="flex items-center gap-1 app-no-drag shrink-0">
          <button
            type="button"
            disabled={resettingContext}
            onClick={() => void handleResetContext()}
            className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] hover:bg-black/5 cursor-pointer disabled:opacity-50"
            style={{
              borderColor: 'var(--border-color)',
              color: 'var(--text-secondary)',
            }}
            title="清空当前会话的上下文记忆与底层会话，避免旧任务残留干扰"
          >
            <RotateCcw className="h-3 w-3" />
            <span>{resettingContext ? '清空中...' : '清空上下文'}</span>
          </button>

          <button
            onClick={() => setRightPanelOpen(!rightPanelOpen)}
            className="rounded-md p-1.5 hover:bg-black/5 cursor-pointer"
            title={rightPanelOpen ? '收起右侧项目面板' : '展开右侧项目面板'}
          >
            {rightPanelOpen ? (
              <PanelRightClose className="h-4 w-4" />
            ) : (
              <PanelRightOpen className="h-4 w-4" />
            )}
          </button>
        </div>
      </header>

      {/* Messages Scroll Area */}
      <div
        ref={messagesContainerRef}
        className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-5 py-3"
      >
        {messages.map((msg) => (
          <div
            key={msg.id}
            data-message-id={msg.id}
            className={
              highlightedMessageId === msg.id
                ? 'rounded-xl ring-2 ring-[#07c160]/70 bg-[#07c160]/5 px-1 transition-all duration-300'
                : ''
            }
          >
            <MessageBubble
              message={msg}
              members={chat.members}
              projectId={chat.projectId}
              onForward={(m) => setForwardingMsg(m)}
            />
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <Composer chat={chat} />

      {forwardingMsg && (
        <ForwardModal
          message={forwardingMsg}
          sourceProjectId={chat.projectId}
          onClose={() => setForwardingMsg(null)}
        />
      )}

      {membersModalOpen && chat.type === 'group' && (
        <GroupMembersModal
          chat={chat}
          onClose={() => setMembersModalOpen(false)}
        />
      )}
    </div>
  );
}
