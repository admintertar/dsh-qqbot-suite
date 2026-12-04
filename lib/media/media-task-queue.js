import { randomUUID } from 'node:crypto';
/** Runs already-authorized media work outside the calling agent turn. */
export class MediaTaskQueue {
    pending = [];
    logger;
    concurrency;
    maxQueued;
    onFailure;
    active = 0;
    stopped = false;
    controllers = new Set();
    idleWaiters = [];
    constructor(logger, options = {}) {
        this.logger = logger;
        this.concurrency = Math.max(1, options.concurrency ?? 2);
        this.maxQueued = Math.max(0, options.maxQueued ?? 50);
        this.onFailure = options.onFailure;
    }
    enqueue(label, run, onFailure) {
        if (this.stopped)
            throw new Error('媒体后台任务队列正在关闭。');
        if (this.active >= this.concurrency && this.pending.length >= this.maxQueued) {
            throw new Error('媒体后台任务队列已满，请稍后重试。');
        }
        const id = randomUUID();
        this.pending.push({ id, label, run, onFailure });
        this.pump();
        return id;
    }
    stop() {
        this.stopped = true;
        for (const controller of this.controllers)
            controller.abort(new Error('插件正在关闭。'));
        const discarded = this.pending.splice(0);
        for (const task of discarded) {
            this.logger.warn(`im-qqbot: 插件关闭时丢弃媒体任务 ${task.id} (${task.label})`);
        }
        this.notifyIdleIfNeeded();
    }
    whenIdle() {
        if (this.active === 0 && this.pending.length === 0)
            return Promise.resolve();
        return new Promise(resolve => this.idleWaiters.push(resolve));
    }
    pump() {
        while (!this.stopped && this.active < this.concurrency && this.pending.length > 0) {
            const task = this.pending.shift();
            if (!task)
                return;
            const controller = new AbortController();
            this.controllers.add(controller);
            this.active += 1;
            void task.run(controller.signal).catch(async (error) => {
                if (controller.signal.aborted)
                    return;
                this.logger.warn(`im-qqbot: 媒体任务失败 ${task.id} (${task.label}): ${error instanceof Error ? error.message : String(error)}`);
                try {
                    await task.onFailure?.(task.id, task.label, error);
                    await this.onFailure?.(task.id, task.label, error);
                }
                catch (notifyError) {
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
    notifyIdleIfNeeded() {
        if (this.active !== 0 || this.pending.length !== 0)
            return;
        const waiters = this.idleWaiters.splice(0);
        for (const resolve of waiters)
            resolve();
    }
}
//# sourceMappingURL=media-task-queue.js.map