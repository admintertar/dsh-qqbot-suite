/**
 * 事实验证和去重
 * - 基础验证（内容长度、置信度）
 * - 敏感内容检测
 * - 遗忘标记检查
 * - 相似度去重
 */
import { factKey, generateUuid, containsSensitiveContent } from "../utils.js";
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
    validateAndDeduplicate(candidates, appId, groupOpenId) {
        const validated = [];
        for (const candidate of candidates) {
            // 1. 基础验证
            if (!this.validateBasic(candidate)) {
                this.logger?.debug(`[validator] Failed basic validation: ${candidate.messageId}`);
                continue;
            }
            if (candidate.type === 'forget_request')
                continue;
            const fact = this.candidateToFact(candidate, appId, groupOpenId);
            const category = fact.category;
            const source = candidate.source.messageId;
            const forgotten = this.db.prepare('SELECT 1 FROM forgotten_items WHERE appId=? AND groupOpenId=? AND sourceMessageId=? AND itemKey=?')
                .get(appId, groupOpenId, source, factKey(category, candidate.content));
            const duplicate = this.db.prepare('SELECT 1 FROM facts WHERE appId=? AND groupOpenId=? AND sourceMessageId=? AND category=? AND COALESCE(detail,fact)=?')
                .get(appId, groupOpenId, source, category, candidate.content);
            if (!forgotten && !duplicate && !validated.some(f => f.source.messageId === source && f.category === category && (f.detail || f.fact) === candidate.content))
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
        // 分离 fact 和 detail
        const episodic = ['event', 'promise', 'decision', 'result'].includes(candidate.category ?? '');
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
            type: episodic ? 'episodic' : 'semantic',
            happenedAt: episodic ? candidate.source.timestamp : undefined,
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
     * 获取统计信息
     */
    getStats() {
        return {
            validatorVersion: '1.0',
        };
    }
}
//# sourceMappingURL=validator.js.map