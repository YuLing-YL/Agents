import { useState } from 'react';
import {
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Paperclip,
  X,
} from 'lucide-react';
import type { HandoffCardBlock } from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

export function HandoffCard({ block }: { block: HandoffCardBlock }) {
  const pushToast = useAppStore((s) => s.pushToast);
  const [draftPrompt, setDraftPrompt] = useState(
    block.nextPrompt ?? block.summary ?? '',
  );
  const [expanded, setExpanded] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const fromLabel = block.fromAgentName || block.fromAgentId;
  const toLabel = block.toAgentName || block.toAgentId;
  const artifactCount = block.artifactIds?.length || 0;

  const handleResolve = async (decision: 'approved' | 'rejected') => {
    setSubmitting(true);
    try {
      const editedPrompt =
        decision === 'approved' ? draftPrompt.trim() || undefined : undefined;
      await api.resolveHandoff(block.handoffId, {
        decision,
        editedPrompt,
      });
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : '交接决策提交失败',
        'error',
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (block.status === 'pending_approval') {
    return (
      <div
        className="my-2 rounded-lg border p-3 text-xs"
        style={{
          background: 'var(--bg-subtle)',
          borderColor: 'var(--warning)',
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold">
            <Clock className="h-4 w-4 text-amber-500" />
            <span>
              等待审批交接：{fromLabel} → @{toLabel}
            </span>
          </div>
          {block.hopIndex !== undefined && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600">
              第 {block.hopIndex} 轮
            </span>
          )}
        </div>

        {block.summary && (
          <div
            className="mt-1.5 rounded px-2 py-1.5 text-[11px]"
            style={{
              background: 'var(--bg-panel)',
              color: 'var(--text-secondary)',
            }}
          >
            <span className="font-medium">工作摘要：</span>
            {block.summary}
          </div>
        )}

        {artifactCount > 0 && (
          <div
            className="mt-1.5 flex items-center gap-1 text-[11px]"
            style={{ color: 'var(--text-muted)' }}
          >
            <Paperclip className="h-3 w-3" />
            <span>已附带 {artifactCount} 项上下文产物</span>
          </div>
        )}

        <div className="mt-2 space-y-1">
          <div
            className="text-[11px] font-medium"
            style={{ color: 'var(--text-secondary)' }}
          >
            发送给 @{toLabel} 的交接指令（可修改后再放行）：
          </div>
          <textarea
            value={draftPrompt}
            onChange={(e) => setDraftPrompt(e.target.value)}
            rows={3}
            className="w-full rounded-md border p-2 text-xs outline-none focus:border-[#07c160]"
            style={{
              background: 'var(--bg-input)',
              borderColor: 'var(--border-color)',
            }}
          />
        </div>

        <div className="mt-2.5 flex items-center justify-end gap-2">
          <button
            disabled={submitting}
            onClick={() => void handleResolve('rejected')}
            className="inline-flex items-center gap-1 rounded-md border px-3 py-1 font-medium text-red-500 hover:bg-red-500/10 cursor-pointer disabled:opacity-50"
            style={{ borderColor: 'var(--border-color)' }}
          >
            <X className="h-3.5 w-3.5" />
            <span>拒绝交接</span>
          </button>
          <button
            disabled={submitting}
            onClick={() => void handleResolve('approved')}
            className="inline-flex items-center gap-1 rounded-md px-3 py-1 font-medium text-white cursor-pointer disabled:opacity-50"
            style={{ background: 'var(--accent-green)' }}
          >
            <Check className="h-3.5 w-3.5" />
            <span>确认并交接</span>
          </button>
        </div>
      </div>
    );
  }

  const statusMeta =
    block.status === 'completed'
      ? { label: '已交接', cls: 'bg-[#07c160]/15 text-[#07c160]' }
      : block.status === 'running'
        ? { label: '交接执行中...', cls: 'bg-blue-500/15 text-blue-500' }
        : block.status === 'rejected'
          ? { label: '已拒绝交接', cls: 'bg-red-500/15 text-red-500' }
          : { label: '已中止', cls: 'bg-neutral-500/15 text-neutral-400' };

  return (
    <div
      className="my-2 rounded-lg border text-xs"
      style={{
        background: 'var(--bg-subtle)',
        borderColor: 'var(--border-color)',
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left cursor-pointer hover:bg-black/5 rounded-lg"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
          )}
          <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-[#07c160]" />
          <span className="truncate font-medium">
            结构化交接：{fromLabel} → @{toLabel}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {block.hopIndex !== undefined && (
            <span
              className="rounded px-1.5 py-0.5 text-[10px]"
              style={{
                background: 'var(--bg-panel)',
                color: 'var(--text-muted)',
              }}
            >
              第 {block.hopIndex} 轮
            </span>
          )}
          <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${statusMeta.cls}`}>
            {statusMeta.label}
          </span>
        </div>
      </button>

      {expanded && (
        <div
          className="space-y-1.5 border-t px-3 py-2 text-[11px]"
          style={{
            borderColor: 'var(--border-color)',
            color: 'var(--text-secondary)',
          }}
        >
          {block.summary && (
            <div>
              <span className="font-medium">工作摘要：</span>
              <span className="whitespace-pre-wrap">{block.summary}</span>
            </div>
          )}
          {block.nextPrompt && (
            <div>
              <span className="font-medium">交接指令：</span>
              <pre
                className="mt-1 max-h-32 overflow-auto rounded p-2 text-[11px] whitespace-pre-wrap"
                style={{ background: 'var(--bg-panel)' }}
              >
                {block.nextPrompt}
              </pre>
            </div>
          )}
          {artifactCount > 0 && (
            <div className="flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
              <Paperclip className="h-3 w-3" />
              <span>附带产物 ID：{block.artifactIds!.join(', ')}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
