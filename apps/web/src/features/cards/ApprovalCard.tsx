import { useState } from 'react';
import { Check, ShieldAlert, X } from 'lucide-react';
import type { ApprovalCardBlock } from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

export function ApprovalCard({ block }: { block: ApprovalCardBlock }) {
  const pushToast = useAppStore((s) => s.pushToast);
  const [submitting, setSubmitting] = useState(false);

  const handleResolve = async (decision: 'approved' | 'rejected') => {
    setSubmitting(true);
    try {
      await api.resolveApproval(block.approvalId, decision);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '审批提交失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const riskBadge =
    block.riskLevel === 'high'
      ? 'bg-red-500/15 text-red-600'
      : 'bg-amber-500/15 text-amber-600';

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
        <div className="flex items-center gap-1.5 font-semibold">
          <ShieldAlert className="h-4 w-4 text-amber-500" />
          <span>操作权限确认：{block.title}</span>
        </div>
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${riskBadge}`}>
          {block.riskLevel === 'high' ? '高危操作' : '变更操作'}
        </span>
      </div>

      {block.reason && (
        <div className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
          原因：{block.reason}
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

      <div className="mt-2.5 flex items-center justify-end gap-2">
        {block.status === 'pending' ? (
          <>
            <button
              disabled={submitting}
              onClick={() => handleResolve('rejected')}
              className="inline-flex items-center gap-1 rounded-md border px-3 py-1 font-medium text-red-500 hover:bg-red-500/10 cursor-pointer disabled:opacity-50"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <X className="h-3.5 w-3.5" />
              <span>拒绝</span>
            </button>
            <button
              disabled={submitting}
              onClick={() => handleResolve('approved')}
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
                : '已中止'}
          </span>
        )}
      </div>
    </div>
  );
}
