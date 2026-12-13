export class ProjectWriteLock {
  private readonly queues = new Map<string, Promise<void>>();

  async acquire(projectId: string, signal?: AbortSignal): Promise<() => void> {
    const prev = this.queues.get(projectId) ?? Promise.resolve();
    let releaseFn!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseFn = resolve;
    });

    const tail = prev.then(() => current);
    this.queues.set(projectId, tail);

    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        releaseFn();
        reject(new Error('Aborted while waiting for project write lock'));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      prev.then(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      });
    });

    let released = false;
    return () => {
      if (released) return;
      released = true;
      releaseFn();
      if (this.queues.get(projectId) === tail) {
        this.queues.delete(projectId);
      }
    };
  }
}
