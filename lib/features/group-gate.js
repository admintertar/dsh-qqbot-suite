const filler = /^[嗯哦啊哈嘿额呃好行对是这那吧呢呀嘛噢喔哎诶欸哪咯呗]+$/u;
function invalid(text, rules) {
    if (!rules.enabled)
        return false;
    const clean = text.replace(/<faceType=[^>]*>|<@!?[^>]*>|[\s\u200b-\u200f\u2060\ufeff]/gu, '');
    const chars = [...clean];
    return !clean || chars.length < rules.minLength
        || (rules.dropPureRepeat && chars.length > 1 && chars.every(c => c === chars[0]))
        || (rules.dropPurePunctuation && /^[\p{P}\p{S}]+$/u.test(clean))
        || (rules.dropFiller && filler.test(clean.replace(/[\p{P}\p{S}]/gu, '')));
}
export function matchesExtraBotId(ctx, ids) {
    const msg = ctx.message;
    return ids.some(id => id && (msg.content.includes(`<@${id}>`) || msg.content.includes(`<@!${id}>`)
        || msg.mentions?.some(m => [m.id, m.member_openid, m.user_openid].includes(id))));
}
function keepRecent(items, limit) {
    return limit > 0 ? items.slice(-limit) : [];
}
export function groupGate(config, logger) {
    const attachments = new Map();
    const batches = new Map();
    const backlog = new Map();
    const quotas = new Map();
    const lastNotice = new Map();
    let disposed = false;
    function addBacklog(key, entries) {
        if (config.backlogMax > 0)
            backlog.set(key, keepRecent([...(backlog.get(key) ?? []), ...entries], config.backlogMax));
    }
    function takeQuota(key) {
        const now = Date.now();
        const hour = Math.floor(now / 3_600_000);
        const day = new Date(now).toDateString();
        const previous = quotas.get(key);
        const hourly = previous?.hour === hour ? previous.hourly : 0;
        const daily = previous?.day === day ? previous.daily : 0;
        if ((previous && now - previous.last < config.minIntervalMs)
            || (config.maxPerHour > 0 && hourly >= config.maxPerHour)
            || (config.maxPerDay > 0 && daily >= config.maxPerDay))
            return false;
        quotas.set(key, { last: now, hour, day, hourly: hourly + 1, daily: daily + 1 });
        return true;
    }
    function notify(ctx, text) {
        void ctx.bot.sendText(ctx.replyTarget, text).catch(() => logger.warn('qqbot-suite: 附件审批提醒发送失败'));
    }
    function captureUnmentioned(ctx, skipCurrent = false) {
        if (disposed || config.enabled || ctx.message.kind !== 'group' || !ctx.message.groupOpenid)
            return;
        if (ctx.state.mention?.shouldAnswer !== false || config.backlogMax <= 0)
            return;
        addBacklog(ctx.message.groupOpenid, [{
                senderName: ctx.message.senderName,
                senderId: ctx.message.senderId,
                content: ctx.message.content,
                messageId: ctx.message.messageId,
                timestamp: ctx.receivedAt,
            }]);
        if (skipCurrent)
            ctx.stop('gate-disabled-backlog');
    }
    // Runs before history, quote resolution and all downloads. An admin can approve with or without @.
    const approval = async (ctx, next) => {
        const msg = ctx.message;
        if (disposed)
            return ctx.stop('gate-disposed');
        if (msg.kind !== 'group' || !msg.groupOpenid)
            return next();
        const key = msg.groupOpenid;
        const files = config.files;
        const admin = files.adminOpenids.includes(msg.senderId);
        const hasMedia = () => !!(msg.attachments?.length || msg.msgElements?.some(e => e.attachments?.length));
        const pending = attachments.get(key);
        if (pending && admin && !hasMedia()) {
            const text = msg.content.replace(/<@!?[^>]+>/g, '').trim();
            const reject = ['不同意', '拒绝'].includes(text);
            if (reject || files.approvalKeywords.some(k => k.trim() && k.trim() === text)) {
                attachments.delete(key);
                clearTimeout(pending.timer);
                pending.settle(!reject);
                return ctx.stop('attachment-decision');
            }
        }
        if (!hasMedia())
            return next();
        if (config.skipMergedAttachments && ((msg.raw && 'ark' in msg.raw && msg.raw.ark) || /合并转发|合并消息|\[合并\]|转发消息/.test(msg.content))) {
            msg.attachments = [];
            msg.msgElements = msg.msgElements?.map(element => ({ ...element, attachments: [] }));
            return next();
        }
        if (!files.requireAdminApproval || admin) {
            if (ctx.state.mention && !ctx.state.mention.shouldAnswer) {
                ctx.state.mention = { ...ctx.state.mention, shouldAnswer: true, reason: 'passthrough' };
            }
            return next();
        }
        // An unaddressed attachment is ignored in mention-only mode, including its caption.
        if (ctx.state.mention?.shouldAnswer === false)
            return ctx.stop('mention-gate:no_mention');
        const approved = new Promise(settle => {
            if (pending) {
                clearTimeout(pending.timer);
                pending.settle(false);
            }
            const timer = setTimeout(() => { attachments.delete(key); settle(false); }, files.approvalTtlMs);
            timer.unref();
            attachments.set(key, { timer, settle });
        });
        const last = lastNotice.get(key);
        if (last === undefined || Date.now() - last >= files.noticeCooldownMs) {
            lastNotice.set(key, Date.now());
            const keyword = files.approvalKeywords.find(k => k.trim());
            notify(ctx, files.adminOpenids.length && keyword
                ? `收到附件。管理员可在本群回复「${keyword}」读取最近一条附件，或回复「拒绝」。`
                : '群附件审批已开启，请先在「群聊」设置管理员 OpenID 和审批关键词。');
        }
        if (!await approved || disposed)
            return ctx.stop('attachment-not-approved');
        ctx.state.attachmentApproved = true;
        if (ctx.state.mention && !ctx.state.mention.shouldAnswer) {
            ctx.state.mention = { ...ctx.state.mention, shouldAnswer: true, reason: 'passthrough' };
        }
        return next();
    };
    const chatter = async (ctx, next) => {
        const msg = ctx.message;
        if (disposed)
            return ctx.stop('gate-disposed');
        if (msg.kind !== 'group' || !msg.groupOpenid)
            return next();
        if (!config.enabled) {
            const key = msg.groupOpenid;
            const pending = batches.get(key);
            if (pending) {
                clearTimeout(pending.timer);
                batches.delete(key);
                pending.settle(false);
                addBacklog(key, [...pending.preceding, pending.current]);
            }
            const history = keepRecent(backlog.get(key) ?? [], config.backlogMax);
            backlog.delete(key);
            if (history.length > 0)
                ctx.state.gateHistory = history;
            return next();
        }
        const key = msg.groupOpenid;
        const previous = batches.get(key);
        const direct = ctx.state.mention?.wasMentioned || ctx.state.mention?.implicit
            || msg.attachments?.length || msg.refMsgIdx;
        if (direct) {
            const earlier = backlog.get(key) ?? [];
            if (previous) {
                clearTimeout(previous.timer);
                batches.delete(key);
                previous.settle(false);
                earlier.push(...previous.preceding, previous.current);
            }
            backlog.delete(key);
            if (earlier.length)
                ctx.state.gateHistory = earlier;
            return next();
        }
        const current = { senderName: msg.senderName, senderId: msg.senderId, content: msg.content, messageId: msg.messageId, timestamp: ctx.receivedAt };
        if (invalid(msg.content, config.invalid)) {
            if (config.backlogInvalid)
                addBacklog(key, [current]);
            return ctx.stop('gate-invalid');
        }
        const preceding = config.backlogMax > 0 && previous
            ? keepRecent([...previous.preceding, previous.current], config.backlogMax)
            : [];
        if (previous) {
            clearTimeout(previous.timer);
            previous.settle(false);
        }
        const admit = await new Promise(settle => {
            const timer = setTimeout(() => {
                batches.delete(key);
                if (Math.random() >= config.chance || !takeQuota(key)) {
                    addBacklog(key, [...preceding, current]);
                    settle(false);
                    return;
                }
                ctx.state.gateHistory = [...(backlog.get(key) ?? []), ...preceding];
                backlog.delete(key);
                settle(true);
            }, config.debounceMs);
            timer.unref();
            batches.set(key, { timer, settle, preceding, current });
        });
        if (!admit || disposed)
            return ctx.stop('gate-deferred');
        return next();
    };
    return { approval, chatter, captureUnmentioned(ctx) {
            captureUnmentioned(ctx, !config.enabled && ctx.state.mention?.shouldAnswer === false);
        }, dispose() {
            disposed = true;
            for (const waiter of [...attachments.values(), ...batches.values()]) {
                clearTimeout(waiter.timer);
                waiter.settle(false);
            }
            attachments.clear();
            batches.clear();
            backlog.clear();
            quotas.clear();
            lastNotice.clear();
        } };
}
//# sourceMappingURL=group-gate.js.map