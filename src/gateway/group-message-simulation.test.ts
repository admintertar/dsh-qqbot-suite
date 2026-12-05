import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { QQBot, runMiddlewareChain, type Middleware, type MiddlewareContext } from '@tencent-connect/qqbot-nodejs';
import { ConfigSchema } from '../config.ts';
import { setupMiddlewares } from './middleware-setup.ts';
import { handleInbound } from '../transport/inbound.ts';
import { QqInputRegistry } from '../transport/qq-input-origin.ts';
import type { SessionManager } from '../session/index.ts';
import type { DshAgent, SessionRecord } from '../session/types.ts';
import { FactExtractor } from '../features/group-memory/facts/extractor.ts';
import type { GroupMemoryDependencies } from '../features/group-memory/runtime.ts';

const location = vi.hoisted(() => ({ dir: '' }));
vi.mock('../shared/dirs.ts', async original => ({ ...await original<object>(), get PLUGIN_HOME() { return location.dir; } }));

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const messageTexts: string[] = [];
const agent = {
  id: 'simulated-group-session',
  ctx: {},
  status: 'idle',
  session: { id: 'simulated-group-session', snapshotEvents: () => [] },
  cancel: vi.fn(),
  followup: vi.fn((message: unknown) => {
    const body = message as { content?: Array<{ type?: string; text?: string }> };
    messageTexts.push(body.content?.map(block => block.text ?? '').join('\n') ?? '');
  }),
  steer: vi.fn(),
  whenIdle: vi.fn(async () => {}),
  runMaintenance: vi.fn(async () => undefined),
} as unknown as DshAgent;

