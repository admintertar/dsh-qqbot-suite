import { containsSensitiveContent } from "../utils.js";
export const nicknameStatement = /^(?:我叫|以后叫我|叫我|我的昵称是)/;
const forget = /^(?:请)?(?:忘掉|删掉|清除|忘记)我的(昵称|画像|信息|记录|喜好|偏好)(?:吧)?[。！!]?$/;
export function forgetTarget(text) { return forget.exec(text.trim())?.[1]; }
export class FactExtractor {
    extractFacts(batch) {
        const facts = [];
        for (const msg of batch) {
            if (containsSensitiveContent(msg.content))
                continue;
            const append = (content, type, category, confidence) => {
                facts.push({ content, type, category, confidence, messageId: msg.messageId, source: msg.source });
            };
            const target = forgetTarget(msg.content);
            if (target) {
                append(msg.content, 'forget_request', 'member_profile', 0.9);
                continue;
            }
            const parts = msg.content.split(/[，,。；;\n]/);
            for (const [index, part] of parts.entries()) {
                const text = part.trim();
                if (!text || /[？?]|(?:吗|么|呢)$|几点|何时|什么时候|哪里|哪儿|什么地方|谁(?:来|负责|订)|是否/.test(text))
                    continue;
                if (nicknameStatement.test(text) || /^(?:我|俺)(?:平时|通常|一般|喜欢|习惯)/.test(text)) {
                    append(text, 'self_description', 'member_profile', 0.95);
                }
                else if (/^(?:每周|每天|每次|定期)/.test(text)) {
                    append(text, 'rule', 'group_rule', 0.6);
                }
                else if (/^我(?:来|会|负责|已经).*(?:订|负责|安排|报名|准备)|^我负责/.test(text)) {
                    append(text, 'promise', 'promise', 0.8);
                }
                else if (/^(?:这周|本周|今天|明天|周[一二三四五六日天]).*(?:改|搬|聚餐|点奶茶|集合)/.test(text)) {
                    const location = parts[index + 1]?.trim();
                    const content = location && /^(?:地点(?:在|是|定在)|地址(?:在|是))[^？?]+$/.test(location)
                        ? `${text}，${location}` : text;
                    append(content, 'event', 'event', 0.7);
                }
            }
        }
        return facts;
    }
}
//# sourceMappingURL=extractor.js.map