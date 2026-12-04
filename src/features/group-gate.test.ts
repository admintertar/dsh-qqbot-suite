import { afterEach, describe, expect, it, vi } from 'vitest';
import { mentionGate, QQBot, runMiddlewareChain, type MiddlewareContext, type QQBotInboundMessage } from '@tencent-connect/qqbot-nodejs';
import { ConfigSchema } from '../config.ts';
import { groupGate } from './group-gate.ts';
import type { Logger } from '../types.ts';

const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function fixture(overrides: Record<string, unknown> = {}) {
  const config = ConfigSchema({
    appId: 'bot-app', appSecret: 'fixture',
    requireMention: false,
    gate: { debounceMs: 5000, chance: 1, ...(overrides as Record<string, never>) },
  });
  const bot = new QQBot({ appId: config.appId, appSecret: config.appSecret, logger });
  const sendText = vi.spyOn(bot, 'sendText').mockResolvedValue({ id: 'reply', timestamp: '' });
  const gate = groupGate(config.gate, logger);
  const handled: MiddlewareContext[] = [];

  function context(options: {
    content: string;
    senderId?: string;
    messageId?: string;
    attachments?: QQBotInboundMessage['attachments'];
    mentioned?: boolean;
  }): MiddlewareContext {
    const message: QQBotInboundMessage = {
      kind: 'group',
      senderId: options.senderId ?? 'member',
      content: options.content,
      messageId: options.messageId ?? crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      rawEventType: options.mentioned ? 'GROUP_AT_MESSAGE_CREATE' : 'GROUP_MESSAGE_CREATE',
      groupOpenid: 'group-openid',
      attachments: options.attachments,
      replyTarget: { scope: 'group', targetId: 'group-openid' },
      raw: { id: 'raw-id', content: options.content, timestamp: new Date().toISOString(), author: { member_openid: 'member' }, group_openid: 'group-openid' },
    };
    let stopped = false;
    const controller = new AbortController();
    return {
      bot,
      message,
      replyTarget: message.replyTarget,
      state: {},
      log: logger,
      receivedAt: Date.now(),
      signal: controller.signal,
      stop() { stopped = true; },
      get stopped() { return stopped; },
      get stopReason() { return undefined; },
      abort() { controller.abort(); this.stop(); },
      get aborted() { return controller.signal.aborted; },
    };
  }

  async function receive(ctx: MiddlewareContext): Promise<void> {
    const mentionAndBacklog = async (context: MiddlewareContext, next: () => Promise<void>) => {
      await mentionGate({ requireMentionInGroup: config.requireMention, passthrough: true })(context, async () => {
        gate.captureUnmentioned(context);
        await next();
      });
    };
    await runMiddlewareChain([mentionAndBacklog, gate.approval, gate.chatter, async (_ctx, next) => {
      handled.push(ctx);
      await next();
    }], ctx);
  }

  return { config, gate, sendText, handled, context, receive };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('group message gate', () => {
  it('drops invalid group chatter before it reaches the bot handler', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const ctx = f.context({ content: '嗯' });
    await f.receive(ctx);
    await vi.advanceTimersByTimeAsync(5100);
    expect(f.handled).toHaveLength(0);
    f.gate.dispose();
  });

  it('debounces valid chatter and forwards a single merged message', async () => {
    vi.useFakeTimers();
    const f = fixture({ invalid: { enabled: false } });
    const first = f.context({ content: '第一条消息', messageId: 'one' });
    const second = f.context({ content: '第二条消息', messageId: 'two' });
    const firstRun = f.receive(first);
    const secondRun = f.receive(second);
    await vi.advanceTimersByTimeAsync(5100);
    await Promise.all([firstRun, secondRun]);
    expect(f.handled).toEqual([second]);
    expect(second.state.gateHistory).toEqual([expect.objectContaining({ content: '第一条消息', messageId: 'one' })]);
    expect(second.message.content).toBe('第二条消息');
    f.gate.dispose();
  });

  it('holds attachments until a configured administrator approves them', async () => {
    vi.useFakeTimers();
    const f = fixture({
      files: { adminOpenids: ['admin'], approvalTtlMs: 1000, noticeCooldownMs: 1000 },
    });
    const incoming = f.context({ content: '请看看', attachments: [{ content_type: 'image/png', url: 'https://example.com/a.png', filename: 'a.png' }] });
    const pending = f.receive(incoming);
    expect(f.handled).toHaveLength(0);
    expect(f.sendText).toHaveBeenCalledOnce();

    await f.receive(f.context({ content: '同意', senderId: 'admin' }));
    await pending;
    expect(f.handled).toEqual([incoming]);
    expect(f.sendText).toHaveBeenCalledOnce();
    f.gate.dispose();
  });

  it('keeps attachment approvals active when group rate control is disabled', async () => {
    vi.useFakeTimers();
    const f = fixture({ enabled: false, files: { adminOpenids: ['admin'], approvalTtlMs: 1000, noticeCooldownMs: 1000 } });
    const incoming = f.context({ content: '请看看', attachments: [{ content_type: 'image/png', url: 'https://example.com/a.png', filename: 'a.png' }] });
    const pending = f.receive(incoming);

    expect(f.handled).toHaveLength(0);
    await f.receive(f.context({ content: '同意', senderId: 'admin' }));
    await pending;

    expect(f.handled).toEqual([incoming]);
    f.gate.dispose();
  });

  it('buffers regular group chat while rate control is disabled and includes it on the next mention', async () => {
    vi.useFakeTimers();
    const f = fixture({ enabled: false });
    f.config.requireMention = true;
    const unmentioned = f.context({ content: '闲聊内容', messageId: 'unmentioned' });
    const mentioned = f.context({ content: '<@!bot-app> 继续', mentioned: true });

    await f.receive(unmentioned);
    await f.receive(mentioned);

    expect(f.handled).toEqual([mentioned]);
    expect(mentioned.state.gateHistory).toEqual([expect.objectContaining({ content: '闲聊内容', messageId: 'unmentioned' })]);
    f.gate.dispose();
  });

  it('allows the configured mention flow to bypass the ordinary reply probability', async () => {
    const f = fixture({ chance: 0 });
    f.config.requireMention = true;
    const ctx = f.context({ content: '<@!bot-app> 回答我', mentioned: true });
    await f.receive(ctx);
    expect(f.handled).toEqual([ctx]);
    f.gate.dispose();
  });
});
