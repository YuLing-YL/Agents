import { useState } from 'react';
import { FolderGit2, FolderPlus, Trash2 } from 'lucide-react';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

export function ProjectsView() {
  const { projects, chats, refreshProjects, refreshChats, selectChat, pushToast } =
    useAppStore();
  const [rootPath, setRootPath] = useState('');
  const [name, setName] = useState('');

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rootPath.trim()) return;
    try {
      await api.createProject(rootPath.trim(), name.trim() || undefined);
      await refreshProjects();
      setRootPath('');
      setName('');
      pushToast('项目工作区已添加', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '添加失败', 'error');
    }
  };

  const handleDelete = async (id: string) => {
    await api.deleteProject(id);
    await refreshProjects();
    await refreshChats();
    pushToast('项目工作区已移除', 'info');
  };

  return (
    <div
      className="flex-1 overflow-y-auto p-6"
      style={{ background: 'var(--bg-chat)' }}
    >
      <div className="mx-auto max-w-4xl space-y-5">
        <div className="app-drag-region pt-1">
          <h1 className="text-lg font-semibold app-no-drag">项目工作区</h1>
          <p className="mt-0.5 text-xs app-no-drag" style={{ color: 'var(--text-muted)' }}>
            绑定同一本地目录的多个对话会自动共享右侧「项目产物库」，而对话上下文依然严格隔离
          </p>
        </div>

        <form
          onSubmit={handleAdd}
          className="flex flex-wrap items-center gap-2 rounded-xl border p-3 text-xs"
          style={{
            background: 'var(--bg-panel)',
            borderColor: 'var(--border-color)',
          }}
        >
          <input
            value={rootPath}
            onChange={(e) => setRootPath(e.target.value)}
            placeholder="输入本地项目目录绝对路径，例如 /Users/yuling/code/Agents"
            className="flex-1 min-w-60 rounded-lg border px-3 py-2 outline-none"
            style={{
              background: 'var(--bg-input)',
              borderColor: 'var(--border-color)',
            }}
          />
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="别名（可选）"
            className="w-40 rounded-lg border px-3 py-2 outline-none"
            style={{
              background: 'var(--bg-input)',
              borderColor: 'var(--border-color)',
            }}
          />
          {window.weagentDesktop?.isElectron && (
            <button
              type="button"
              onClick={async () => {
                const picked = await window.weagentDesktop?.pickDirectory();
                if (picked) setRootPath(picked);
              }}
              className="rounded-lg border px-3 py-2 cursor-pointer"
              style={{ borderColor: 'var(--border-color)' }}
            >
              选择目录
            </button>
          )}
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-medium text-white cursor-pointer"
            style={{ background: 'var(--accent-green)' }}
          >
            <FolderPlus className="h-3.5 w-3.5" />
            <span>注册项目</span>
          </button>
        </form>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {projects.map((p) => {
            const linkedChats = chats.filter((c) => c.projectId === p.id);
            return (
              <div
                key={p.id}
                className="rounded-xl border p-4 text-xs space-y-2.5 shadow-xs"
                style={{
                  background: 'var(--bg-panel)',
                  borderColor: 'var(--border-color)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FolderGit2 className="h-5 w-5 shrink-0 text-[#07c160]" />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold">
                        {p.name}
                      </div>
                      <div
                        className="truncate text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                        title={p.rootPath}
                      >
                        {p.rootPath}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => void handleDelete(p.id)}
                    className="rounded p-1 text-neutral-400 hover:text-red-500 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {linkedChats.length === 0 ? (
                    <span style={{ color: 'var(--text-muted)' }}>
                      暂无关联对话
                    </span>
                  ) : (
                    linkedChats.map((c) => (
                      <button
                        key={c.id}
                        onClick={() => void selectChat(c.id)}
                        className="rounded-md border px-2 py-0.5 text-[11px] hover:bg-black/5 cursor-pointer"
                        style={{ borderColor: 'var(--border-color)' }}
                      >
                        {c.title}
                      </button>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
