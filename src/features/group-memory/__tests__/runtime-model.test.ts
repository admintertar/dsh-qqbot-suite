import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MiddlewareContext } from '@tencent-connect/qqbot-nodejs';
import { ConfigSchema } from '../../../config.ts';
import { GroupMemory, type GroupMemoryDependencies } from '../runtime.ts';
import type { BufferedMessage, ExtractedFact } from '../types.ts';
import { DatabaseManager } from '../db/sqlite.ts';

const roots: string[] = [];
const instances: GroupMemory[] = [];
const logger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
function context(content: string, id = crypto.randomUUID(), group = 'group'): MiddlewareContext {
  return { message: { kind: 'group', groupOpenid: group, senderId: 'member', senderName: '小夏', messageId: id,
    content, timestamp: new Date().toISOString(), raw: { group_name: '测试群' } }, state: {}, receivedAt: Date.now() } as unknown as MiddlewareContext;
}
function fact(message: BufferedMessage, content = '我喜欢柠檬水'): ExtractedFact {
  return { type: 'self_description', category: 'member_profile', profileKind: 'preference', content,
    messageId: message.messageId, source: message.source, evidenceMessageIds: [message.messageId], confidence: 0.9 };
}
function fixture(extract: GroupMemoryDependencies['extractor']['extract'], settings = {}, root?: string) {
  const directory = root ?? mkdtempSync(join(tmpdir(), 'qq-memory-model-'));
  if (!root) roots.push(directory);
  const config = ConfigSchema({ appId: 'bot', appSecret: 'fixture', groupMemory: { enabled: true, ...settings } });
  const route = vi.fn((group: string) => ({ provider: 'group-provider', model: `${group}-model` }));
  const memory = new GroupMemory(config, logger, directory, { extractor: { extract }, route });
  instances.push(memory);
  return { memory, directory, route };
}
function rows(root: string, table: 'facts' | 'memory_pending') {
  const manager = new DatabaseManager(join(root, 'group-memory.sqlite'));
  const db = manager.initialize();
  try { return db.prepare(`SELECT * FROM ${table}`).all(); } finally { manager.close(); }
}
afterEach(() => {
  for (const instance of instances.splice(0)) instance.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('background model memory runtime', () => {
  it('requests Schedule at the threshold, retains arrivals past the threshold and drains without duplicate extraction', async () => {
    const extract = vi.fn(async () => []);
    const { memory, directory } = fixture(extract, { maxMessages: 100 });
    const requestRun = vi.fn(async () => {});
    // Attach the same production dependency used by the middleware composition.
    (memory as unknown as { dependencies: GroupMemoryDependencies }).dependencies.requestRun = requestRun;
    for (let index = 0; index < 99; index++) await memory.observe(context('群聊消息', `input-${index}`));
    expect(requestRun).not.toHaveBeenCalled();
    await memory.observe(context('达到阈值', 'input-99'));
    expect(requestRun).toHaveBeenCalledOnce();
    await memory.observe(context('整理期间的新消息', 'input-100'));
    expect(rows(directory, 'memory_pending')).toHaveLength(101);
    await Promise.all([memory.flush(), memory.flush()]);
    expect(extract).toHaveBeenCalledOnce();
    expect(rows(directory, 'memory_pending')).toHaveLength(61);
  });

  it('counts each group independently, uses separate model contexts and continues after another group fails', async () => {
    const extract = vi.fn(async (batch: BufferedMessage[], route: { provider: string; model: string }) => {
      expect(new Set(batch.map(message => message.source.channelId)).size).toBe(1);
      expect(route.model).toBe(`${batch[0].source.channelId}-model`);
      if (batch[0].source.channelId === 'bad-group') throw new Error('failed provider');
      return [];
    });
    const { memory, directory } = fixture(extract, { maxMessages: 100 });
    const requestRun = vi.fn(async () => {});
    (memory as unknown as { dependencies: GroupMemoryDependencies }).dependencies.requestRun = requestRun;
    for (let index = 0; index < 60; index++) {
      await memory.observe(context('A 群消息', `a-${index}`, 'bad-group'));
      await memory.observe(context('B 群消息', `b-${index}`, 'good-group'));
    }
    expect(requestRun).not.toHaveBeenCalled();
    for (let index = 60; index < 100; index++) await memory.observe(context('B 群消息', `b-${index}`, 'good-group'));
    expect(requestRun).toHaveBeenCalledOnce();
    await memory.flush();
    expect(extract).toHaveBeenCalledTimes(2);
    const pending = rows(directory, 'memory_pending');
    expect(pending.filter(row => row.groupOpenId === 'bad-group')).toHaveLength(60);
    expect(pending.filter(row => row.groupOpenId === 'good-group')).toHaveLength(60);
  });

  it('keeps recall responsive during extraction and fences a concurrent forget before committing output', async () => {
    let release!: (facts: ExtractedFact[]) => void;
    let batch!: BufferedMessage[];
    const extract = vi.fn((input: BufferedMessage[]) => { batch = input; return new Promise<ExtractedFact[]>(resolve => { release = resolve; }); });
    const { memory, directory } = fixture(extract);
    await memory.observe(context('喝的我一直选柠檬水', 'statement'));
    const pending = memory.flush();
    const query = context('你记得我的偏好吗？');
    await memory.prepareReply(query);
    expect(query.state.groupMemoryContext).toBeUndefined();
    await memory.observe(context('忘掉我的偏好', 'forget'));
    release([fact(batch[0])]);
    await pending;
    expect(rows(directory, 'facts')).toHaveLength(0);
    expect(rows(directory, 'memory_pending')).toHaveLength(0);
  });

  it('recovers failed input after restart and inherits group routes or explicit extraction settings', async () => {
    const first = fixture(async () => { throw new Error('HTTP 502'); });
    await first.memory.observe(context('喝的我一直选柠檬水', 'source'));
    await first.memory.flush();
    expect(rows(first.directory, 'memory_pending')).toHaveLength(1);
    first.memory.close();
    const extract = vi.fn(async (batch: BufferedMessage[]) => batch.map(message => fact(message)));
    const second = fixture(extract, { extractionProvider: 'extract-provider', extractionModel: 'extract-model' }, first.directory);
    await second.memory.flush();
    expect(extract.mock.calls[0][1]).toEqual({ provider: 'extract-provider', model: 'extract-model' });
    expect(rows(first.directory, 'facts')).toHaveLength(1);
    expect(rows(first.directory, 'memory_pending')).toHaveLength(0);
    await second.memory.flush();
    expect(extract).toHaveBeenCalledTimes(1);
    const inherited = fixture(extract);
    await inherited.memory.observe(context('我喜欢爬山', 'other-source', 'other-group'));
    await inherited.memory.flush();
    expect(extract.mock.calls[1][1]).toEqual({ provider: 'group-provider', model: 'other-group-model' });
  });

  it('acknowledges a valid empty response and aborts outstanding work on close without losing pending input', async () => {
    const empty = fixture(async () => []);
    await empty.memory.observe(context('今天好累呀'));
    await empty.memory.flush();
    expect(rows(empty.directory, 'memory_pending')).toHaveLength(0);
    let signal: AbortSignal | undefined;
    const running = fixture(async (_batch, _route, abort) => {
      signal = abort;
      return new Promise((_resolve, reject) => abort!.addEventListener('abort', () => reject(abort!.reason), { once: true }));
    });
    await running.memory.observe(context('喝的我一直选柠檬水'));
    const pending = running.memory.flush();
    running.memory.close();
    await pending;
    expect(signal?.aborted).toBe(true);
    expect(rows(running.directory, 'memory_pending')).toHaveLength(1);
  });
});
