import { describe, expect, it } from 'vitest';
import {
  groupAntigravityModels,
  reconcileEffortForModel,
  resolveAntigravityModelId,
  splitModelAndEffort,
} from './reasoning.js';

describe('reasoning helpers', () => {
  const rawAgy = [
    { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
    { id: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
    { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
    { id: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
    { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
    { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  ];

  it('groups Antigravity effort variants into clean base models', () => {
    const grouped = groupAntigravityModels(rawAgy);
    expect(grouped).toHaveLength(3);

    const neon = grouped.find((m) => m.id === 'gemini-4-neon');
    expect(neon).toBeDefined();
    expect(neon?.name).toBe('Gemini 4 Neon');
    expect(neon?.supportedEfforts).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(neon?.defaultEffort).toBe('high');
    expect(neon?.effortVariantIds?.xhigh).toBe('gemini-4-neon-xhigh');

    const opus = grouped.find((m) => m.id === 'claude-opus-5-5');
    expect(opus?.supportedEfforts).toEqual(['medium', 'high']);

    const orch = grouped.find((m) => m.id === 'gemini-pro-orchestrator-neon');
    expect(orch?.name).toBe('Orchestrator (Neon)');
    expect(orch?.supportedEfforts).toEqual([]);
  });

  it('splits legacy suffixed model IDs and resolves back to exact variant IDs', () => {
    const grouped = groupAntigravityModels(rawAgy);

    const legacy = splitModelAndEffort('gemini-4-neon-low', undefined, grouped);
    expect(legacy.baseModelId).toBe('gemini-4-neon');
    expect(legacy.effort).toBe('low');

    const overridden = splitModelAndEffort('gemini-4-neon-low', 'xhigh', grouped);
    expect(overridden.baseModelId).toBe('gemini-4-neon');
    expect(overridden.effort).toBe('xhigh');

    expect(resolveAntigravityModelId('gemini-4-neon', 'xhigh', grouped)).toBe(
      'gemini-4-neon-xhigh',
    );
    expect(resolveAntigravityModelId('gemini-4-neon-low', 'medium', grouped)).toBe(
      'gemini-4-neon-medium',
    );
    expect(resolveAntigravityModelId('gemini-4-neon-low', undefined, grouped)).toBe(
      'gemini-4-neon-low',
    );
    expect(
      resolveAntigravityModelId('gemini-pro-orchestrator-neon', 'high', grouped),
    ).toBe('gemini-pro-orchestrator-neon');
  });

  it('reconciles reasoning effort when switching models', () => {
    const grouped = groupAntigravityModels(rawAgy);
    const neon = grouped.find((m) => m.id === 'gemini-4-neon');
    const opus = grouped.find((m) => m.id === 'claude-opus-5-5');
    const orch = grouped.find((m) => m.id === 'gemini-pro-orchestrator-neon');

    expect(reconcileEffortForModel('xhigh', neon)).toBe('xhigh');
    // xhigh is not supported on opus -> falls back to defaultEffort ('high')
    expect(reconcileEffortForModel('xhigh', opus)).toBe('high');
    // orch has no supportedEfforts -> 'default'
    expect(reconcileEffortForModel('high', orch)).toBe('default');
    // Codex/WorkBuddy model with defaultEffort 'default'
    expect(
      reconcileEffortForModel('default', {
        id: 'gpt-5-codex',
        name: 'GPT-5 Codex',
        supportedEfforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium',
      }),
    ).toBe('default');
  });
});
