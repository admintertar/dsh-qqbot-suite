import type { MiddlewareContext } from '@tencent-connect/qqbot-nodejs';
import type { ChatScope, Logger } from '../types.ts';
import type { DshAgent } from './types.ts';

export type SessionNameSource = () => Promise<string>;

function cleanName(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 120) : '';
}

function profileName(value: unknown, group: boolean): string {
  if (typeof value !== 'object' || !value) return '';
  const info = value as Record<string, unknown>;
  return group ? cleanName(info.group_name) : cleanName(info.nickname) || cleanName(info.username);
}

/** Only resolve QQ profile information when opening a session that needs a title. */
export function qqSessionName(ctx: MiddlewareContext, scope: ChatScope, peer: string): SessionNameSource {
  return async () => {
    const group = scope === 'group';
    const raw = ctx.message.raw as { group_name?: unknown; author?: { nickname?: unknown; username?: unknown } } | undefined;
    const fromMessage = group ? cleanName(raw?.group_name)
      : cleanName(ctx.message.senderName) || cleanName(raw?.author?.nickname) || cleanName(raw?.author?.username);
    if (fromMessage && fromMessage !== peer) return fromMessage;
    const fallback = `${group ? 'QQ 群' : 'QQ 用户'} ${peer}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const path = `/v2/${group ? 'groups' : 'users'}/${encodeURIComponent(peer)}/info`;
      const info = await Promise.race([
        ctx.bot.api.get<Record<string, unknown>>(path),
        new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1500); }),
      ]);
      const data = info?.data as Record<string, unknown> | undefined;
      const key = group ? 'group_info' : 'user_info';
      return profileName(info, group) || profileName(data, group) || profileName(info?.[key] ?? data?.[key], group) || fallback;
    } catch { return fallback; } finally { clearTimeout(timer); }
  };
}

export async function setQQSessionTitle(agent: DshAgent, source: SessionNameSource, logger: Logger): Promise<void> {
  try {
    const service = agent.ctx.get?.('sessionTitle') as { get(session: unknown): unknown; rename(session: unknown, title: string): unknown } | undefined;
    if (!service?.rename || !service.get || service.get(agent.session)) return;
    const name = await source();
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    const title = `${name}-${date}`;
    if (!service.get(agent.session)) await service.rename(agent.session, title);
  } catch (err) { logger.debug(`QQ 会话命名失败：${String(err)}`); }
}
