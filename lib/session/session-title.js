function cleanName(value) {
    return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 120) : '';
}
function profileName(value, group) {
    if (typeof value !== 'object' || !value)
        return '';
    const info = value;
    return group ? cleanName(info.group_name) : cleanName(info.nickname) || cleanName(info.username);
}
/** Only resolve QQ profile information when opening a session that needs a title. */
export function qqSessionName(ctx, scope, peer) {
    return async () => {
        const group = scope === 'group';
        const raw = ctx.message.raw;
        const fromMessage = group ? cleanName(raw?.group_name)
            : cleanName(ctx.message.senderName) || cleanName(raw?.author?.nickname) || cleanName(raw?.author?.username);
        if (fromMessage && fromMessage !== peer)
            return fromMessage;
        const fallback = `${group ? 'QQ 群' : 'QQ 用户'} ${peer}`;
        let timer;
        try {
            const path = `/v2/${group ? 'groups' : 'users'}/${encodeURIComponent(peer)}/info`;
            const info = await Promise.race([
                ctx.bot.api.get(path),
                new Promise(resolve => { timer = setTimeout(() => resolve(undefined), 1500); }),
            ]);
            const data = info?.data;
            const key = group ? 'group_info' : 'user_info';
            return profileName(info, group) || profileName(data, group) || profileName(info?.[key] ?? data?.[key], group) || fallback;
        }
        catch {
            return fallback;
        }
        finally {
            clearTimeout(timer);
        }
    };
}
export async function setQQSessionTitle(agent, source, logger) {
    try {
        const service = agent.ctx.get?.('sessionTitle');
        if (!service?.rename || !service.get || service.get(agent.session))
            return;
        const name = await source();
        const date = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date());
        const title = `${name}-${date}`;
        if (!service.get(agent.session))
            await service.rename(agent.session, title);
    }
    catch (err) {
        logger.debug(`QQ 会话命名失败：${String(err)}`);
    }
}
//# sourceMappingURL=session-title.js.map