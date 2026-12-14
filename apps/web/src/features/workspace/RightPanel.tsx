import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  File,
  FileCode2,
  Folder,
  FolderOpen,
  Quote,
  RefreshCw,
  Shield,
  Sliders,
  Trash2,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react';
import {
  PERMISSION_TIER_LABELS,
  computeEffectivePermissionTier,
  type AgentProfile,
  type Artifact,
  type FileTreeNode,
  type PermissionTier,
} from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { QuickCreateMemberForm } from '../contacts/QuickCreateMemberForm';

function FileTreeItem({ node, depth = 0 }: { node: FileTreeNode; depth?: number }) {
  const [open, setOpen] = useState(depth < 1);

  if (node.type === 'directory') {
    return (
      <div>
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-xs hover:bg-black/5 cursor-pointer"
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
        >
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 opacity-60" />
          )}
          <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
          <span className="truncate">{node.name}</span>
        </button>
        {open &&
          node.children?.map((child) => (
            <FileTreeItem key={child.path} node={child} depth={depth + 1} />
          ))}
      </div>
    );
  }

  return (
    <div
      className="flex items-center gap-1.5 rounded px-1.5 py-1 text-xs hover:bg-black/5"
      style={{ paddingLeft: `${depth * 12 + 20}px` }}
      title={node.relativePath}
    >
      <File className="h-3.5 w-3.5 shrink-0 opacity-50" />
      <span className="truncate">{node.name}</span>
    </div>
  );
}

