/**
 * 短期消息缓冲队列
 * - 容量控制（消息数 + 字节数）
 * - 定时刷新到后台处理
 * - 自动清理过期消息
 */
import { DeduplicationLogic } from "./dedup.js";
import { getJsonSize } from "../utils.js";
export const DEFAULT_BUFFER_CONFIG = {
    maxMessages: 10000, // 最多10K条消息
    maxBytes: 50 * 1024 * 1024, // 最多50MB
    flushIntervalMs: 15 * 60 * 1000, // 15分钟定时刷新
    ttlMs: 30 * 60 * 1000, // 单条消息30分钟后过期
};
export class MessageBuffer {
    config;
    logger;
    messages = new Map();
    sizeBytes = 0;
    flushTimer;
    dedup;
    flushCallback;
    retryBatch;
    inFlight;
    destroyed = false;
    constructor(config = DEFAULT_BUFFER_CONFIG, logger) {
        this.config = config;
        this.logger = logger;
        this.dedup = new DeduplicationLogic(logger);
        this.startFlushTimer();
    }
    /**
     * 设置刷新回调
     */
    setFlushCallback(callback) {
        this.flushCallback = callback;
    }
    /**
     * 添加消息到缓冲
     * 返回true=成功添加，false=缓冲满或重复或已销毁
     */
    add(msg) {
        // 检查缓冲是否已销毁
        if (this.destroyed) {
            this.logger?.warn('[group-memory] buffer rejected message because it is closed');
            return false;
        }
        const msgSize = getJsonSize(msg);
        if (msgSize > this.config.maxBytes)
            return false;
        if (this.isFull(msgSize)) {
            if (this.inFlight) {
                this.logger?.warn('[group-memory] buffer at capacity while flush is in flight');
                return false;
            }
            void this.flush().catch(err => this.logger?.error('[buffer] Flush failed:', err));
            if (this.isFull(msgSize)) {
                this.logger?.warn('[group-memory] buffer remains at capacity after flush was requested');
                return false;
            }
        }
        if (this.dedup.isDuplicate(msg))
            return false;
        // 4. 添加消息
        this.messages.set(JSON.stringify([msg.source.channelId, msg.messageId]), msg);
        this.sizeBytes += msgSize;
        this.logger?.debug(`[group-memory] buffer accepted messages=${this.messages.size} sizeMB=${this.getSizeMB().toFixed(2)}`);
        return true;
    }
    /**
     * 强制刷新缓冲到后台处理
     */
    async flush() {
        if (this.inFlight) {
            await this.inFlight;
            if (this.messages.size)
                await this.flush();
            return;
        }
        if (this.destroyed || !this.flushCallback || (!this.retryBatch && !this.messages.size))
            return;
        const batch = Array.from(this.messages.values()).sort((a, b) => a.receivedAt - b.receivedAt);
        const started = Date.now();
        const previous = this.retryBatch;
        // Retry before detaching more messages. Each queue remains independently bounded.
        if (previous) {
            this.inFlight = (async () => { await this.flushCallback(previous); this.retryBatch = undefined; })()
                .finally(() => { this.inFlight = undefined; });
            await this.inFlight;
            return this.flush();
        }
        this.messages = new Map();
        this.sizeBytes = 0;
        const run = async () => {
            try {
                this.logger?.debug(`[group-memory] flush started messages=${batch.length}`);
                await this.flushCallback(batch);
                this.logger?.debug(`[group-memory] flush completed messages=${batch.length} elapsedMs=${Date.now() - started}`);
            }
            catch (error) {
                if (!this.destroyed)
                    this.retryBatch = batch;
                this.logger?.error(`[group-memory] flush failed messages=${batch.length} retainedForRetry=${!this.destroyed} elapsedMs=${Date.now() - started}: ${error instanceof Error ? error.message : String(error)}`);
                throw error;
            }
        };
        this.inFlight = run().finally(() => { this.inFlight = undefined; });
        return this.inFlight;
    }
    /**
     * 清理过期消息
     */
    cleanup() {
        const now = Date.now();
        let cleaned = 0;
        for (const [id, msg] of this.messages.entries()) {
            if (msg.expiresAt < now) {
                const size = getJsonSize(msg);
                this.messages.delete(id);
                this.sizeBytes -= size;
                cleaned++;
            }
        }
        if (cleaned > 0) {
            this.logger?.debug(`[buffer] Cleaned ${cleaned} expired messages, ` +
                `remaining: ${this.messages.size}`);
        }
    }
    /**
     * 启动定时刷新
     */
    startFlushTimer() {
        this.flushTimer = setInterval(() => {
            this.cleanup();
            if (this.retryBatch || this.messages.size > 0) {
                this.flush().catch(err => {
                    this.logger?.error('[buffer] Timer flush failed:', err);
                });
            }
        }, this.config.flushIntervalMs);
        // 允许进程在此计时器上退出
        if (this.flushTimer.unref) {
            this.flushTimer.unref();
        }
    }
    /**
     * 销毁，清理资源
     */
    destroy() {
        if (this.flushTimer) {
            clearInterval(this.flushTimer);
            this.flushTimer = undefined;
        }
        this.dedup.destroy();
        this.retryBatch = undefined;
        this.messages.clear();
        this.sizeBytes = 0;
        this.destroyed = true;
        this.logger?.info('[buffer] Buffer destroyed');
    }
    /**
     * 检查缓冲是否满
     */
    isFull(additionalSize) {
        return (this.messages.size >= this.config.maxMessages ||
            this.sizeBytes + additionalSize > this.config.maxBytes);
    }
    /**
     * 获取缓冲大小（MB）
     */
    getSizeMB() {
        return this.sizeBytes / (1024 * 1024);
    }
    /**
     * 获取统计信息
     */
    getStats() {
        const utilization = ((this.messages.size / this.config.maxMessages) * 100).toFixed(1);
        const bytesUtilization = ((this.sizeBytes / this.config.maxBytes) * 100).toFixed(1);
        return {
            messageCount: this.messages.size,
            maxMessages: this.config.maxMessages,
            sizeBytes: this.sizeBytes,
            sizeMB: this.getSizeMB().toFixed(2),
            maxBytes: this.config.maxBytes,
            messageUtilization: `${utilization}%`,
            bytesUtilization: `${bytesUtilization}%`,
            dedupStats: this.dedup.getStats(),
        };
    }
}
//# sourceMappingURL=message-buffer.js.map