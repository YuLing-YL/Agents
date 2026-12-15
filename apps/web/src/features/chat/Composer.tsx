import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Brain,
  Check,
  ChevronDown,
  Clock,
  Cpu,
  FileText,
  GitFork,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  Trash2,
  User,
  X,
  Zap,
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
import { parseTextToDraftSegments, type DraftSegment } from '../../lib/chat-drafts';
import { useAppStore, type QueuedChatMessage } from '../../stores/useAppStore';
import { RichMentionInput, type RichMentionInputHandle } from './RichMentionInput';

export function Composer({ chat }: { chat: ChatSummary }) {
  const {
    quotedArtifactsByChat,
    removeQuotedArtifact,
    clearQuotedArtifacts,
    runningRunsByChat,
    queuedMessagesByChat,
    messagesByChat,
    enqueueChatMessage,
    removeQueuedMessage,
    sendQueuedMessageNow,
    abortChat,
    draftsByChat,
    setChatDraft,
    clearChatDraft,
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
  const [dispatchMode, setDispatchMode] = useState<'sequential' | 'parallel'>(
    'sequential',
  );
  const [openMenu, setOpenMenu] = useState<'member' | 'model' | 'effort' | null>(
    null,
  );
  const [savingOverride, setSavingOverride] = useState(false);

  const editorRef = useRef<RichMentionInputHandle | null>(null);
  const segmentsRef = useRef<DraftSegment[]>([]);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  const quoted = quotedArtifactsByChat[chat.id] || [];
  const runningIds = runningRunsByChat[chat.id] || [];
  const queuedList = queuedMessagesByChat[chat.id] || [];
  const isGenerating = sending || runningIds.length > 0;

  const implicitTargetName = useMemo(() => {
    if (chat.type !== 'group') return null;
    const msgs = messagesByChat[chat.id] || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.senderType === 'agent' && m.senderAgentId) {
        const found = chat.members.find(
          (cm) => cm.agentProfileId === m.senderAgentId,
        );
        if (found?.profile?.name) return found.profile.name;
      }
    }
    if (chat.orchestratorAgentId) {
      const host = chat.members.find(
        (cm) => cm.agentProfileId === chat.orchestratorAgentId,
      );
      if (host?.profile?.name) return host.profile.name;
    }
    return null;
  }, [chat.type, chat.id, chat.members, chat.orchestratorAgentId, messagesByChat]);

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

  // Restore draft, selected target & dispatch mode when switching chats
  useEffect(() => {
    const draft = draftsByChat[chat.id];
    const nextSegments = draft?.segments || [];
    segmentsRef.current = nextSegments;
    setText(draft?.text || '');
    setMentionedIds(draft?.mentionedAgentIds || []);
    setSelectedTargetId(chat.members[0]?.agentProfileId || null);
    setDispatchMode(draft?.dispatchMode || 'sequential');
    setMentionQuery(null);
    setOpenMenu(null);
    editorRef.current?.setSegments(nextSegments);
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

  const handleEditorChange = (payload: {
    segments: DraftSegment[];
    text: string;
    mentionedAgentIds: string[];
  }) => {
    segmentsRef.current = payload.segments;
    setText(payload.text);
    setMentionedIds(payload.mentionedAgentIds);
    if (payload.text.trim()) {
      setChatDraft(chat.id, {
        segments: payload.segments,
        text: payload.text,
        mentionedAgentIds: payload.mentionedAgentIds,
        dispatchMode: chat.type === 'group' ? dispatchMode : undefined,
        updatedAt: Date.now(),
      });
    } else {
      clearChatDraft(chat.id);
    }
  };

  const handleMentionQueryChange = (q: string | null) => {
    if (chat.type !== 'group' || q === null) {
      setMentionQuery(null);
      return;
    }
    if (q !== mentionQuery) {
      setMentionQuery(q);
      setMentionIdx(0);
    }
  };

  const insertMention = (agentId: string, name: string) => {
    editorRef.current?.insertMention(agentId, name);
    setSelectedTargetId(agentId);
    setMentionQuery(null);
  };

  const handleSend = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;

    const prevSegments = segmentsRef.current;
    const prevText = text;
    const prevMentionedIds = mentionedIds;
    const quotedIds = quoted.map((a) => a.id);
    const currentDispatchMode =
      chat.type === 'group' ? dispatchMode : undefined;

    if (isGenerating) {
      enqueueChatMessage(chat.id, {
        content: trimmed,
        mentionedAgentIds: prevMentionedIds,
        quotedArtifactIds: quotedIds,
        dispatchMode: currentDispatchMode,
      });
      segmentsRef.current = [];
      editorRef.current?.clear();
      clearChatDraft(chat.id);
      setText('');
      setMentionQuery(null);
      setMentionedIds([]);
      clearQuotedArtifacts(chat.id);
      return;
    }

    setSending(true);
    try {
      segmentsRef.current = [];
      editorRef.current?.clear();
      clearChatDraft(chat.id);
      setText('');
      setMentionQuery(null);
      await api.sendMessage(chat.id, {
        content: trimmed,
        mentionedAgentIds: prevMentionedIds,
        quotedArtifactIds: quotedIds,
        dispatchMode: currentDispatchMode,
      });
      setMentionedIds([]);
      clearQuotedArtifacts(chat.id);
    } catch (err) {
      segmentsRef.current = prevSegments;
      editorRef.current?.setSegments(prevSegments);
      setText(prevText);
      setMentionedIds(prevMentionedIds);
      setChatDraft(chat.id, {
        segments: prevSegments,
        text: prevText,
        mentionedAgentIds: prevMentionedIds,
        dispatchMode: currentDispatchMode,
        updatedAt: Date.now(),
      });
      pushToast(err instanceof Error ? err.message : '发送失败', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleEditQueuedItem = (item: QueuedChatMessage) => {
    removeQueuedMessage(chat.id, item.id);
    const restoredSegments = parseTextToDraftSegments(
      item.content,
      chat.members
        .filter((m) => m.profile?.name)
        .map((m) => ({
          agentId: m.agentProfileId,
          name: m.profile!.name,
        })),
    );
    segmentsRef.current = restoredSegments;
    editorRef.current?.setSegments(restoredSegments);
    setText(item.content);
    setMentionedIds(item.mentionedAgentIds);
    const nextMode = item.dispatchMode || dispatchMode;
    if (item.dispatchMode) {
      setDispatchMode(item.dispatchMode);
    }
    setChatDraft(chat.id, {
      segments: restoredSegments,
      text: item.content,
      mentionedAgentIds: item.mentionedAgentIds,
      dispatchMode: chat.type === 'group' ? nextMode : undefined,
      updatedAt: Date.now(),
    });
    setMentionQuery(null);
    window.setTimeout(() => {
      editorRef.current?.focus();
    }, 0);
  };

  const handleAbortChatRuns = async () => {
    await abortChat(chat.id);
  };

  const handleSpecialKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): boolean => {
    if (mentionQuery !== null && mentionCandidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionCandidates.length);
        return true;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx(
          (i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length,
        );
        return true;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const picked = mentionCandidates[mentionIdx];
        if (picked?.profile) {
          insertMention(picked.agentProfileId, picked.profile.name);
        }
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionQuery(null);
        return true;
      }
    }
    return false;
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

      {/* Queued Messages Bar (mounted above input when generating) */}
      {queuedList.length > 0 && (
        <div
          className="mb-2.5 rounded-lg border p-2 space-y-1.5"
          style={{
            background: 'var(--bg-subtle)',
            borderColor: 'var(--border-color)',
          }}
        >
          <div
            className="flex items-center justify-between text-[10.5px] font-medium"
            style={{ color: 'var(--text-muted)' }}
          >
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3 text-[#07c160]" />
              <span>
                待发送队列（{queuedList.length} 条 · 当前任务完成后自动发出）
              </span>
            </span>
          </div>
          <div className="space-y-1 max-h-28 overflow-y-auto">
            {queuedList.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                style={{
                  background: 'var(--bg-panel)',
                  borderColor: 'var(--border-color)',
                }}
              >
                <span className="min-w-0 flex-1 truncate">{item.content}</span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void sendQueuedMessageNow(chat.id, item.id)}
                    className="inline-flex items-center gap-0.5 rounded px-2 py-0.5 text-[11px] font-medium text-white hover:opacity-90 cursor-pointer"
                    style={{ background: 'var(--accent-green)' }}
                    title="打断当前轮次并立即发送"
                  >
                    <Zap className="h-3 w-3" />
                    <span>立即发送</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleEditQueuedItem(item)}
                    className="inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[11px] hover:bg-black/5 cursor-pointer"
                    style={{ borderColor: 'var(--border-color)' }}
                    title="放回输入框编辑"
                  >
                    <Pencil className="h-3 w-3" />
                    <span>编辑</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => removeQueuedMessage(chat.id, item.id)}
                    className="inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[11px] text-red-500 hover:bg-red-500/10 cursor-pointer"
                    style={{ borderColor: 'var(--border-color)' }}
                    title="删除此排队消息"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>删除</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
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

      <RichMentionInput
        ref={editorRef}
        initialSegments={draftsByChat[chat.id]?.segments}
        hasContent={text.length > 0}
        onChange={handleEditorChange}
        onMentionQueryChange={handleMentionQueryChange}
        onKeyDownSpecial={handleSpecialKeyDown}
        onSubmit={() => void handleSend()}
        placeholder={
          chat.type === 'group'
            ? isGenerating
              ? '生成中可继续输入，按 Enter 加入待发送队列（当前轮完成后自动发送）'
              : implicitTargetName
                ? `直接发送默认继续与 @${implicitTargetName} 对话（输入 @ 可切换对象，Enter 发送）`
                : '输入指令，使用 @成员名 指定首位发言者（默认按 @ 顺序依次回复，Enter 发送）'
            : isGenerating
              ? '生成中可继续输入，按 Enter 加入待发送队列（当前轮完成后自动发送）'
              : `给 ${chat.title} 发送消息（Enter 发送，Shift+Enter 换行）`
        }
      />

      <div className="mt-1.5 flex items-center justify-between gap-2">
        {/* Independent Model & Reasoning Effort Toolbar (Session-scoped) */}
        <div
          ref={toolbarRef}
          className="relative flex flex-wrap items-center gap-1.5"
        >
          {chat.type === 'group' && chat.members.length > 1 && (
            <button
              type="button"
              onClick={() => {
                const nextMode =
                  dispatchMode === 'sequential' ? 'parallel' : 'sequential';
                setDispatchMode(nextMode);
                if (text.trim()) {
                  setChatDraft(chat.id, {
                    segments: segmentsRef.current,
                    text,
                    mentionedAgentIds: mentionedIds,
                    dispatchMode: nextMode,
                    updatedAt: Date.now(),
                  });
                }
              }}
              className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] hover:bg-black/5 cursor-pointer"
              style={{
                background:
                  dispatchMode === 'parallel'
                    ? 'rgba(7, 193, 96, 0.1)'
                    : 'var(--bg-subtle)',
                borderColor:
                  dispatchMode === 'parallel'
                    ? 'var(--accent-green)'
                    : 'var(--border-color)',
                color:
                  dispatchMode === 'parallel'
                    ? '#07c160'
                    : 'var(--text-secondary)',
              }}
              title={
                dispatchMode === 'sequential'
                  ? '当前：@多个 Agent 时按顺序先后发言（互答指令自动轮流循环）；点击可切换为并行回复'
                  : '当前：@多个 Agent 时同时并行回复（互答或带箭头指令仍自动顺序）；点击切回顺序接力'
              }
            >
              {dispatchMode === 'sequential' ? (
                <ArrowRight className="h-3 w-3 text-[#07c160]" />
              ) : (
                <GitFork className="h-3 w-3 text-[#07c160]" />
              )}
              <span>
                {dispatchMode === 'sequential' ? '顺序接力' : '并行回复'}
              </span>
            </button>
          )}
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
          {!isGenerating ? (
            <button
              type="button"
              disabled={!text.trim()}
              onClick={() => void handleSend()}
              className="inline-flex items-center gap-1.5 rounded-md px-4 py-1.5 text-xs font-medium text-white cursor-pointer disabled:opacity-40"
              style={{ background: 'var(--accent-green)' }}
            >
              <Send className="h-3.5 w-3.5" />
              <span>发送</span>
            </button>
          ) : !text.trim() ? (
            <button
              type="button"
              onClick={() => void handleAbortChatRuns()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#fa5151] px-4 py-1.5 text-xs font-medium text-white hover:opacity-90 cursor-pointer"
              title="停止当前会话正在生成的任务"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>停止生成</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void handleAbortChatRuns()}
                className="inline-flex items-center gap-1 rounded-md border border-red-500/40 px-2.5 py-1.5 text-xs font-medium text-red-500 hover:bg-red-500/10 cursor-pointer"
                title="停止当前生成"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>停止</span>
              </button>
              <button
                type="button"
                onClick={() => void handleSend()}
                className="inline-flex items-center gap-1.5 rounded-md px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
                style={{ background: 'var(--accent-green)' }}
                title="加入待发送队列，当前任务跑完后自动发送"
              >
                <Clock className="h-3.5 w-3.5" />
                <span>排队发送</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
