import { randomUUID } from 'node:crypto';
import type { Logger } from '../types.ts';

export interface MediaTaskQueueOptions {
  concurrency?: number;
  maxQueued?: number;
  onFailure?: (taskId: string, label: string, error: unknown) => void | Promise<void>;
}

interface MediaTask {
  id: string;
  label: string;
  run: (signal: AbortSignal) => Promise<void>;
  onFailure?: (taskId: string, label: string, error: unknown) => void | Promise<void>;
}

/** Runs already-authorized media work outside the calling agent turn. */
export class MediaTaskQueue {
  private readonly pending: MediaTask[] = [];
  private readonly logger: Logger;
  private readonly concurrency: number;
  private readonly maxQueued: number;
  private readonly onFailure?: MediaTaskQueueOptions['onFailure'];
  private active = 0;
  private stopped = false;
  private readonly controllers = new Set<AbortController>();
  private idleWaiters: Array<() => void> = [];

  public constructor(logger: Logger, options: MediaTaskQueueOptions = {}) {
    this.logger = logger;
    this.concurrency = Math.max(1, options.concurrency ?? 2);
    this.maxQueued = Math.max(0, options.maxQueued ?? 50);
    this.onFailure = options.onFailure;
  }

  public enqueue(label: string, run: (signal: AbortSignal) => Promise<void>, onFailure?: MediaTask['onFailure']): string {
    if (this.stopped) throw new Error('媒体后台任务队列正在关闭。');
    if (this.active >= this.concurrency && this.pending.length >= this.maxQueued) {
      throw new Error('媒体后台任务队列已满，请稍后重试。');
    }
    const id = randomUUID();
    this.pending.push({ id, label, run, onFailure });
    this.pump();
    return id;
  }

  public stop(): void {
    this.stopped = true;
    for (const controller of this.controllers) controller.abort(new Error('插件正在关闭。'));
    const discarded = this.pending.splice(0);
    for (const task of discarded) {
      this.logger.warn(`im-qqbot: 插件关闭时丢弃媒体任务 ${task.id} (${task.label})`);
    }
    this.notifyIdleIfNeeded();
  }

  public whenIdle(): Promise<void> {
    if (this.active === 0 && this.pending.length === 0) return Promise.resolve();
    return new Promise(resolve => this.idleWaiters.push(resolve));
  }

  private pump(): void {
    while (!this.stopped && this.active < this.concurrency && this.pending.length > 0) {
      const task = this.pending.shift();
      if (!task) return;
      const controller = new AbortController();
      this.controllers.add(controller);
      this.active += 1;
      void task.run(controller.signal).catch(async error => {
        if (controller.signal.aborted) return;
        this.logger.warn(`im-qqbot: 媒体任务失败 ${task.id} (${task.label}): ${error instanceof Error ? error.message : String(error)}`);
        try {
          await task.onFailure?.(task.id, task.label, error);
          await this.onFailure?.(task.id, task.label, error);
        } catch (notifyError) {
          this.logger.warn(`im-qqbot: 媒体任务失败通知也未送达 ${task.id}: ${notifyError instanceof Error ? notifyError.message : String(notifyError)}`);
        }
      }).finally(() => {
        this.controllers.delete(controller);
        this.active -= 1;
        this.pump();
        this.notifyIdleIfNeeded();
      });
    }
  }

  private notifyIdleIfNeeded(): void {
    if (this.active !== 0 || this.pending.length !== 0) return;
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }
}
