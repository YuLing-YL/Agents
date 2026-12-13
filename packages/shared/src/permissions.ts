import type { PermissionTier, RiskLevel } from './models.js';

export const PERMISSION_TIER_RANK: Record<PermissionTier, number> = {
  read_only: 0,
  ask_all_writes: 1,
  ask_high_risk: 2,
  full_auto: 3,
};

export const PERMISSION_TIER_LABELS: Record<PermissionTier, string> = {
  read_only: '只读模式',
  ask_all_writes: '写操作全审',
  ask_high_risk: '仅高危操作需审',
  full_auto: '完全自动放行',
};

export function computeEffectivePermissionTier(
  agentTier: PermissionTier,
  chatCeiling: PermissionTier,
): PermissionTier {
  return PERMISSION_TIER_RANK[agentTier] <= PERMISSION_TIER_RANK[chatCeiling]
    ? agentTier
    : chatCeiling;
}

const READ_ONLY_KINDS = new Set([
  'read',
  'search',
  'glob',
  'grep',
  'list',
  'fetch',
  'think',
  'view_file',
  'find_by_name',
  'grep_search',
  'list_dir',
]);

const MUTATING_KINDS = new Set([
  'edit',
  'write',
  'delete',
  'execute',
  'shell',
  'bash',
  'terminal',
  'run_command',
  'write_file',
  'edit_file',
  'create_file',
  'delete_file',
  'move_file',
]);

const HIGH_RISK_COMMAND_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f?|-[a-zA-Z]*f[a-zA-Z]*r|--recursive|--force)\b/i, reason: '递归或强制删除文件' },
  { pattern: /\bgit\s+reset\s+--hard\b/i, reason: 'Git 强制重置工作区' },
  { pattern: /\bgit\s+push\s+(-f|--force|--force-with-lease)\b/i, reason: 'Git 强制推送' },
  { pattern: /\bgit\s+clean\s+-[a-zA-Z]*f/i, reason: 'Git 清理未跟踪文件' },
  { pattern: /\bsudo\b/i, reason: '提权执行命令' },
  { pattern: /\b(curl|wget)\b[^|\n]*\|\s*(sh|bash|zsh)\b/i, reason: '下载并直接执行远端脚本' },
  { pattern: /\b(chmod|chown)\s+(-R\s+)?[0-7]{3,4}\b/i, reason: '修改文件权限或属主' },
  { pattern: /\b(mkfs|dd\s+if=|shutdown|reboot|killall|pkill)\b/i, reason: '系统或进程破坏性命令' },
  { pattern: /\bdrop\s+(table|database|schema)\b/i, reason: '数据库删表或删库语句' },
];

export interface ToolCallRiskAssessment {
  isMutating: boolean;
  riskLevel: RiskLevel;
  reason?: string;
}

export function classifyToolCallRisk(
  kind: string,
  title: string,
  input?: unknown,
): ToolCallRiskAssessment {
  const normalizedKind = (kind || '').toLowerCase().trim();
  const normalizedTitle = (title || '').toLowerCase();
  const serializedInput =
    typeof input === 'string'
      ? input
      : input !== undefined
        ? JSON.stringify(input)
        : '';

  const combinedText = `${normalizedTitle} ${serializedInput}`;

  for (const rule of HIGH_RISK_COMMAND_PATTERNS) {
    if (rule.pattern.test(combinedText)) {
      return {
        isMutating: true,
        riskLevel: 'high',
        reason: rule.reason,
      };
    }
  }

  if (
    normalizedKind === 'delete' ||
    normalizedKind === 'delete_file' ||
    /\b(delete|remove|unlink)\b/.test(normalizedTitle)
  ) {
    return {
      isMutating: true,
      riskLevel: 'high',
      reason: '删除文件操作',
    };
  }

  if (MUTATING_KINDS.has(normalizedKind)) {
    const isCommand =
      normalizedKind === 'execute' ||
      normalizedKind === 'shell' ||
      normalizedKind === 'bash' ||
      normalizedKind === 'terminal' ||
      normalizedKind === 'run_command';
    return {
      isMutating: true,
      riskLevel: isCommand ? 'medium' : 'medium',
      reason: isCommand ? '执行终端命令' : '修改或写入本地文件',
    };
  }

  if (READ_ONLY_KINDS.has(normalizedKind)) {
    return {
      isMutating: false,
      riskLevel: 'low',
    };
  }

  if (
    /\b(write|edit|patch|create|modify|save|exec|run|install|command|terminal)\b/.test(
      normalizedTitle,
    )
  ) {
    return {
      isMutating: true,
      riskLevel: 'medium',
      reason: '可能变更状态的工具调用',
    };
  }

  return {
    isMutating: false,
    riskLevel: 'low',
  };
}
