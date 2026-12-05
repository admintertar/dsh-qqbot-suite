/**
 * 短期消息缓冲队列
 * - 容量控制（消息数 + 字节数）
 * - 定时刷新到后台处理
 * - 自动清理过期消息
 */
import { DeduplicationLogic } from './dedup';
import { getJsonSize } from '../utils';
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
            this.logger?.warn(`[buffer] Cannot add message to destroyed buffer. messageId: ${msg.messageId}`);
            return false;
        }
        // 1. 去重检查
        if (this.dedup.isDuplicate(msg)) {
            return false;
        }
        // 2. 计算消息大小
        const msgSize = getJsonSize(msg);
        // 3. 检查是否满
        if (this.isFull(msgSize)) {
            this.logger?.warn('[buffer] Buffer full, triggering flush... ' +
                `(messages: ${this.messages.size}/${this.config.maxMessages}, ` +
                `bytes: ${this.sizeBytes}/${this.config.maxBytes})`);
            // 立即同步刷新
            try {
                // 先刷新现有消息
                const existingBatch = Array.from(this.messages.values()).sort((a, b) => a.receivedAt - b.receivedAt);
                if (this.flushCallback && existingBatch.length > 0) {
                    // 同步调用回调
                    const result = this.flushCallback(existingBatch);
                    if (result instanceof Promise) {
                        result.catch(err => {
                            this.logger?.error('[buffer] Flush failed:', err);
                        });
                    }
                }
                // 清空缓冲
                this.messages.clear();
                this.sizeBytes = 0;
            }
            catch (err) {
                this.logger?.error('[buffer] Flush failed:', err);
            }
            // 满了再试一次
            if (this.isFull(msgSize)) {
                this.logger?.warn('[buffer] Still full after flush, dropping message');
                return false;
            }
        }
        // 4. 添加消息
        this.messages.set(msg.messageId, msg);
        this.sizeBytes += msgSize;
        this.logger?.debug(`[buffer] Added message ${msg.messageId}, ` +
            `buffer: ${this.messages.size} messages, ${this.getSizeMB().toFixed(2)}MB`);
        return true;
    }
    /**
     * 强制刷新缓冲到后台处理
     */
    async flush() {
        if (this.messages.size === 0) {
            return;
        }
        // 按时间排序
        const batch = Array.from(this.messages.values()).sort((a, b) => a.receivedAt - b.receivedAt);
        this.logger?.info(`[buffer] Flushing ${batch.length} messages (${this.getSizeMB().toFixed(2)}MB)...`);
        try {
            // 调用刷新回调
            if (this.flushCallback) {
                await this.flushCallback(batch);
            }
            // 刷新成功，清空缓冲
            this.messages.clear();
            this.sizeBytes = 0;
            this.logger?.info('[buffer] Flush completed successfully');
        }
        catch (err) {
            this.logger?.error('[buffer] Flush failed:', err);
            throw err;
        }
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
            if (this.messages.size > 0) {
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