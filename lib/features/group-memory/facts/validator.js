/**
 * 事实验证和去重
 * - 基础验证（内容长度、置信度）
 * - 敏感内容检测
 * - 遗忘标记检查
 * - 相似度去重
 */
import { generateUuid, containsSensitiveContent } from '../utils';
export class FactValidator {
    db;
    logger;
    constructor(db, logger) {
        this.db = db;
        this.logger = logger;
    }
    /**
     * 验证和去重候选事实，返回应提交的Fact对象
     */
    async validateAndDeduplicate(candidates, appId, groupOpenId) {
        const validated = [];
        for (const candidate of candidates) {
            // 1. 基础验证
            if (!this.validateBasic(candidate)) {
                this.logger?.debug(`[validator] Failed basic validation: ${candidate.messageId}`);
                continue;
            }
            // 2. 检查是否已遗忘
            if (await this.isInForgottenList(appId, groupOpenId, candidate.source.messageId)) {
                this.logger?.debug(`[validator] Source in forgotten list: ${candidate.messageId}`);
                continue;
            }
            // 3. 检查重复（同源消息）
            const existing = this.findSimilarFact(appId, groupOpenId, candidate);
            if (existing &&
                existing.confidence >= candidate.confidence) {
                this.logger?.debug(`[validator] Duplicate with higher confidence: ${candidate.messageId}`);
                continue;
            }
            // 4. 转换为Fact
            const fact = this.candidateToFact(candidate, appId, groupOpenId);
            validated.push(fact);
        }
        return validated;
    }
    /**
     * 基础验证
     */
    validateBasic(candidate) {
        // 1. 内容长度检查（允许更长的内容，最长5000字符）
        if (!candidate.content ||
            candidate.content.length < 2 ||
            candidate.content.length > 5000) {
            return false;
        }
        // 2. 置信度检查
        if (candidate.confidence < 0.5) {
            return false;
        }
        // 3. 排除敏感内容
        if (containsSensitiveContent(candidate.content)) {
            this.logger?.warn(`[validator] Sensitive content detected: ${candidate.messageId}`);
            return false;
        }
        return true;
    }
    /**
     * 检查消息是否在遗忘列表中
     */
    async isInForgottenList(appId, groupOpenId, sourceMessageId) {
        try {
            const stmt = this.db.prepare(`
        SELECT 1 FROM forgotten_facts
        WHERE appId = ? AND groupOpenId = ? AND sourceMessageId = ?
        LIMIT 1
      `);
            const result = stmt.get(appId, groupOpenId, sourceMessageId);
            return !!result;
        }
        catch (err) {
            this.logger?.error('[validator] Error checking forgotten list:', err);
            return false;
        }
    }
    /**
     * 查找相似的事实
     */
    findSimilarFact(appId, groupOpenId, candidate) {
        try {
            const stmt = this.db.prepare(`
        SELECT * FROM facts
        WHERE appId = ? AND groupOpenId = ?
          AND category = ?
          AND status IN ('staged', 'committed')
          AND deletedAt IS NULL
        ORDER BY confidence DESC
        LIMIT 1
      `);
            const result = stmt.get(appId, groupOpenId, candidate.category);
            return result ? this.rowToFact(result) : null;
        }
        catch (err) {
            this.logger?.error('[validator] Error finding similar fact:', err);
            return null;
        }
    }
    /**
     * 候选转换为Fact
     */
    candidateToFact(candidate, appId, groupOpenId) {
        const now = Date.now();
        // 根据消息类型确定memberId
        let memberId;
        if (candidate.category === 'member_profile' ||
            candidate.type === 'self_description') {
            memberId = candidate.source.senderId;
        }
        else if (candidate.extractedMentions &&
            candidate.extractedMentions.length > 0) {
            // 对于有@的事实，取第一个被提及的成员
            memberId = candidate.extractedMentions[0];
        }
        // 分离 fact 和 detail
        const shortFact = candidate.content.substring(0, 200);
        const detail = candidate.content.length > 200 ? candidate.content : undefined;
        return {
            recordId: generateUuid(),
            ownership: {
                appId,
                groupOpenId,
                memberId,
            },
            category: candidate.category || 'decision',
            type: 'semantic', // MVP都当作语义记忆
            status: 'staged', // 新提取的都是staged，等待后台整理提交
            fact: shortFact,
            detail,
            topics: this.extractTopics(candidate.content),
            source: candidate.source,
            confidence: candidate.confidence,
            createdAt: now,
            updatedAt: now,
        };
    }
    /**
     * 提取主题词
     */
    extractTopics(content) {
        const topics = new Set();
        // 常见主题词匹配
        const topicMap = {
            food: ['奶茶', '咖啡', '饮品', '点餐', '饭', '吃', '外卖'],
            activity: ['聚餐', '聚会', '游戏', '活动', '开会', '团建'],
            time: [
                '周一',
                '周二',
                '周三',
                '周四',
                '周五',
                '周六',
                '周日',
                '晚上',
                '早上',
                '中午',
                '下午',
            ],
            task: ['任务', '工作', '项目', '负责', '完成', '截止'],
        };
        for (const keywords of Object.values(topicMap)) {
            for (const kw of keywords) {
                if (content.includes(kw)) {
                    topics.add(kw);
                }
            }
        }
        return Array.from(topics);
    }
    /**
     * 数据库行转Fact
     */
    rowToFact(row) {
        return {
            recordId: row.recordId,
            ownership: {
                appId: row.appId,
                groupOpenId: row.groupOpenId,
                memberId: row.memberId,
            },
            category: row.category,
            type: row.type,
            status: row.status,
            fact: row.fact,
            detail: row.detail,
            topics: JSON.parse(row.topics || '[]'),
            happenedAt: row.happenedAt,
            validFrom: row.validFrom,
            validUntil: row.validUntil,
            source: {
                messageId: row.sourceMessageId,
                channelId: row.sourceChannelId,
                senderId: row.sourceSenderId,
                timestamp: row.sourceTimestamp,
                quoteId: row.sourceQuoteId,
            },
            confidence: row.confidence,
            authority: row.authority,
            authorityNickname: row.authorityNickname,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            deletedAt: row.deletedAt,
        };
    }
    /**
     * 获取统计信息
     */
    getStats() {
        return {
            validatorVersion: '1.0',
        };
    }
}
//# sourceMappingURL=validator.js.map