import { describe, expect, it } from 'vitest';
import { ProjectWriteLock } from './worktree.js';

describe('@weagent/orchestrator', () => {
  it('serializes concurrent acquisitions on the same projectId', async () => {
    const lock = new ProjectWriteLock();
    const order: string[] = [];

    const p1 = (async () => {
      const release = await lock.acquire('proj_1');
      order.push('start_1');
      await new Promise((r) => setTimeout(r, 40));
      order.push('end_1');
      release();
    })();

    const p2 = (async () => {
      const release = await lock.acquire('proj_1');
      order.push('start_2');
      order.push('end_2');
      release();
    })();

    await Promise.all([p1, p2]);
    expect(order).toEqual(['start_1', 'end_1', 'start_2', 'end_2']);
  });
});
