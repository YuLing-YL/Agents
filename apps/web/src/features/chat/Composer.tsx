import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain,
  Check,
  ChevronDown,
  Cpu,
  FileText,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  User,
  X,
} from 'lucide-react';
import {
  REASONING_EFFORT_LABELS,
  reconcileEffortForModel,
  splitModelAndEffort,
  type ChatSummary,
  type MemberRuntimeOverrides,
  type ProviderModelOption,
  type ReasoningEffort,
} from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

export function Composer({ chat }: { chat: ChatSummary }) {
  const {
    quotedArtifactsByChat,
    removeQuotedArtifact,
    clearQuotedArtifacts,
    runningRunsByChat,
    modelsByProvider,
    loadingModelsFor,
    loadProviderModels,
    refreshChats,
    pushToast,
  } = useAppStore();

  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionedIds, setMentionedIds] = useState<string[]>([]);
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<'member' | 'model' | 'effort' | null>(
    null,
  );
  const [savingOverride, setSavingOverride] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  const quoted = quotedArtifactsByChat[chat.id] || [];
  const runningIds = runningRunsByChat[chat.id] || [];

  // Target member for model / reasoning controls
  const targetMember = useMemo(() => {
    if (chat.members.length === 0) return null;
    if (selectedTargetId) {
      const found = chat.members.find(
        (m) => m.agentProfileId === selectedTargetId,
      );
      if (found) return found;
    }
    return chat.members[0];
  }, [chat.members, selectedTargetId]);

  const targetProfile = targetMember?.profile || null;
  const targetProvider = targetProfile?.providerType;

  // Reset selected target when switching chats
  useEffect(() => {
    setSelectedTargetId(chat.members[0]?.agentProfileId || null);
    setOpenMenu(null);
  }, [chat.id]);

  // Fetch models for current target member's provider
  useEffect(() => {
    if (targetProvider && !modelsByProvider[targetProvider]) {
      void loadProviderModels(targetProvider);
    }
  }, [targetProvider, modelsByProvider, loadProviderModels]);

  // Close popovers on outside click
  useEffect(() => {
    if (!openMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        toolbarRef.current &&
        !toolbarRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [openMenu]);

  const modelOptions: ProviderModelOption[] = useMemo(() => {
    if (!targetProvider) return [];
    return modelsByProvider[targetProvider] || [];
  }, [targetProvider, modelsByProvider]);

  const rawEffectiveModelId =
    targetMember?.runtimeOverrides?.modelId || targetProfile?.modelId || '';
  const rawEffectiveEffort =
    targetMember?.runtimeOverrides?.reasoningEffort ??
    targetProfile?.config.reasoningEffort;

  const {
    baseModelId: activeModelId,
    effort: activeEffort,
    matchedModel: activeModelOption,
  } = useMemo(
    () =>
      splitModelAndEffort(rawEffectiveModelId, rawEffectiveEffort, modelOptions),
    [rawEffectiveModelId, rawEffectiveEffort, modelOptions],
  );

  const supportedEfforts = activeModelOption?.supportedEfforts || [];
  const effortChoiceList: ReasoningEffort[] = useMemo(() => {
    if (supportedEfforts.length === 0) return [];
    if (activeModelOption?.effortVariantIds) {
      return supportedEfforts;
    }
    return ['default', ...supportedEfforts];
  }, [supportedEfforts, activeModelOption]);

  const hasModelOverride = Boolean(targetMember?.runtimeOverrides?.modelId);
  const hasEffortOverride = Boolean(
    targetMember?.runtimeOverrides?.reasoningEffort,
  );

  const persistRuntimeOverrides = async (
    next: MemberRuntimeOverrides,
    toastText: string,
  ) => {
    if (!targetMember) return;
    setSavingOverride(true);
    try {
      await api.setMemberRuntimeOverrides(
        chat.id,
        targetMember.agentProfileId,
        next,
      );
      await refreshChats();
      pushToast(toastText, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '切换失败', 'error');
    } finally {
      setSavingOverride(false);
    }
  };

  const handleSelectModel = async (opt: ProviderModelOption) => {
    if (!targetMember) return;
    const nextEffort = reconcileEffortForModel(activeEffort, opt);
    setOpenMenu(null);
    await persistRuntimeOverrides(
      {
        modelId: opt.id,
        reasoningEffort: nextEffort,
      },
      `当前会话模型已切换为 ${opt.name}`,
    );
  };

  const handleSelectEffort = async (effort: ReasoningEffort) => {
    if (!targetMember) return;
    setOpenMenu(null);
    await persistRuntimeOverrides(
      {
        modelId: targetMember.runtimeOverrides?.modelId || activeModelId,
        reasoningEffort: effort,
      },
      `当前会话推理强度已切换为「${REASONING_EFFORT_LABELS[effort]}」`,
    );
  };

  const handleResetOverrides = async () => {
    if (!targetMember) return;
    setOpenMenu(null);
    await persistRuntimeOverrides({}, '已恢复联系人默认模型与推理强度');
  };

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
    setSelectedTargetId(agentId);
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

  const displayModelName = activeModelOption?.name || activeModelId || '默认模型';
  const effortDisabled = supportedEfforts.length === 0;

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

      <div className="mt-1.5 flex items-center justify-between gap-2">
        {/* Independent Model & Reasoning Effort Toolbar (Session-scoped) */}
        <div
          ref={toolbarRef}
          className="relative flex flex-wrap items-center gap-1.5"
        >
          {chat.type === 'group' && chat.members.length > 1 && targetProfile && (
            <div className="relative">
              <button
                type="button"
                onClick={() =>
                  setOpenMenu((m) => (m === 'member' ? null : 'member'))
                }
                className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] hover:bg-black/5 cursor-pointer"
                style={{
                  background: 'var(--bg-subtle)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-secondary)',
                }}
                title="选择要调整模型与推理强度的群成员"
              >
                <User className="h-3 w-3 text-[#07c160]" />
                <span className="max-w-24 truncate font-medium">
                  {targetProfile.name}
                </span>
                <ChevronDown className="h-3 w-3 opacity-60" />
              </button>

              {openMenu === 'member' && (
                <div
                  className="absolute bottom-full left-0 mb-1.5 w-52 rounded-lg border py-1 shadow-xl text-xs z-40"
                  style={{
                    background: 'var(--bg-panel)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  <div
                    className="px-2.5 py-1 text-[10px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    调整目标群成员（仅当前会话生效）
                  </div>
                  {chat.members.map((m) => {
                    const active =
                      m.agentProfileId === targetMember?.agentProfileId;
                    return (
                      <button
                        key={m.agentProfileId}
                        type="button"
                        onClick={() => {
                          setSelectedTargetId(m.agentProfileId);
                          setOpenMenu(null);
                        }}
                        className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-black/5 cursor-pointer"
                      >
                        <span className="truncate font-medium">
                          {m.profile?.name}
                        </span>
                        {active && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[#07c160]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {targetProfile && (
            <>
              {/* Button 1: Independent Model Selector */}
              <div className="relative">
                <button
                  type="button"
                  disabled={savingOverride}
                  onClick={() =>
                    setOpenMenu((m) => (m === 'model' ? null : 'model'))
                  }
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] hover:bg-black/5 cursor-pointer disabled:opacity-60"
                  style={{
                    background: 'var(--bg-subtle)',
                    borderColor: hasModelOverride
                      ? 'var(--accent-green)'
                      : 'var(--border-color)',
                    color: 'var(--text-primary)',
                  }}
                  title="切换当前会话模型（不改通讯录默认配置）"
                >
                  <Cpu className="h-3 w-3 text-[#07c160]" />
                  <span className="max-w-36 truncate font-medium">
                    {displayModelName}
                  </span>
                  {hasModelOverride && (
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ background: 'var(--accent-green)' }}
                    />
                  )}
                  <ChevronDown className="h-3 w-3 opacity-60" />
                </button>

                {openMenu === 'model' && (
                  <div
                    className="absolute bottom-full left-0 mb-1.5 w-72 rounded-lg border py-1 shadow-xl text-xs z-40"
                    style={{
                      background: 'var(--bg-panel)',
                      borderColor: 'var(--border-color)',
                    }}
                  >
                    <div
                      className="flex items-center justify-between border-b px-2.5 py-1.5 text-[10px]"
                      style={{
                        borderColor: 'var(--border-color)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <span>选择模型（仅当前会话生效）</span>
                      <div className="flex items-center gap-2">
                        {(hasModelOverride || hasEffortOverride) && (
                          <button
                            type="button"
                            onClick={() => void handleResetOverrides()}
                            className="inline-flex items-center gap-0.5 hover:underline cursor-pointer"
                            title="恢复通讯录默认模型与推理强度"
                          >
                            <RotateCcw className="h-2.5 w-2.5" />
                            <span>恢复默认</span>
                          </button>
                        )}
                        {targetProvider && (
                          <button
                            type="button"
                            onClick={() =>
                              void loadProviderModels(targetProvider, true)
                            }
                            className="inline-flex items-center gap-0.5 hover:underline cursor-pointer"
                            style={{ color: 'var(--accent-green)' }}
                          >
                            <RefreshCw
                              className={`h-2.5 w-2.5 ${
                                loadingModelsFor === targetProvider
                                  ? 'animate-spin'
                                  : ''
                              }`}
                            />
                            <span>刷新</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="max-h-56 overflow-y-auto py-0.5">
                      {modelOptions.length === 0 ? (
                        <div
                          className="px-3 py-2 text-[11px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          当前模型：{activeModelId || '默认'}（暂无列表可刷新）
                        </div>
                      ) : (
                        modelOptions.map((opt) => {
                          const active = opt.id === activeModelId;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => void handleSelectModel(opt)}
                              className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-black/5 cursor-pointer"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium">
                                  {opt.name}
                                </div>
                                {opt.name !== opt.id && (
                                  <div
                                    className="truncate text-[10px]"
                                    style={{ color: 'var(--text-muted)' }}
                                  >
                                    {opt.id}
                                  </div>
                                )}
                              </div>
                              {active && (
                                <Check className="h-3.5 w-3.5 shrink-0 text-[#07c160]" />
                              )}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Button 2: Independent Reasoning Effort Selector */}
              <div className="relative">
                <button
                  type="button"
                  disabled={savingOverride || effortDisabled}
                  onClick={() =>
                    setOpenMenu((m) => (m === 'effort' ? null : 'effort'))
                  }
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${
                    effortDisabled
                      ? 'opacity-50 cursor-not-allowed'
                      : 'hover:bg-black/5 cursor-pointer'
                  }`}
                  style={{
                    background: 'var(--bg-subtle)',
                    borderColor:
                      hasEffortOverride && !effortDisabled
                        ? 'var(--accent-green)'
                        : 'var(--border-color)',
                    color: effortDisabled
                      ? 'var(--text-muted)'
                      : 'var(--text-primary)',
                  }}
                  title={
                    effortDisabled
                      ? '当前模型不支持调节推理强度'
                      : '独立切换当前会话推理强度（不改通讯录默认配置）'
                  }
                >
                  <Brain
                    className={`h-3 w-3 ${
                      effortDisabled ? 'opacity-50' : 'text-[#07c160]'
                    }`}
                  />
                  <span>
                    推理: {effortDisabled ? '不可调' : REASONING_EFFORT_LABELS[activeEffort]}
                  </span>
                  {!effortDisabled && (
                    <ChevronDown className="h-3 w-3 opacity-60" />
                  )}
                </button>

                {openMenu === 'effort' && !effortDisabled && (
                  <div
                    className="absolute bottom-full left-0 mb-1.5 w-44 rounded-lg border py-1 shadow-xl text-xs z-40"
                    style={{
                      background: 'var(--bg-panel)',
                      borderColor: 'var(--border-color)',
                    }}
                  >
                    <div
                      className="border-b px-2.5 py-1 text-[10px]"
                      style={{
                        borderColor: 'var(--border-color)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      选择推理强度（仅当前会话）
                    </div>
                    {effortChoiceList.map((effort) => {
                      const active = effort === activeEffort;
                      return (
                        <button
                          key={effort}
                          type="button"
                          onClick={() => void handleSelectEffort(effort)}
                          className="flex w-full items-center justify-between px-2.5 py-1.5 text-left hover:bg-black/5 cursor-pointer"
                        >
                          <span className="font-medium">
                            {REASONING_EFFORT_LABELS[effort]}
                          </span>
                          {active && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-[#07c160]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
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
