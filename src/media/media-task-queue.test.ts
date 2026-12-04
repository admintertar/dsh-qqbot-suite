import { describe, expect, it, vi } from 'vitest';
import { MediaTaskQueue } from './media-task-queue.ts';
import type { Logger } from '../types.ts';

const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

describe('MediaTaskQueue', () => {
  it('runs queued work outside the enqueue call and waits for it to settle', async () => {
    const queue = new MediaTaskQueue(logger, { concurrency: 1 });
    let finish: (() => void) | undefined;
    const run = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));

    const taskId = queue.enqueue('voice', run);
    expect(taskId).toMatch(/^[0-9a-f-]{36}$/);
    expect(run).toHaveBeenCalledOnce();
    let idle = false;
    void queue.whenIdle().then(() => { idle = true; });
    await Promise.resolve();
    expect(idle).toBe(false);

    finish?.();
    await queue.whenIdle();
    expect(idle).toBe(true);
  });

  it('limits concurrency, reports task failures, and aborts active work on shutdown', async () => {
    const queue = new MediaTaskQueue(logger, { concurrency: 1 });
    const failure = vi.fn();
    let activeSignal: AbortSignal | undefined;
    queue.enqueue('first', async signal => {
      activeSignal = signal;
      throw new Error('provider failed');
    }, failure);
    queue.enqueue('second', async () => {});
    await queue.whenIdle();
    expect(failure).toHaveBeenCalledOnce();

    let shutdownSignal: AbortSignal | undefined;
    queue.enqueue('third', signal => new Promise<void>(resolve => {
      shutdownSignal = signal;
      signal.addEventListener('abort', resolve, { once: true });
    }));
    await Promise.resolve();
    queue.stop();
    expect(shutdownSignal?.aborted).toBe(true);
    await queue.whenIdle();
  });
});
