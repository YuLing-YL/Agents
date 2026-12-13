import { Plus } from 'lucide-react';
import {
  REASONING_EFFORT_LABELS,
  type AgentProfile,
} from '@weagent/shared';

export function ContactListSidebar({
  agents,
  creating,
  selectedId,
  onStartCreate,
  onSelectAgent,
}: {
  agents: AgentProfile[];
  creating: boolean;
  selectedId: string | null;
  onStartCreate: () => void;
  onSelectAgent: (agentId: string) => void;
}) {
  return (
    <div
      className="flex h-full w-68 shrink-0 flex-col border-r"
      style={{
        background: 'var(--bg-sidebar)',
        borderColor: 'var(--border-color)',
      }}
    >
      <div
        className="flex items-center justify-between px-3 pt-4 pb-3 border-b app-drag-region"
        style={{ borderColor: 'var(--border-color)' }}
      >
        <span className="text-sm font-semibold app-no-drag">
          通讯录（Agent）
        </span>
        <button
          onClick={onStartCreate}
          className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-white cursor-pointer app-no-drag"
          style={{ background: 'var(--accent-green)' }}
        >
          <Plus className="h-3.5 w-3.5" />
          <span>新建</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {agents.map((a) => {
          const active = !creating && a.id === selectedId;
          return (
            <div
              key={a.id}
              onClick={() => onSelectAgent(a.id)}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 cursor-pointer"
              style={{
                background: active
                  ? 'var(--bg-sidebar-active)'
                  : 'transparent',
              }}
            >
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-xs font-bold text-white"
                style={{
                  background: a.kind === 'chat' ? '#3b82f6' : '#07c160',
                }}
              >
                {a.avatar}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{a.name}</div>
                <div
                  className="truncate text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {a.providerType} · {a.modelId}
                  {a.config.reasoningEffort &&
                  a.config.reasoningEffort !== 'default'
                    ? ` · 推理:${REASONING_EFFORT_LABELS[a.config.reasoningEffort]}`
                    : ''}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