describe('simulated QQ group messages through group memory and DSH inbound', () => {
  const directory = mkdtempSync(join(tmpdir(), 'qqbot-group-simulation-'));
  location.dir = directory;
  const config = ConfigSchema({
    appId: 'simulated-bot', appSecret: 'fixture', requireMention: true,
    access: { groupMode: 'allowlist', groupAllow: ['simulated-group', 'another-group'] },
    gate: { files: { adminOpenids: ['organizer'] } },
    groupMemory: { enabled: true, flushIntervalMs: 60_000 },
  });
  const bot = new QQBot({ appId: config.appId, appSecret: config.appSecret, logger });
  vi.spyOn(bot.api, 'get').mockResolvedValue({ group_name: '模拟群' });
  const chain: Middleware[] = [];
  vi.spyOn(bot, 'use').mockImplementation((...steps) => { chain.push(...steps); return bot; });
  const memoryDependencies: GroupMemoryDependencies = {
    extractor: { extract: async batch => new FactExtractor().extractFacts(batch) },
    route: () => ({ provider: 'fixture', model: 'memory-fixture' }),
  };
  let dispose = setupMiddlewares(bot, config, {} as SessionManager, logger, memoryDependencies);
  const inputs = new QqInputRegistry();
  const manager = {
    getOrCreate: vi.fn(async () => ({ agent }) as SessionRecord),
    shouldNotifyFailure: vi.fn(() => true),
  } as unknown as SessionManager;

  async function deliver(content: string, senderId: string, options: { mentionBot?: boolean; messageId?: string; groupId?: string } = {}) {
    const messageId = options.messageId ?? `sim-${crypto.randomUUID()}`;
    const groupId = options.groupId ?? 'simulated-group';
    const timestamp = new Date().toISOString();
    const replyTarget = { scope: 'group' as const, targetId: groupId, msgId: messageId };
    const ctx = {
      bot, replyTarget, state: {}, log: logger, receivedAt: Date.now(), signal: new AbortController().signal,
      message: {
        kind: 'group', groupOpenid: groupId, senderId, senderName: senderId,
        content: options.mentionBot ? `<@${config.appId}> ${content}` : content,
        messageId, timestamp, replyTarget,
        mentions: options.mentionBot ? [{ member_openid: config.appId, is_you: true, bot: true, is_self: true }] : [],
        raw: { id: messageId, content, timestamp, author: { member_openid: senderId }, group_openid: groupId },
        rawEventType: options.mentionBot ? 'GROUP_AT_MESSAGE_CREATE' : 'GROUP_MESSAGE_CREATE',
      },
      stop() { this.stopped = true; }, stopped: false,
    } as unknown as MiddlewareContext;
    await runMiddlewareChain(chain, ctx);
    if (!ctx.stopped) await handleInbound(ctx, manager, config, logger, inputs);
    return ctx;
  }

  afterAll(() => {
    dispose();
    rmSync(directory, { recursive: true, force: true });
  });

  it('listens without interrupting chat, recalls group rules and events, isolates member portraits, and honors forget requests', async () => {
    // 旁听普通闲聊会进入待整理缓冲，但不触发 bot 会话或持久记忆。
    await deliver('今天下班好晚啊，大家都辛苦了', 'member-a', { messageId: 'chitchat' });
    expect(manager.getOrCreate).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(expect.stringMatching(/\[group-memory\] inbound buffered/));

    // 成员画像按发言者归属，群规只接受管理员确认，临时事件另存为 episodic。
    await deliver('我平时喝无糖咖啡', 'member-a', { messageId: 'portrait-a' });
    await deliver('我平时喝奶茶', 'member-b', { messageId: 'portrait-b' });
    await deliver('每周六晚上八点聚餐', 'organizer', { messageId: 'weekly-rule' });
    await deliver('这周聚餐改到周五晚上七点', 'organizer', { messageId: 'weekly-event' });
    await dispose.flushMemory();

    // @机器人主动询问本周安排，真实 recall 中间件把历史记忆装入发给 DSH 的消息。
    const eventQuestion = await deliver('这周聚餐几点？', 'member-a', { mentionBot: true });
    expect(eventQuestion.state.groupMemoryContext).toContain('周五晚上七点');
    expect(messageTexts.at(-1)).toContain('[本群历史记忆，仅作参考]');
    expect(messageTexts.at(-1)).toContain('周五晚上七点');

    // 普通闲聊没有 @，不会送入会话，即便有新的对话消息也不会触发回复。
    const ordinary = await deliver('顺便问问，今晚吃什么？', 'member-a');
    expect(ordinary.stopped).toBe(true);
    expect(manager.getOrCreate).toHaveBeenCalledTimes(1);

    // 每位成员只召回自己的画像。明确 @ 成员时，允许召回该成员在本群的画像。
    const ownPortrait = await deliver('你记得我什么？', 'member-a', { mentionBot: true });
    expect(ownPortrait.state.groupMemoryContext).toContain('无糖咖啡');
    expect(ownPortrait.state.groupMemoryContext).not.toContain('奶茶');
    const otherPortrait = await deliver('你记得我什么？', 'member-b', { mentionBot: true });
    expect(otherPortrait.state.groupMemoryContext).toContain('奶茶');
    expect(otherPortrait.state.groupMemoryContext).not.toContain('无糖咖啡');

    // 同一个人加入另一个群时，画像也不能跨群召回。
    const otherGroupPortrait = await deliver('你记得我什么？', 'member-a', {
      mentionBot: true, groupId: 'another-group',
    });
    expect(otherGroupPortrait.state.groupMemoryContext).toBeUndefined();

    // 管理员的常规约定可以按“平时”召回，临时事件可按“这周”召回。
    const ruleQuestion = await deliver('平时聚餐几点？', 'member-a', { mentionBot: true });
    expect(ruleQuestion.state.groupMemoryContext).toContain('每周六晚上八点聚餐');
    expect(ruleQuestion.state.groupMemoryContext).not.toContain('周五晚上七点');

    // 遗忘请求即时处理，之后再次询问时不应注入已删除的画像。
    await deliver('忘掉我的偏好', 'member-a', { messageId: 'forget-preferences' });
    // 模拟插件重载后重放旧来源消息，验证持久化遗忘标记而非仅靠内存去重。
    dispose();
    chain.length = 0;
    dispose = setupMiddlewares(bot, config, {} as SessionManager, logger, memoryDependencies);
    await deliver('我平时喝无糖咖啡', 'member-a', { messageId: 'portrait-a' });
    await dispose.flushMemory();
    const afterForget = await deliver('你记得我什么？', 'member-a', { mentionBot: true });
    expect(afterForget.state.groupMemoryContext).toBeUndefined();
    expect(logger.error).not.toHaveBeenCalled();
  });
});
