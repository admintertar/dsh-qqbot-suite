/**
 * L1 事实提取 - 规则快速筛
 * 检测常见模式：@提及、时间表达、承诺、规则、删除请求等
 */
import { calculateConfidence } from '../utils';
export class FactExtractor {
    logger;
    patterns = {
        mention: /@(\S+)/g, // @提及
        time: /((这)?周[一-日]|今天|明天|下周|下月|下午|早上|晚上|\d{1,2}[日号])/,
        promise: /(我|咱们|大家).{0,10}(负责|订|订好|安排|准备|处理).{0,10}(吧|啦|了|啦|呀)/,
        rule: /(每|每次|每周|每天|定期|规定|规则|约定).{0,10}(早上|下午|晚上|周[一-日]|号)\d{0,2}(点|:)/,
        confirm: /(同意|确认|就这样|就这么|决定了|定了|就这么办|可以).{0,5}(吧|啦|了|啦)/,
        forget: /(忘掉|删掉|别记得|清除|不用记|忘记)\s*(?:我的)?\s*(昵称|画像|信息|记录|喜好|偏好|那个(活动|事件|事情|决定|规则))/,
        selfDesc: /(我|咱|俺).{0,3}(平时|通常|一般|喜欢|习惯|都是).{0,5}([一-龥]+)/,
    };
    constructor(logger) {
        this.logger = logger;
    }
    /**
     * 从消息批次提取候选事实
     */
    extractFacts(batch) {
        const candidates = [];
        for (const msg of batch) {
            // 1. 检测关键特征
            const features = this.detectFeatures(msg);
            // 2. 生成候选事实（只有特征明显的才提取）
            if (features.hasMention ||
                features.hasTime ||
                features.hasPromise ||
                features.hasRule) {
                const facts = this.generateCandidates(msg, features);
                candidates.push(...facts);
            }
            // 3. 检测删除请求
            if (features.hasForget) {
                const forgetCategory = this.inferForgetCategory(msg.content);
                candidates.push({
                    type: 'forget_request',
                    category: forgetCategory,
                    messageId: msg.messageId,
                    content: msg.content,
                    source: msg.source,
                    extractedMentions: features.forgetTargets,
                    confidence: 0.9, // 删除请求很确定
                });
            }
            // 4. 检测自述
            if (features.hasSelfDescription) {
                candidates.push({
                    type: 'self_description',
                    category: 'member_profile',
                    messageId: msg.messageId,
                    content: msg.content,
                    source: msg.source,
                    confidence: 0.95, // 自述最可信
                });
            }
        }
        this.logger?.info(`[extractor] Extracted ${candidates.length} candidates from ${batch.length} messages`);
        return candidates;
    }
    /**
     * 检测消息特征
     */
    detectFeatures(msg) {
        const content = msg.content;
        return {
            hasMention: msg.mentions.length > 0 || /@/.test(content),
            hasTime: this.patterns.time.test(content),
            hasPromise: this.patterns.promise.test(content),
            hasRule: this.patterns.rule.test(content),
            hasConfirm: this.patterns.confirm.test(content),
            hasForget: this.patterns.forget.test(content),
            hasSelfDescription: this.patterns.selfDesc.test(content),
            forgetTargets: this.extractForgetTargets(content),
        };
    }
    /**
     * 生成候选事实
     */
    generateCandidates(msg, features) {
        const facts = [];
        // 场景A：承诺（@成员 + 动词"负责|订|安排"）
        if ((features.hasMention || features.hasPromise) && features.hasPromise) {
            facts.push({
                type: 'promise',
                category: 'promise',
                content: msg.content,
                messageId: msg.messageId,
                source: msg.source,
                extractedMentions: msg.mentions,
                confidence: calculateConfidence({
                    hasDirectMention: features.hasMention,
                    hasConfirmation: features.hasConfirm,
                }),
            });
        }
        // 场景B：规则（"每周X点" / "每次"）
        if (features.hasRule) {
            facts.push({
                type: 'rule',
                category: 'group_rule',
                content: msg.content,
                messageId: msg.messageId,
                source: msg.source,
                confidence: 0.6, // 规则提取的可信度相对较低，需要确认
            });
        }
        // 场景C：确认（@提及 + 确认词）
        if (features.hasMention && features.hasConfirm) {
            facts.push({
                type: 'confirmed_decision',
                category: 'decision',
                content: msg.content,
                messageId: msg.messageId,
                source: msg.source,
                extractedMentions: msg.mentions,
                confidence: 0.8,
            });
        }
        return facts;
    }
    /**
     * 推断删除请求的目标分类
     */
    inferForgetCategory(content) {
        // 检查是否包含特定的分类关键词
        if (/(那个)?活动|(那个)?事件|(那个)?事情|(那个)?决定/.test(content)) {
            return 'event';
        }
        if (/(那个)?规则|(那个)?约定|群里的/.test(content)) {
            return 'group_rule';
        }
        if (/(那个)?承诺|(那个)?任务|负责/.test(content)) {
            return 'promise';
        }
        // 默认为成员画像（最常见的情况：删除昵称、喜好、偏好等）
        return 'member_profile';
    }
    /**
     * 提取遗忘请求的目标
     */
    extractForgetTargets(content) {
        const match = content.match(this.patterns.forget);
        if (!match)
            return [];
        // 获取具体的目标：昵称、画像、信息等
        const target = match[1] || match[2];
        return target ? [target] : [];
    }
    /**
     * 获取统计信息
     */
    getStats() {
        return {
            patternsCount: Object.keys(this.patterns).length,
        };
    }
}
//# sourceMappingURL=extractor.js.map