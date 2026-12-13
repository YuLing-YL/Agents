import { describe, expect, it } from 'vitest';
import {
  classifyToolCallRisk,
  computeEffectivePermissionTier,
} from './permissions.js';

describe('permissions', () => {
  it('computes effective tier strictly downwards (min of agent and ceiling)', () => {
    expect(computeEffectivePermissionTier('full_auto', 'ask_all_writes')).toBe('ask_all_writes');
    expect(computeEffectivePermissionTier('ask_all_writes', 'full_auto')).toBe('ask_all_writes');
    expect(computeEffectivePermissionTier('full_auto', 'read_only')).toBe('read_only');
    expect(computeEffectivePermissionTier('read_only', 'full_auto')).toBe('read_only');
    expect(computeEffectivePermissionTier('ask_high_risk', 'ask_high_risk')).toBe('ask_high_risk');
  });

  it('classifies tool call risk accurately', () => {
    expect(classifyToolCallRisk('read', 'Read file', { path: 'a.ts' })).toEqual({
      isMutating: false,
      riskLevel: 'low',
    });

    const editRisk = classifyToolCallRisk('edit', 'Edit src/app.ts', { path: 'src/app.ts' });
    expect(editRisk.isMutating).toBe(true);
    expect(editRisk.riskLevel).toBe('medium');

    const highRisk = classifyToolCallRisk('execute', 'Run shell', { command: 'rm -rf ./dist' });
    expect(highRisk.isMutating).toBe(true);
    expect(highRisk.riskLevel).toBe('high');

    const resetRisk = classifyToolCallRisk('bash', 'git reset --hard HEAD~1');
    expect(resetRisk.isMutating).toBe(true);
    expect(resetRisk.riskLevel).toBe('high');
  });
});
