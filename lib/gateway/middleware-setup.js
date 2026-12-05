import { errorHandler, messageFilter, accessPolicy, mentionGate, contentSanitizer, rateLimiter, slashCommand, typingIndicator, quoteRef, historyBuffer, envelopeFormatter, } from '@tencent-connect/qqbot-nodejs';
import { buildCommandList } from "../commands/index.js";
import { attachmentProcessor } from "../middleware/attachment.js";
import { questionAnswer } from "../middleware/question-answer.js";
import { createMessageHandlingMiddleware } from "../middleware/message-handling.js";
import { getHistoryStore, historyGroupKey } from "../features/history-store.js";
import { messageSenderName } from "../shared/message-sender-name.js";
import { groupGate, matchesExtraBotId } from "../features/group-gate.js";
import { GroupMemory } from "../features/group-memory/runtime.js";
import { PLUGIN_HOME } from "../shared/dirs.js";
import { isSyntheticGroupIngressActive } from "../session/synthetic-test.js";
export function setupMiddlewares(bot, config, manager, logger, memoryDependencies) {
    bot.use((ctx, next) => {
        const message = ctx.message;
        if (message.kind === 'group'
            && message.groupOpenid
            && isSyntheticGroupIngressActive(message.groupOpenid)
            && !message.messageId.startsWith('qqsuite-test-')) {
            logger.warn(`[group-memory-test] blocked real QQ ingress during synthetic run group=${message.groupOpenid}`);
            ctx.stop('synthetic-test-group-isolation');
            return;
        }
        return next();
    });
    // 1. 错误兜底（最外层洋葱皮）
    bot.use(errorHandler());
    // 2. 消息过滤：bot 回声 + 消息去重
    bot.use(messageFilter({ skipSelfEcho: false }));
    const mentionOptions = {
        requireMentionInGroup: config.requireMention,
        isImplicitMention: (ctx) => matchesExtraBotId(ctx, config.gate.botIds),
    };
    const mention = mentionGate(mentionOptions);
    const limit = rateLimiter();
    const gate = groupGate(config.gate, logger);
    // 有效网页邀请是加白入口，必须先于访问控制；普通消息仍走下方策略。
    bot.use(async (ctx, next) => {
        const service = manager.accountAccess;
        const content = ctx.message.content
            .replaceAll(`<@!${config.appId}>`, '').replaceAll(`<@${config.appId}>`, '').trim();
        if (!service || !content || content.length > 32 || !service.isActivePairCode(content)) {
            await next();
            return;
        }
        await mention(ctx, async () => limit(ctx, async () => {
            try {
                const result = service.beginClaimFromMessage(ctx.replyTarget.scope, ctx.replyTarget.targetId, content, ctx.message.senderId, messageSenderName(ctx.message));
                await ctx.bot.sendText(ctx.replyTarget, result.message);
            }
            catch (err) {
                logger.error(`im-qqbot: 认领处理失败: ${err instanceof Error ? err.message : String(err)}`);
                try {
                    await ctx.bot.sendText(ctx.replyTarget, '⚠️ 认领处理失败，请稍后重试。');
                }
                catch { /* reply best-effort */ }
            }
            ctx.stop('claim-result');
        }));
    });
    // 3. 访问控制（空名单 = 拒绝所有人，fail-closed）
    const mentionWithBacklog = async (ctx, next) => {
        await mentionGate({ ...mentionOptions, passthrough: true })(ctx, async () => {
            gate.captureUnmentioned(ctx);
            await next();
        });
    };
    const admit = (ctx, next) => {
        const access = manager.accountAccess?.currentAccess() ?? config.access;
        return accessPolicy({
            c2c: { mode: access.c2cMode, allow: access.c2cAllow },
            group: { mode: access.groupMode, allow: access.groupAllow },
            onBlock: (_ctx, reason) => { if (config.debug)
                logger.debug('Access blocked: ' + reason); },
        })(ctx, next);
    };
    bot.use(admit);
    let memory;
    if (config.groupMemory?.enabled === true) {
        try {
            memory = new GroupMemory(config, logger, PLUGIN_HOME, memoryDependencies);
        }
        catch (error) {
            logger.error(`[group-memory] initialization failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    else
        logger.info('[group-memory] disabled by configuration');
    bot.use(mentionWithBacklog);
    bot.use(gate.approval);
    // An administrator can approve a message after this group's access has changed.
    bot.use((ctx, next) => ctx.state.attachmentApproved ? admit(ctx, next) : next());
    if (memory)
        bot.use(async (ctx, next) => {
            try {
                await memory.observe(ctx);
            }
            catch (error) {
                logger.warn(`[group-memory] observe failed: ${error instanceof Error ? error.message : String(error)}`);
            }
            await next();
        });
    // 4. 群历史缓冲 — 放在门控之前，确保所有消息（含未 @bot）都计入上下文
    //    store 走共享单例（getHistoryStore），groupKey 带 appId 前缀，供回复后清空
    bot.use(historyBuffer({
        limit: config.historyLimit,
        store: getHistoryStore(),
        recordOnSkip: true,
        groupKey: (ctx) => {
            const gid = ctx.message.groupOpenid;
            if (ctx.message.kind !== 'group' || !gid || config.historyLimit <= 0)
                return undefined;
            if (!config.requireMention)
                return undefined;
            return historyGroupKey(config.appId, gid);
        },
    }));
    bot.use(async (ctx, next) => {
        if (ctx.state.mention?.shouldAnswer === false)
            return ctx.stop('mention-gate:no_mention');
        await next();
    });
    // 6. 内容清洗（去 @marker、表情标签、多余空白）
    bot.use(contentSanitizer({
        parseFaceTags: true,
    }));
    // 7. 三层限流（sender / group / global）
    bot.use(limit);
    // 8. 斜杠命令（在 concurrencyGuard 之前，命令匹配后不排队直接响应）
    const slash = slashCommand({
        // 关闭 autoHelp：help 命令由 qqbot 注册为 /bot-help，
        // 避免 SDK 再自动注册一个无前缀的 /help 造成重复
        autoHelp: false,
        commands: buildCommandList({ manager, config, logger }),
    });
    bot.use(slash.middleware);
    bot.use(async (ctx, next) => {
        if (ctx.message.content.trim().startsWith('/')) {
            const service = manager.accountAccess;
            const error = service ? service.commandAccessError(ctx.message.senderId) : '斜杠命令服务尚未就绪。';
            await ctx.bot.sendText(ctx.replyTarget, error ?? '未知命令，请发送 /bot-help 查看可用命令。');
            ctx.stop(error ? 'slash-command-access-denied' : 'unknown-command');
            return;
        }
        await next();
    });
    // 8.5. 待答问题截获（在 concurrencyGuard 之前，答案消息不排队直接作答）
    bot.use(questionAnswer(manager));
    bot.use(gate.chatter);
    bot.use((ctx, next) => ctx.state.gateHistory ? admit(ctx, next) : next());
    // 9. 消息处理方式：排队（同 peer 串行 + 忙时缓冲合并）／插话（不串行直通）
    //    斜杠命令与待答问题在上方，不受影响。插话模式不挂守卫，消息直接抵达
    //    handleInbound 后由 agent.steer() 补充到当前任务。
    const handling = createMessageHandlingMiddleware(config);
    if (handling)
        bot.use(handling);
    // 10. C2C 输入状态指示
    bot.use(typingIndicator());
    // 11. 引用消息解析（记录 + 解析被引用原文）
    bot.use(quoteRef({
        maxSize: 500,
        preferMsgElements: true,
    }));
    // 11.5. 附件下载（file 附件下载到本地，供 @提及 / 工具访问）
    bot.use(attachmentProcessor(config, logger));
    // 12. 上下文组装（将 history + quote + sender 组成 envelope）
    bot.use(envelopeFormatter({
        historyLimit: config.historyLimit,
        includeQuote: true,
        includeSender: true,
    }));
    if (memory)
        bot.use(async (ctx, next) => {
            try {
                await memory.prepareReply(ctx);
            }
            catch (error) {
                logger.warn(`[group-memory] recall failed: ${error instanceof Error ? error.message : String(error)}`);
            }
            await next();
        });
    return Object.assign(() => { gate.dispose(); memory?.close(); }, {
        flushMemory: () => memory?.flush() ?? Promise.resolve(),
    });
}
//# sourceMappingURL=middleware-setup.js.map