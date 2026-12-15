import { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Puzzle,
  ShieldAlert,
  Wrench,
  X,
} from 'lucide-react';
import type { ApprovalCardBlock } from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

function formatRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getKindVisual(block: ApprovalCardBlock) {
  if (block.kind === 'plugin_mount') {
    return {
      icon: Puzzle,
      iconColor: 'text-purple-500',
      badgeLabel: '申请挂载 MCP',
      badgeCls: 'bg-purple-500/15 text-purple-600',
      headerPrefix: '',
    };
  }
  if (block.kind === 'mcp_tool') {
    return {
      icon: Wrench,
      iconColor: 'text-blue-500',
      badgeLabel: 'MCP 工具调用',
      badgeCls: 'bg-blue-500/15 text-blue-600',
      headerPrefix: '',
    };
  }
  return {
    icon: ShieldAlert,
    iconColor: 'text-amber-500',
    badgeLabel: block.riskLevel === 'high' ? '高危操作' : '变更操作',
    badgeCls:
      block.riskLevel === 'high'
        ? 'bg-red-500/15 text-red-600'
        : 'bg-amber-500/15 text-amber-600',
    headerPrefix: '操作权限确认：',
  };
}

export function ApprovalCard({ block }: { block: ApprovalCardBlock }) {
  const pushToast = useAppStore((s) => s.pushToast);
  const reconcileExpiredApprovals = useAppStore(
    (s) => s.reconcileExpiredApprovals,
  );
  const [submitting, setSubmitting] = useState(false);
  const [mountTime] = useState(() => Date.now());
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (block.status !== 'pending') return;
    if (block.expiresAt !== undefined && Date.now() >= block.expiresAt) {
      reconcileExpiredApprovals();
      return;
    }
    const timer = setInterval(() => {
      const nextNow = Date.now();
      setNowMs(nextNow);
      if (block.expiresAt !== undefined && nextNow >= block.expiresAt) {
        reconcileExpiredApprovals();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [block.status, block.expiresAt, reconcileExpiredApprovals]);

  const handleResolve = async (
    decision: 'approved' | 'approved_for_session' | 'rejected',
  ) => {
    setSubmitting(true);
    try {
      const res = await api.resolveApproval(block.approvalId, decision);
      if (res.staleCleared) {
        reconcileExpiredApprovals();
        pushToast('该审批已超时失效并自动清理', 'info');
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '审批提交失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const visual = getKindVisual(block);
  const KindIcon = visual.icon;
  const startedAt = block.createdAt ?? mountTime;
  const elapsedMs = Math.max(0, nowMs - startedAt);
  const remainingMs =
    block.expiresAt !== undefined ? Math.max(0, block.expiresAt - nowMs) : null;
  const isMcpRelated =
    block.kind === 'mcp_tool' || block.kind === 'plugin_mount';
  const showCliTimeoutWarn =
    block.status === 'pending' && isMcpRelated && elapsedMs >= 45_000;

  return (
    <div
      className="my-2 rounded-lg border p-3 text-xs"
      style={{
        background: 'var(--bg-subtle)',
        borderColor:
          block.status === 'pending' ? 'var(--warning)' : 'var(--border-color)',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 font-semibold">
          <KindIcon className={`h-4 w-4 shrink-0 ${visual.iconColor}`} />
          <span className="truncate">
            {visual.headerPrefix}
            {block.title}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {block.status === 'pending' && remainingMs !== null && remainingMs > 0 && (
            <span
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium"
              style={{
                background: 'var(--bg-panel)',
                color: 'var(--text-muted)',
              }}
              title="超过等待上限将自动按拒绝处理并释放写锁"
            >
              <Clock className="h-2.5 w-2.5" />
              <span>剩余 {formatRemaining(remainingMs)}</span>
            </span>
          )}
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${visual.badgeCls}`}
          >
            {visual.badgeLabel}
          </span>
        </div>
      </div>

      {block.reason && (
        <div
          className="mt-1 text-[11px]"
          style={{ color: 'var(--text-secondary)' }}
        >
          原因：{block.reason}
        </div>
      )}

      {showCliTimeoutWarn && (
        <div className="mt-1.5 rounded bg-amber-500/12 px-2 py-1 text-[11px] font-medium text-amber-600">
          等待已超过 45 秒，外部 CLI MCP 客户端可能临近超时，请尽快确认。
        </div>
      )}

      {block.input !== undefined && (
        <pre
          className="mt-2 max-h-32 overflow-auto rounded p-2 text-[11px]"
          style={{ background: 'var(--bg-panel)' }}
        >
          {typeof block.input === 'string'
            ? block.input
            : JSON.stringify(block.input, null, 2)}
        </pre>
      )}

      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-2">
        {block.status === 'pending' ? (
          <>
            <button
              disabled={submitting}
              onClick={() => void handleResolve('rejected')}
              className="inline-flex items-center gap-1 rounded-md border px-3 py-1 font-medium text-red-500 hover:bg-red-500/10 cursor-pointer disabled:opacity-50"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <X className="h-3.5 w-3.5" />
              <span>拒绝</span>
            </button>
            {block.kind === 'mcp_tool' && (
              <button
                disabled={submitting}
                onClick={() => void handleResolve('approved_for_session')}
                className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-medium text-blue-600 hover:bg-blue-500/10 cursor-pointer disabled:opacity-50"
                style={{ borderColor: 'var(--border-color)' }}
                title="本次仅放行后，当前会话后续调用该插件不再重复询问"
              >
                <Check className="h-3.5 w-3.5" />
                <span>本会话始终允许</span>
              </button>
            )}
            <button
              disabled={submitting}
              onClick={() => void handleResolve('approved')}
              className="inline-flex items-center gap-1 rounded-md px-3 py-1 font-medium text-white cursor-pointer disabled:opacity-50"
              style={{ background: 'var(--accent-green)' }}
            >
              <Check className="h-3.5 w-3.5" />
              <span>允许执行</span>
            </button>
          </>
        ) : (
          <span
            className={`text-[11px] font-medium ${
              block.status === 'approved'
                ? 'text-[#07c160]'
                : block.status === 'rejected'
                  ? 'text-red-500'
                  : 'text-neutral-400'
            }`}
          >
            {block.status === 'approved'
              ? '已允许执行'
              : block.status === 'rejected'
                ? '已拒绝'
                : '已中止 / 超时'}
          </span>
        )}
      </div>
    </div>
  );
}