export function RightPanel() {
  const {
    chats,
    activeChatId,
    rightPanelOpen,
    rightTab,
    setRightTab,
    artifactsByProject,
    filesByProject,
    plugins,
    agents,
    agentBindingsByAgent,
    loadProjectContext,
    loadAgentBindings,
    addQuotedArtifact,
    refreshChats,
    pushToast,
  } = useAppStore();

  const [previewArtifact, setPreviewArtifact] = useState<Artifact | null>(null);
  const [addMemberId, setAddMemberId] = useState('');
  const [creatingMember, setCreatingMember] = useState(false);

  const chat = chats.find((c) => c.id === activeChatId) || null;

  useEffect(() => {
    if (!chat) return;
    if (chat.projectId) {
      void loadProjectContext(chat.projectId);
    }
    for (const m of chat.members) {
      if (!agentBindingsByAgent[m.agentProfileId]) {
        void loadAgentBindings(m.agentProfileId);
      }
    }
  }, [chat?.id, chat?.projectId]);

  if (!rightPanelOpen || !chat) return null;

  const projectArtifacts = chat.projectId
    ? artifactsByProject[chat.projectId] || []
    : [];
  const projectFiles = chat.projectId ? filesByProject[chat.projectId] || [] : [];

  const handleDeleteArtifact = async (artifactId: string) => {
    await api.deleteArtifact(artifactId);
    if (chat.projectId) {
      await loadProjectContext(chat.projectId);
    }
  };

  const handleToggleSessionPlugin = async (
    agentId: string,
    pluginId: string,
    currentlyEffective: boolean,
    isBaseEnabled: boolean,
  ) => {
    const member = chat.members.find((m) => m.agentProfileId === agentId);
    if (!member) return;
    const enabledSet = new Set(member.pluginOverrides.enabledPluginIds || []);
    const disabledSet = new Set(member.pluginOverrides.disabledPluginIds || []);

    if (currentlyEffective) {
      enabledSet.delete(pluginId);
      if (isBaseEnabled) disabledSet.add(pluginId);
    } else {
      disabledSet.delete(pluginId);
      if (!isBaseEnabled) enabledSet.add(pluginId);
    }

    try {
      await api.setMemberPluginOverrides(chat.id, agentId, {
        enabledPluginIds: Array.from(enabledSet),
        disabledPluginIds: Array.from(disabledSet),
      });
      await refreshChats();
      pushToast('已更新当前会话临时插件覆写（不影响全局配置）', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '更新失败', 'error');
    }
  };

  const handlePromotePluginToDefault = async (
    agentId: string,
    pluginId: string,
    pluginName: string,
  ) => {
    const existing = agentBindingsByAgent[agentId] || [];
    const merged = existing
      .filter((b) => b.enabled)
      .map((b) => ({
        pluginId: b.pluginId,
        enabled: true,
        trustPolicy: b.trustPolicy,
      }));
    if (!merged.some((m) => m.pluginId === pluginId)) {
      merged.push({
        pluginId,
        enabled: true,
        trustPolicy: 'inherit',
      });
    }
    try {
      await api.setAgentPlugins(agentId, { bindings: merged });
      await loadAgentBindings(agentId);
      pushToast(`已将「${pluginName}」保存为该联系人全局默认插件`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存默认失败', 'error');
    }
  };

  const handleCeilingChange = async (ceiling: PermissionTier) => {
    await api.updateChat(chat.id, { permissionCeiling: ceiling });
    await refreshChats();
    pushToast(`会话权限上限已调整为「${PERMISSION_TIER_LABELS[ceiling]}」`, 'success');
  };

  const handleMaxHopsChange = async (maxHops: number) => {
    try {
      await api.updateChat(chat.id, { maxHops });
      await refreshChats();
      pushToast(`群聊最大自动接力轮次已调整为 ${maxHops} 轮`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '设置更新失败', 'error');
    }
  };

  const handleAddMember = async () => {
    if (!addMemberId) return;
    try {
      await api.addChatMember(chat.id, addMemberId);
      await refreshChats();
      setAddMemberId('');
      pushToast('已拉入群成员', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '添加失败', 'error');
    }
  };

  const handleRemoveMember = async (agentId: string, name: string) => {
    if (chat.members.length <= 1) {
      pushToast('群聊至少需保留 1 位成员', 'error');
      return;
    }
    try {
      await api.removeChatMember(chat.id, agentId);
      await refreshChats();
      pushToast(`已将「${name}」移出群聊`, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '移出失败', 'error');
    }
  };

  const handleCreatedAndAddMember = async (agent: AgentProfile) => {
    try {
      await api.addChatMember(chat.id, agent.id);
      await refreshChats();
      setCreatingMember(false);
      pushToast(`已创建并拉入「${agent.name}」`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '添加失败', 'error');
    }
  };

  const availableToAdd = agents.filter(
    (a) => !chat.members.some((m) => m.agentProfileId === a.id),
  );

  return (
    <aside
      className="flex h-full w-80 shrink-0 flex-col border-l select-none"
      style={{
        background: 'var(--bg-panel)',
        borderColor: 'var(--border-color)',
      }}
    >
      {/* Tabs */}
      <div
        className="flex h-14 shrink-0 items-center gap-1 border-b px-2.5 text-xs"
        style={{ borderColor: 'var(--border-color)' }}
      >
        {[
          { id: 'artifacts' as const, label: '项目产物库', icon: FileCode2 },
          { id: 'files' as const, label: '目录树', icon: FolderOpen },
          { id: 'settings' as const, label: '成员与插件', icon: Sliders },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = rightTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setRightTab(tab.id)}
              className="flex flex-1 items-center justify-center gap-1 rounded-md py-1.5 font-medium cursor-pointer transition-colors"
              style={{
                background: active ? 'var(--bg-subtle)' : 'transparent',
                color: active ? 'var(--accent-green)' : 'var(--text-secondary)',
              }}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-3 text-xs">
        {rightTab === 'artifacts' && (
          <div className="space-y-2.5">
            {!chat.projectId ? (
              <div
                className="rounded-lg border border-dashed p-5 text-center leading-relaxed"
                style={{
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-muted)',
                }}
              >
                当前会话尚未绑定本地项目目录。
                <br />
                在顶部栏绑定相同项目后，多个对话产出的文档与文件清单将在此共享。
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between">
                  <span style={{ color: 'var(--text-secondary)' }}>
                    同项目跨对话共享产物（{projectArtifacts.length}）
                  </span>
                  <button
                    onClick={() => void loadProjectContext(chat.projectId!)}
                    className="rounded p-1 hover:bg-black/5 cursor-pointer"
                    title="刷新产物库"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </div>

                {projectArtifacts.length === 0 ? (
                  <div
                    className="py-8 text-center"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    暂无共享产物。
                    <br />
                    Agent 修改文件后会自动沉淀清单，也可悬停消息点击「存产物」。
                  </div>
                ) : (
                  projectArtifacts.map((art) => (
                    <div
                      key={art.id}
                      className="rounded-lg border p-2.5 space-y-1.5"
                      style={{
                        background: 'var(--bg-sidebar)',
                        borderColor: 'var(--border-color)',
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-medium leading-snug">
                          {art.title}
                        </div>
                        <span
                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                          style={{
                            background: 'var(--bg-panel)',
                            color: 'var(--text-muted)',
                          }}
                        >
                          {art.type}
                        </span>
                      </div>

                      <div
                        className="flex items-center justify-between text-[10px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <span>
                          来源：{art.creatorName || 'Agent'} ·{' '}
                          {art.sourceChatTitle || '当前项目'}
                        </span>
                      </div>

                      {art.type === 'file_list' && art.payload.files && (
                        <div className="space-y-0.5 pt-1 text-[11px]">
                          {art.payload.files.slice(0, 4).map((f) => (
                            <div key={f.path} className="truncate opacity-80">
                              • [{f.action}] {f.path}
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        <button
                          onClick={() => setPreviewArtifact(art)}
                          className="rounded border px-2 py-0.5 text-[11px] hover:bg-black/5 cursor-pointer"
                          style={{ borderColor: 'var(--border-color)' }}
                        >
                          预览
                        </button>
                        <button
                          onClick={() => {
                            addQuotedArtifact(chat.id, art);
                            pushToast('已引用产物到输入框', 'success');
                          }}
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-white cursor-pointer"
                          style={{ background: 'var(--accent-green)' }}
                        >
                          <Quote className="h-2.5 w-2.5" />
                          <span>引用</span>
                        </button>
                        <button
                          onClick={() => void handleDeleteArtifact(art.id)}
                          className="rounded p-1 text-neutral-400 hover:text-red-500 cursor-pointer"
                          title="删除产物"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </>
            )}
          </div>
        )}

        {rightTab === 'files' && (
          <div className="space-y-2">
            {!chat.project ? (
              <div
                className="py-8 text-center"
                style={{ color: 'var(--text-muted)' }}
              >
                未绑定本地项目目录
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 pb-1 border-b" style={{ borderColor: 'var(--border-color)' }}>
                  <span
                    className="truncate text-[11px]"
                    title={chat.project.rootPath}
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {chat.project.rootPath}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {window.weagentDesktop?.isElectron && (
                      <button
                        onClick={() =>
                          void window.weagentDesktop?.openInFinder(
                            chat.project!.rootPath,
                          )
                        }
                        className="rounded p-1 hover:bg-black/5 cursor-pointer"
                        title="在 Finder 中打开"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => void loadProjectContext(chat.project!.id)}
                      className="rounded p-1 hover:bg-black/5 cursor-pointer"
                      title="刷新文件树"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div>
                  {projectFiles.map((node) => (
                    <FileTreeItem key={node.path} node={node} />
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {rightTab === 'settings' && (
          <div className="space-y-4">
            {/* Permission Ceiling */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold">
                <Shield className="h-3.5 w-3.5 text-[#07c160]" />
                <span>会话安全权限上限（仅收紧不放宽）</span>
              </div>
              <select
                value={chat.permissionCeiling}
                onChange={(e) =>
                  void handleCeilingChange(e.target.value as PermissionTier)
                }
                className="w-full rounded-lg border px-2.5 py-1.5 outline-none"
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

            {/* Max Hops for Group Chat */}
            {chat.type === 'group' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between font-semibold">
                  <span>最大自动接力轮次（maxHops）</span>
                  <span
                    className="text-[11px] font-normal"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    防死循环上限
                  </span>
                </div>
                <select
                  value={chat.maxHops}
                  onChange={(e) =>
                    void handleMaxHopsChange(Number(e.target.value))
                  }
                  className="w-full rounded-lg border px-2.5 py-1.5 outline-none"
                  style={{
                    background: 'var(--bg-input)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  {[2, 3, 5, 8, 10].map((n) => (
                    <option key={n} value={n}>
                      最多 {n} 轮{n === 5 ? '（默认）' : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Add / Create Member in Group */}
            {chat.type === 'group' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">添加群成员</span>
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
                  <QuickCreateMemberForm
                    submitLabel="创建并入群"
                    onCreated={handleCreatedAndAddMember}
                    onCancel={() => setCreatingMember(false)}
                  />
                )}

                {availableToAdd.length > 0 && (
                  <div className="flex gap-1.5">
                    <select
                      value={addMemberId}
                      onChange={(e) => setAddMemberId(e.target.value)}
                      className="flex-1 rounded-lg border px-2 py-1.5 outline-none"
                      style={{
                        background: 'var(--bg-input)',
                        borderColor: 'var(--border-color)',
                      }}
                    >
                      <option value="">选择已有联系人...</option>
                      {availableToAdd.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => void handleAddMember()}
                      disabled={!addMemberId}
                      className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-white cursor-pointer disabled:opacity-40"
                      style={{ background: 'var(--accent-green)' }}
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Members & Per-Chat Plugin Overrides */}
            <div className="space-y-2.5">
              <div className="font-semibold">
                会话成员与临时插件开关（仅当前会话生效）
              </div>
              {chat.members.map((m) => {
                const prof = m.profile;
                if (!prof) return null;
                const effTier = computeEffectivePermissionTier(
                  prof.permissionTier,
                  chat.permissionCeiling,
                );
                const baseBindings = agentBindingsByAgent[prof.id] || [];
                const enabledOverride = new Set(
                  m.pluginOverrides.enabledPluginIds || [],
                );
                const disabledOverride = new Set(
                  m.pluginOverrides.disabledPluginIds || [],
                );

                return (
                  <div
                    key={prof.id}
                    className="rounded-lg border p-2.5 space-y-2"
                    style={{
                      background: 'var(--bg-sidebar)',
                      borderColor: 'var(--border-color)',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="flex items-center gap-1.5 font-semibold">
                          <span>{prof.name}</span>
                          <span
                            className={`rounded px-1 py-0.2 text-[9px] font-medium ${
                              prof.config.allowSelfMountPlugins !== false
                                ? 'bg-[#07c160]/12 text-[#07c160]'
                                : 'bg-neutral-500/15 text-neutral-500'
                            }`}
                          >
                            {prof.config.allowSelfMountPlugins !== false
                              ? '按需挂载'
                              : '仅手动'}
                          </span>
                        </div>
                        <div
                          className="text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {prof.providerType} · 生效权限：
                          {PERMISSION_TIER_LABELS[effTier]}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {m.externalSessionId && (
                          <span
                            className="rounded px-1.5 py-0.5 text-[10px]"
                            style={{
                              background: 'var(--bg-panel)',
                              color: 'var(--text-muted)',
                            }}
                            title={`独立底层 Session ID: ${m.externalSessionId}`}
                          >
                            Session:{m.externalSessionId.slice(0, 6)}
                          </span>
                        )}
                        {chat.type === 'group' && chat.members.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleRemoveMember(prof.id, prof.name)
                            }
                            className="rounded p-1 text-neutral-400 hover:bg-red-500/10 hover:text-red-500 cursor-pointer"
                            title={`将「${prof.name}」移出群聊`}
                          >
                            <UserMinus className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {plugins.length > 0 && (
                      <div className="space-y-1 border-t pt-2" style={{ borderColor: 'var(--border-color)' }}>
                        <div
                          className="text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          本会话插件挂载覆写：
                        </div>
                        {plugins.map((p) => {
                          const binding = baseBindings.find(
                            (b) => b.pluginId === p.id && b.enabled,
                          );
                          const baseOn = Boolean(binding);
                          const sessionOnlyOn =
                            !baseOn &&
                            enabledOverride.has(p.id) &&
                            !disabledOverride.has(p.id);
                          const effectiveOn = disabledOverride.has(p.id)
                            ? false
                            : baseOn || enabledOverride.has(p.id);
                          const trustPolicy = binding?.trustPolicy || 'inherit';
                          return (
                            <div
                              key={p.id}
                              className="flex items-center justify-between gap-1.5 py-0.5"
                            >
                              <label className="flex min-w-0 flex-1 items-center gap-1 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={effectiveOn}
                                  onChange={() =>
                                    void handleToggleSessionPlugin(
                                      prof.id,
                                      p.id,
                                      effectiveOn,
                                      baseOn,
                                    )
                                  }
                                />
                                <span className="truncate">{p.name}</span>
                                <span
                                  className="shrink-0"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  ({p.kind === 'mcp_server' ? 'MCP' : 'Skill'})
                                </span>
                                {effectiveOn && (
                                  <span
                                    className={`shrink-0 rounded px-1 py-0.2 text-[9px] font-medium ${
                                      sessionOnlyOn
                                        ? 'bg-blue-500/15 text-blue-600'
                                        : 'bg-neutral-500/12 text-neutral-500'
                                    }`}
                                  >
                                    {sessionOnlyOn ? '会话临时/自主' : '手动预设'}
                                  </span>
                                )}
                                {effectiveOn &&
                                  p.kind === 'mcp_server' &&
                                  trustPolicy !== 'inherit' && (
                                    <span
                                      className={`shrink-0 rounded px-1 py-0.2 text-[9px] font-medium ${
                                        trustPolicy === 'always_ask'
                                          ? 'bg-amber-500/15 text-amber-600'
                                          : 'bg-[#07c160]/15 text-[#07c160]'
                                      }`}
                                    >
                                      {trustPolicy === 'always_ask'
                                        ? '每次询问'
                                        : '始终放行'}
                                    </span>
                                  )}
                              </label>
                              {sessionOnlyOn && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handlePromotePluginToDefault(
                                      prof.id,
                                      p.id,
                                      p.name,
                                    )
                                  }
                                  className="shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-medium text-[#07c160] hover:bg-[#07c160]/10 cursor-pointer"
                                  style={{ borderColor: 'var(--border-color)' }}
                                  title="将此会话临时/自主挂载保存到该联系人的通讯录默认绑定"
                                >
                                  存为默认
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Artifact Preview Modal */}
      {previewArtifact && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-6">
          <div
            className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-xl border shadow-2xl"
            style={{
              background: 'var(--bg-panel)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div
              className="flex items-center justify-between border-b px-4 py-3"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <div>
                <h3 className="text-sm font-semibold">{previewArtifact.title}</h3>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  类型：{previewArtifact.type} · 创建者：
                  {previewArtifact.creatorName || 'Agent'}
                </div>
              </div>
              <button
                onClick={() => setPreviewArtifact(null)}
                className="rounded p-1 hover:bg-black/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 text-xs leading-relaxed whitespace-pre-wrap">
              {previewArtifact.payload.files ? (
                <ul className="space-y-1">
                  {previewArtifact.payload.files.map((f) => (
                    <li key={f.path}>
                      <code>
                        [{f.action}] {f.path}
                      </code>
                    </li>
                  ))}
                </ul>
              ) : (
                previewArtifact.payload.content || '(无文本内容)'
              )}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
