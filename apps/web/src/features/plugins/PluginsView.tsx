import { useState } from 'react';
import {
  Download,
  FolderPlus,
  Plus,
  Puzzle,
  Trash2,
  X,
} from 'lucide-react';
import type { PluginRecord } from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

const SOURCE_LABELS: Record<string, string> = {
  antigravity: 'Antigravity',
  claude: 'Claude Code',
  codex: 'Codex',
  workbuddy: 'WorkBuddy',
  agents_skills: 'Agent Skills',
  local_dir: '本地目录',
};

function getSourceClient(p: PluginRecord): string {
  const meta = p.manifest.metadata as { sourceClient?: string } | undefined;
  if (meta?.sourceClient && SOURCE_LABELS[meta.sourceClient]) {
    return meta.sourceClient;
  }
  if (p.sourceType === 'local_dir') return 'local_dir';
  if (p.sourceType === 'imported') return 'antigravity';
  return 'manual';
}

function getSourceBadgeLabel(p: PluginRecord): string {
  const key = getSourceClient(p);
  return SOURCE_LABELS[key] || (p.sourceType === 'json_form' ? '手动配置' : p.sourceType);
}

export function PluginsView() {
  const { plugins, refreshPlugins, pushToast } = useAppStore();

  const [importing, setImporting] = useState(false);
  const [filterKind, setFilterKind] = useState<'all' | 'mcp_server' | 'skill'>('all');
  const [filterSource, setFilterSource] = useState<string>('all');
  const [jsonModalOpen, setJsonModalOpen] = useState(false);
  const [dirModalOpen, setDirModalOpen] = useState(false);

  // JSON form state
  const [kind, setKind] = useState<'mcp_server' | 'skill'>('mcp_server');
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [command, setCommand] = useState('npx');
  const [argsText, setArgsText] = useState('-y @modelcontextprotocol/server-everything');
  const [httpUrl, setHttpUrl] = useState('https://');
  const [skillContent, setSkillContent] = useState('');
  const [description, setDescription] = useState('');

  // Local dir form state
  const [dirPath, setDirPath] = useState('');
  const [dirName, setDirName] = useState('');

  const handleImportAllLocal = async () => {
    setImporting(true);
    try {
      const res = await api.importAllLocalPlugins();
      await refreshPlugins();
      const sourceBreakdown = res.bySource
        ? Object.entries(res.bySource)
            .map(([k, v]) => `${SOURCE_LABELS[k] || k}:${v.imported + v.updated}`)
            .join('、')
        : '';
      pushToast(
        `扫描导入完成：新增 ${res.imported} 个，更新 ${res.updated} 个${sourceBreakdown ? `（${sourceBreakdown}）` : ''}（只读扫描，未改动本机配置）`,
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '导入失败', 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleCreateJson = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (kind === 'mcp_server') {
        await api.createPlugin({
          name,
          kind: 'mcp_server',
          sourceType: 'json_form',
          manifest: {
            description,
            mcp:
              transport === 'http'
                ? { transport: 'http', url: httpUrl.trim() }
                : {
                    transport: 'stdio',
                    command: command.trim(),
                    args: argsText.trim() ? argsText.trim().split(/\s+/) : [],
                  },
          },
        });
      } else {
        await api.createPlugin({
          name,
          kind: 'skill',
          sourceType: 'json_form',
          manifest: {
            description,
            skill: {
              skillName: name.trim(),
              description,
              inlineContent: skillContent,
            },
          },
        });
      }
      await refreshPlugins();
      setJsonModalOpen(false);
      setName('');
      setDescription('');
      setSkillContent('');
      pushToast('插件已添加至插件库', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '添加失败', 'error');
    }
  };

  const handleImportLocalDir = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.importLocalDirPlugin(dirPath.trim(), dirName.trim() || undefined);
      await refreshPlugins();
      setDirModalOpen(false);
      setDirPath('');
      setDirName('');
      pushToast('本地目录插件已添加', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '导入目录失败', 'error');
    }
  };

  const handleToggleEnabled = async (id: string, enabled: boolean) => {
    await api.updatePlugin(id, { enabled: !enabled });
    await refreshPlugins();
  };

  const handleDelete = async (id: string) => {
    await api.deletePlugin(id);
    await refreshPlugins();
    pushToast('插件已删除', 'info');
  };

  const presentSources = Array.from(
    new Set(plugins.map((p) => getSourceClient(p))),
  );
  const filteredPlugins = plugins.filter((p) => {
    if (filterKind !== 'all' && p.kind !== filterKind) return false;
    if (filterSource !== 'all' && getSourceClient(p) !== filterSource) {
      return false;
    }
    return true;
  });

  return (
    <div
      className="flex-1 overflow-y-auto p-6"
      style={{ background: 'var(--bg-chat)' }}
    >
      <div className="mx-auto max-w-4xl space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 app-drag-region pt-1">
          <div className="app-no-drag">
            <h1 className="text-lg font-semibold">插件中心（隔离注入库）</h1>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              所有插件按 Agent 实例或当前会话隔离注入，绝不污染本机 ~/.gemini / ~/.claude / ~/.codex / ~/.workbuddy 全局配置
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs app-no-drag">
            <button
              onClick={handleImportAllLocal}
              disabled={importing}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 font-medium cursor-pointer hover:bg-black/5"
              style={{
                background: 'var(--bg-panel)',
                borderColor: 'var(--border-color)',
              }}
              title="只读扫描本机 Antigravity / Claude Code / Codex / WorkBuddy / ~/.agents/skills"
            >
              <Download className="h-3.5 w-3.5 text-[#07c160]" />
              <span>
                {importing ? '扫描中...' : '一键导入本机插件/Skills'}
              </span>
            </button>
            <button
              onClick={() => setDirModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 font-medium cursor-pointer hover:bg-black/5"
              style={{
                background: 'var(--bg-panel)',
                borderColor: 'var(--border-color)',
              }}
            >
              <FolderPlus className="h-3.5 w-3.5 text-[#07c160]" />
              <span>本地目录添加</span>
            </button>
            <button
              onClick={() => setJsonModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 font-medium text-white cursor-pointer"
              style={{ background: 'var(--accent-green)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>表单添加 MCP / Skill</span>
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        {plugins.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {[
              { id: 'all' as const, label: `全部 (${plugins.length})` },
              {
                id: 'mcp_server' as const,
                label: `MCP (${plugins.filter((p) => p.kind === 'mcp_server').length})`,
              },
              {
                id: 'skill' as const,
                label: `Skills (${plugins.filter((p) => p.kind === 'skill').length})`,
              },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilterKind(item.id)}
                className={`rounded-full px-2.5 py-1 font-medium cursor-pointer border ${
                  filterKind === item.id ? 'border-[#07c160] text-[#07c160]' : ''
                }`}
                style={{
                  background: 'var(--bg-panel)',
                  borderColor:
                    filterKind === item.id ? '#07c160' : 'var(--border-color)',
                }}
              >
                {item.label}
              </button>
            ))}

            {presentSources.length > 1 && (
              <>
                <span className="mx-1 h-3 w-px" style={{ background: 'var(--border-color)' }} />
                <button
                  type="button"
                  onClick={() => setFilterSource('all')}
                  className={`rounded-full px-2.5 py-1 cursor-pointer border ${
                    filterSource === 'all' ? 'border-[#07c160] text-[#07c160]' : ''
                  }`}
                  style={{
                    background: 'var(--bg-panel)',
                    borderColor:
                      filterSource === 'all' ? '#07c160' : 'var(--border-color)',
                  }}
                >
                  全部来源
                </button>
                {presentSources.map((src) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setFilterSource(src)}
                    className={`rounded-full px-2.5 py-1 cursor-pointer border ${
                      filterSource === src ? 'border-[#07c160] text-[#07c160]' : ''
                    }`}
                    style={{
                      background: 'var(--bg-panel)',
                      borderColor:
                        filterSource === src ? '#07c160' : 'var(--border-color)',
                    }}
                  >
                    {SOURCE_LABELS[src] || '手动配置'}
                  </button>
                ))}
              </>
            )}
          </div>
        )}

        {/* Plugin Cards */}
        {plugins.length === 0 ? (
          <div
            className="rounded-xl border border-dashed p-12 text-center text-sm"
            style={{
              background: 'var(--bg-panel)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-muted)',
            }}
          >
            暂无插件。点击右上角「一键导入本机插件/Skills」或手动添加。
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredPlugins.map((p) => (
              <div
                key={p.id}
                className="flex flex-col justify-between rounded-xl border p-4 text-xs shadow-xs"
                style={{
                  background: 'var(--bg-panel)',
                  borderColor: 'var(--border-color)',
                }}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#07c160]/12 text-[#07c160]">
                        <Puzzle className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold">{p.name}</div>
                        <div
                          className="text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {p.kind === 'mcp_server'
                            ? `MCP (${p.manifest.mcp?.transport || 'stdio'})`
                            : 'Markdown Skill'}{' '}
                          · {getSourceBadgeLabel(p)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={p.enabled}
                        onChange={() => void handleToggleEnabled(p.id, p.enabled)}
                        title="全局启停"
                      />
                      <button
                        onClick={() => void handleDelete(p.id)}
                        className="rounded p-1 text-neutral-400 hover:text-red-500 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {p.manifest.description && (
                    <p
                      className="mt-2.5 line-clamp-2 leading-relaxed"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {p.manifest.description}
                    </p>
                  )}
                </div>

                {p.sourceUri && (
                  <div
                    className="mt-3 truncate border-t pt-2 text-[10px]"
                    style={{
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-muted)',
                    }}
                    title={p.sourceUri}
                  >
                    {p.sourceUri}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* JSON Form Modal */}
      {jsonModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div
            className="w-full max-w-lg rounded-xl border p-5 shadow-xl text-xs"
            style={{
              background: 'var(--bg-panel)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-semibold">添加 MCP Server / Skill</h3>
              <button
                onClick={() => setJsonModalOpen(false)}
                className="rounded p-1 hover:bg-black/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateJson} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-medium">插件类型</label>
                  <select
                    value={kind}
                    onChange={(e) =>
                      setKind(e.target.value as 'mcp_server' | 'skill')
                    }
                    className="w-full rounded-lg border px-2.5 py-2 outline-none"
                    style={{
                      background: 'var(--bg-input)',
                      borderColor: 'var(--border-color)',
                    }}
                  >
                    <option value="mcp_server">MCP Server 工具服务</option>
                    <option value="skill">Markdown Skill 技能包</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-medium">插件名称</label>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：postgres-mcp 或 code-review"
                    className="w-full rounded-lg border px-2.5 py-2 outline-none"
                    style={{
                      background: 'var(--bg-input)',
                      borderColor: 'var(--border-color)',
                    }}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium">简介说明</label>
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="用途描述"
                  className="w-full rounded-lg border px-2.5 py-2 outline-none"
                  style={{
                    background: 'var(--bg-input)',
                    borderColor: 'var(--border-color)',
                  }}
                />
              </div>

              {kind === 'mcp_server' ? (
                <>
                  <div>
                    <label className="mb-1 block font-medium">传输协议</label>
                    <select
                      value={transport}
                      onChange={(e) =>
                        setTransport(e.target.value as 'stdio' | 'http')
                      }
                      className="w-full rounded-lg border px-2.5 py-2 outline-none"
                      style={{
                        background: 'var(--bg-input)',
                        borderColor: 'var(--border-color)',
                      }}
                    >
                      <option value="stdio">Stdio 本地命令</option>
                      <option value="http">HTTP / Streamable HTTP</option>
                    </select>
                  </div>
                  {transport === 'stdio' ? (
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="mb-1 block font-medium">Command</label>
                        <input
                          required
                          value={command}
                          onChange={(e) => setCommand(e.target.value)}
                          className="w-full rounded-lg border px-2.5 py-2 outline-none"
                          style={{
                            background: 'var(--bg-input)',
                            borderColor: 'var(--border-color)',
                          }}
                        />
                      </div>
                      <div className="col-span-2">
                        <label className="mb-1 block font-medium">
                          Args（空格分隔）
                        </label>
                        <input
                          value={argsText}
                          onChange={(e) => setArgsText(e.target.value)}
                          className="w-full rounded-lg border px-2.5 py-2 outline-none"
                          style={{
                            background: 'var(--bg-input)',
                            borderColor: 'var(--border-color)',
                          }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label className="mb-1 block font-medium">Server URL</label>
                      <input
                        required
                        value={httpUrl}
                        onChange={(e) => setHttpUrl(e.target.value)}
                        className="w-full rounded-lg border px-2.5 py-2 outline-none"
                        style={{
                          background: 'var(--bg-input)',
                          borderColor: 'var(--border-color)',
                        }}
                      />
                    </div>
                  )}
                </>
              ) : (
                <div>
                  <label className="mb-1 block font-medium">
                    Skill 规则正文（Markdown）
                  </label>
                  <textarea
                    required
                    rows={5}
                    value={skillContent}
                    onChange={(e) => setSkillContent(e.target.value)}
                    placeholder="输入 Skill 指导规范..."
                    className="w-full rounded-lg border px-2.5 py-2 outline-none"
                    style={{
                      background: 'var(--bg-input)',
                      borderColor: 'var(--border-color)',
                    }}
                  />
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setJsonModalOpen(false)}
                  className="rounded-lg border px-4 py-2 cursor-pointer"
                  style={{ borderColor: 'var(--border-color)' }}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="rounded-lg px-4 py-2 font-medium text-white cursor-pointer"
                  style={{ background: 'var(--accent-green)' }}
                >
                  添加
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Local Dir Modal */}
      {dirModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div
            className="w-full max-w-md rounded-xl border p-5 shadow-xl text-xs"
            style={{
              background: 'var(--bg-panel)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-semibold">从本地目录添加插件</h3>
              <button
                onClick={() => setDirModalOpen(false)}
                className="rounded p-1 hover:bg-black/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleImportLocalDir} className="space-y-3">
              <div>
                <label className="mb-1 block font-medium">
                  本地插件目录（包含 SKILL.md、plugin.json 或 mcp.json）
                </label>
                <div className="flex gap-2">
                  <input
                    required
                    value={dirPath}
                    onChange={(e) => setDirPath(e.target.value)}
                    placeholder="/Users/.../my-skill"
                    className="flex-1 rounded-lg border px-2.5 py-2 outline-none"
                    style={{
                      background: 'var(--bg-input)',
                      borderColor: 'var(--border-color)',
                    }}
                  />
                  {window.weagentDesktop?.isElectron && (
                    <button
                      type="button"
                      onClick={async () => {
                        const p = await window.weagentDesktop?.pickDirectory();
                        if (p) setDirPath(p);
                      }}
                      className="rounded-lg border px-2.5 py-2 cursor-pointer"
                      style={{ borderColor: 'var(--border-color)' }}
                    >
                      选择
                    </button>
                  )}
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium">显示名称（可选）</label>
                <input
                  value={dirName}
                  onChange={(e) => setDirName(e.target.value)}
                  placeholder="留空自动读取清单名称"
                  className="w-full rounded-lg border px-2.5 py-2 outline-none"
                  style={{
                    background: 'var(--bg-input)',
                    borderColor: 'var(--border-color)',
                  }}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDirModalOpen(false)}
                  className="rounded-lg border px-4 py-2 cursor-pointer"
                  style={{ borderColor: 'var(--border-color)' }}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="rounded-lg px-4 py-2 font-medium text-white cursor-pointer"
                  style={{ background: 'var(--accent-green)' }}
                >
                  导入
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
