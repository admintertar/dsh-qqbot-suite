/**
 * 去重逻辑 - 防止重复消息进入缓冲
 */
import { hashMessage } from '../utils';
export class DeduplicationLogic {
    logger;
    recentMessageIds = new Set();
    hashToTime = new Map();
    DEDUP_WINDOW_MS = 60000; // 1分钟内去重
    cleanupTimer;
    constructor(logger) {
        this.logger = logger;
        this.startCleanupTimer();
    }
    /**
     * 检查消息是否重复
     */
    isDuplicate(msg) {
        // 1. 完全相同messageId（QQ保证唯一）
        if (this.recentMessageIds.has(msg.messageId)) {
            this.logger?.debug(`[dedup] Message ID duplicate: ${msg.messageId}`);
            return true;
        }
        // 2. 内容hash去重（防止客户端重发）
        const hash = hashMessage(msg.source.senderId, msg.content, msg.receivedAt);
        const lastTime = this.hashToTime.get(hash);
        if (lastTime && Date.now() - lastTime < this.DEDUP_WINDOW_MS) {
            this.logger?.debug(`[dedup] Content duplicate: ${msg.messageId}`);
            return true;
        }
        // 不是重复，记录
        this.recentMessageIds.add(msg.messageId);
        if (!this.hashToTime.has(hash)) {
            this.hashToTime.set(hash, Date.now());
        }
        return false;
    }
    /**
     * 启动定期清理
     */
    startCleanupTimer() {
        this.cleanupTimer = setInterval(() => {
            this.cleanup();
        }, this.DEDUP_WINDOW_MS);
        // 允许进程在此计时器上退出
        if (this.cleanupTimer.unref) {
            this.cleanupTimer.unref();
        }
    }
    /**
     * 清理过期的hash记录
     */
    cleanup() {
        const cutoff = Date.now() - this.DEDUP_WINDOW_MS;
        let cleaned = 0;
        for (const [hash, time] of this.hashToTime.entries()) {
            if (time < cutoff) {
                this.hashToTime.delete(hash);
                cleaned++;
            }
        }
        if (cleaned > 0) {
            this.logger?.debug(`[dedup] Cleaned ${cleaned} expired hashes`);
        }
    }
    /**
     * 销毁，清理定时器
     */
    destroy() {
        if (this.cleanupTimer) {
            clearInterval(this.cleanupTimer);
            this.cleanupTimer = undefined;
        }
    }
    /**
     * 获取统计信息
     */
    getStats() {
        return {
            recentMessageIds: this.recentMessageIds.size,
            hashesTracked: this.hashToTime.size,
        };
    }
}
//# sourceMappingURL=dedup.js.map