import { describe, expect, it } from 'vitest';
import { AdapterRegistry } from './registry.js';

describe('@weagent/adapters', () => {
  it('registers all 9 local & chat adapters', () => {
    const registry = new AdapterRegistry();
    expect(registry.get('antigravity').isStatefulSession).toBe(true);
    expect(registry.get('workbuddy').isStatefulSession).toBe(true);
    expect(registry.get('deepseek_harness').isStatefulSession).toBe(true);
    expect(registry.get('doubao_cli').isStatefulSession).toBe(true);
    expect(registry.get('codex').isStatefulSession).toBe(true);
    expect(registry.get('claude').isStatefulSession).toBe(true);
    expect(registry.get('gemini').isStatefulSession).toBe(false);
    expect(registry.get('openai_compat').isStatefulSession).toBe(false);
    expect(registry.get('desktop_bridge').isStatefulSession).toBe(false);
  });
});
