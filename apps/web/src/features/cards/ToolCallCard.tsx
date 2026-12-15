import { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { ToolCallBlock } from '@weagent/shared';

export function ToolCallCard({ block }: { block: ToolCallBlock }) {
  const [expanded, setExpanded] = useState(false);

  const statusIcon =
    block.status === 'completed' ? (
      <CheckCircle2 className="h-3.5 w-3.5 text-[#07c160]" />
    ) : block.status === 'failed' ? (
      <XCircle className="h-3.5 w-3.5 text-[#fa5151]" />
    ) : (
      <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500" />
    );

  return (
    <div
      className="my-1.5 w-full min-w-0 max-w-full rounded-md border text-xs overflow-hidden"
      style={{
        background: 'var(--bg-subtle)',
        borderColor: 'var(--border-color)',
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left cursor-pointer hover:opacity-80"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
          <Wrench className="h-3 w-3 shrink-0 opacity-70" />
          <span className="truncate font-medium">{block.title}</span>
          <span
            className="shrink-0 rounded px-1 py-0.2 text-[10px]"
            style={{
              background: 'var(--bg-panel)',
              color: 'var(--text-muted)',
            }}
          >
            {block.kind}
          </span>
        </div>
        {statusIcon}
      </button>

      {expanded && (
        <div
          className="border-t px-2.5 py-2 space-y-1.5 text-[11px]"
          style={{
            borderColor: 'var(--border-color)',
            background: 'var(--bg-panel)',
          }}
        >
          {block.locations && block.locations.length > 0 && (
            <div style={{ color: 'var(--text-secondary)' }}>
              路径：{block.locations.join(', ')}
            </div>
          )}
          {block.input !== undefined && (
            <div>
              <div className="font-medium mb-0.5" style={{ color: 'var(--text-muted)' }}>
                输入参数：
              </div>
              <pre className="max-h-36 overflow-auto rounded p-1.5 bg-black/5">
                {typeof block.input === 'string'
                  ? block.input
                  : JSON.stringify(block.input, null, 2)}
              </pre>
            </div>
          )}
          {block.output !== undefined && (
            <div>
              <div className="font-medium mb-0.5" style={{ color: 'var(--text-muted)' }}>
                执行输出：
              </div>
              <pre className="max-h-40 overflow-auto rounded p-1.5 bg-black/5">
                {typeof block.output === 'string'
                  ? block.output
                  : JSON.stringify(block.output, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
