import { useState } from 'react';
import {
  Check,
  ClipboardPaste,
  ExternalLink,
  MonitorSmartphone,
  X,
} from 'lucide-react';
import type { ExternalHandoffCardBlock } from '@weagent/shared';
import { api } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

export function ExternalHandoffCard({
  block,
  projectId,
}: {
  block: ExternalHandoffCardBlock;
  projectId: string | null;
}) {
  const { loadProjectContext, pushToast } = useAppStore();
  const [editing, setEditing] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [saveAsArtifact, setSaveAsArtifact] = useState(Boolean(projectId));
  const [submitting, setSubmitting] = useState(false);

  const handleReopen = async () => {
    try {
      await api.reopenExternalHandoff(block.handoffId);
      pushToast(`已重新复制任务并唤起 ${block.appName}`, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '唤起失败', 'error');
    }
  };

  const handlePasteFromClipboard = async () => {
    setSubmitting(true);
    try {
      let clip = '';
      try {
        const res = await api.readClipboard();
        clip = res.text;
      } catch {
        clip = await navigator.clipboard.readText();
      }
      if (!clip.trim()) {
        pushToast('剪贴板为空，请先在客户端复制结果或点击手动输入', 'error');
        setEditing(true);
        return;
      }
      const resolved = await api.resolveExternalHandoff(block.handoffId, {
        action: 'complete',
        replyText: clip,
        saveAsArtifact,
      });
      if (resolved.artifact && projectId) {
        await loadProjectContext(projectId);
      }
      pushToast('已将客户端结果回流至对话', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '回流失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleManualSubmit = async () => {
    if (!replyText.trim()) {
      pushToast('请输入或粘贴回流内容', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const resolved = await api.resolveExternalHandoff(block.handoffId, {
        action: 'complete',
        replyText: replyText.trim(),
        saveAsArtifact,
      });
      if (resolved.artifact && projectId) {
        await loadProjectContext(projectId);
      }
      setEditing(false);
      pushToast('结果已回流', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '提交失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    setSubmitting(true);
    try {
      await api.resolveExternalHandoff(block.handoffId, {
        action: 'cancel',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="my-2 rounded-lg border p-3 text-xs space-y-2"
      style={{
        background: 'var(--bg-subtle)',
        borderColor:
          block.status === 'waiting_reply'
            ? '#3b82f6'
            : 'var(--border-color)',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold">
          <MonitorSmartphone className="h-4 w-4 text-blue-500" />
          <span>桌面客户端协作：{block.appName}</span>
        </div>
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
            block.status === 'waiting_reply'
              ? 'bg-blue-500/15 text-blue-600'
              : block.status === 'completed'
                ? 'bg-[#07c160]/15 text-[#07c160]'
                : 'bg-neutral-500/15 text-neutral-500'
          }`}
        >
          {block.status === 'waiting_reply'
            ? '等待回流结果'
            : block.status === 'completed'
              ? '已回流'
              : '已取消'}
        </span>
      </div>

      {block.status === 'waiting_reply' && (
        <>
          <div
            className="text-[11px] leading-relaxed"
            style={{ color: 'var(--text-secondary)' }}
          >
            已自动组装上下文并复制到剪贴板，同时尝试唤起 <strong>{block.appName}</strong>。
            请在客户端窗口按 <code>⌘V</code> 发送执行，复制回复后点击下方按钮回流到 WeAgent。
          </div>

          {editing && (
            <div className="space-y-2 pt-1">
              <textarea
                rows={4}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                placeholder={`在此粘贴或编辑来自 ${block.appName} 的回复内容...`}
                className="w-full rounded-md border p-2 text-xs outline-none"
                style={{
                  background: 'var(--bg-panel)',
                  borderColor: 'var(--border-color)',
                }}
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="rounded border px-2.5 py-1 cursor-pointer"
                  style={{ borderColor: 'var(--border-color)' }}
                >
                  收起
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleManualSubmit()}
                  className="inline-flex items-center gap-1 rounded px-3 py-1 font-medium text-white cursor-pointer"
                  style={{ background: 'var(--accent-green)' }}
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>确认回流</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
              <input
                type="checkbox"
                checked={saveAsArtifact}
                onChange={(e) => setSaveAsArtifact(e.target.checked)}
              />
              <span>同时保存到项目产物库</span>
            </label>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleReopen()}
                className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 hover:bg-black/5 cursor-pointer"
                style={{ borderColor: 'var(--border-color)' }}
              >
                <ExternalLink className="h-3 w-3" />
                <span>重新唤起</span>
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setEditing((v) => !v)}
                className="rounded-md border px-2.5 py-1 hover:bg-black/5 cursor-pointer"
                style={{ borderColor: 'var(--border-color)' }}
              >
                手动编辑
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleCancel()}
                className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-red-500 hover:bg-red-500/10 cursor-pointer"
                style={{ borderColor: 'var(--border-color)' }}
              >
                <X className="h-3 w-3" />
                <span>取消</span>
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handlePasteFromClipboard()}
                className="inline-flex items-center gap-1 rounded-md px-3 py-1 font-medium text-white cursor-pointer disabled:opacity-50"
                style={{ background: 'var(--accent-green)' }}
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                <span>从剪贴板一键回流</span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
