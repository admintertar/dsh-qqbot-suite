import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseManager, transaction } from '../db/sqlite.ts';
import { MemoryPendingStore } from '../pending-store.ts';
import type { BufferedMessage, ExtractedFact } from '../types.ts';

function message(id: string, group = 'group', sender = 'member', content = '消息内容'): BufferedMessage {
  return { messageId: id, content, source: { messageId: id, channelId: group, senderId: sender, timestamp: 100 },
    receivedAt: 100, expiresAt: 100_000, mentions: [] };
}

function candidate(source: BufferedMessage, overrides: Partial<ExtractedFact> = {}): ExtractedFact {
  return { type: 'self_description', category: 'member_profile', content: '平时喝无糖咖啡', messageId: source.messageId,
    source: source.source, confidence: 1, ...overrides };
}

describe('durable memory pending messages', () => {
  let directory: string;
  let manager: DatabaseManager;
  let store: MemoryPendingStore;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'qq-memory-pending-'));
    manager = new DatabaseManager(join(directory, 'memory.sqlite'));
    store = new MemoryPendingStore(manager.initialize(), 'app', { maxMessages: 100, maxBytes: 100_000 });
  });
  afterEach(() => { manager.close(); rmSync(directory, { recursive: true, force: true }); });

  it('recovers pending input on reopen, keeps receipts after acknowledgment and isolates groups/accounts', () => {
    expect(store.enqueue(message('same', 'one'))).toBe(true);
    expect(store.enqueue(message('same', 'two'))).toBe(true);
    expect(store.enqueue(message('same', 'one'))).toBe(false);
    manager.close();
    store = new MemoryPendingStore(manager.initialize(), 'app', { maxMessages: 100, maxBytes: 100_000 });
    expect(store.groups()).toEqual(['one', 'two']);
    const batch = store.batch('one');
    store.acknowledge(batch);
    expect(store.groups()).toEqual(['two']);
    expect(store.enqueue(message('same', 'one'))).toBe(false);
    const receipt = manager.getDb().prepare('SELECT * FROM memory_receipts WHERE appId=? AND groupOpenId=?').get('app','one');
    expect(receipt?.processed).toBe(1);
    expect(JSON.stringify(receipt)).not.toContain('消息内容');
    const other = new MemoryPendingStore(manager.getDb(), 'other', { maxMessages: 100, maxBytes: 100_000 });
    expect(other.groups()).toEqual([]);
    expect(other.enqueue(message('same', 'one'))).toBe(true);
  });

  it('bounds pending count and bytes across groups without consuming rejected message IDs', () => {
    const limited = new MemoryPendingStore(manager.getDb(), 'limited', { maxMessages: 1, maxBytes: 100_000 });
    expect(limited.enqueue(message('one', 'one'))).toBe(true);
    expect(limited.enqueue(message('two', 'two'))).toBe(false);
    limited.acknowledge(limited.batch('one'));
    expect(limited.enqueue(message('two', 'two'))).toBe(true);
    const byteLimited = new MemoryPendingStore(manager.getDb(), 'bytes', { maxMessages: 10, maxBytes: 1 });
    expect(byteLimited.enqueue(message('large'))).toBe(false);
    expect(byteLimited.getStats()).toEqual({ messageCount: 0, sizeBytes: 0 });
  });

  it('limits each batch and only acknowledges its inputs while new messages arrive', () => {
    for (let i = 0; i < 4; i++) store.enqueue(message(String(i), 'group', 'member', 'abcd'));
    expect(store.batch('group', 40, 8).map(msg => msg.messageId)).toEqual(['0','1']);
    const batch = store.batch('group', 1);
    store.enqueue(message('later'));
    store.acknowledge(batch);
    expect(store.batch('group').map(msg => msg.messageId)).toEqual(['1','2','3','later']);
  });

  it('allows the caller to roll back facts and acknowledgments in one transaction', () => {
    store.enqueue(message('one'));
    expect(() => transaction(manager.getDb(), () => {
      store.acknowledge(store.batch('group'));
      throw new Error('fact write failed');
    })).toThrow('fact write failed');
    expect(store.batch('group')).toHaveLength(1);
  });

  it('fences in-flight and completed preference evidence while preserving nicknames and new messages', () => {
    const old = message('old');
    store.enqueue(old);
    const inFlight = store.batch('group');
    store.forget('group', 'member', '偏好');
    expect(store.isForgotten(candidate(inFlight[0]!))).toBe(true);
    expect(store.isForgotten(candidate(old, { content: '我叫小林' }))).toBe(false);
    store.acknowledge(inFlight);
    const newer = message('new');
    store.enqueue(newer);
    expect(store.isForgotten(candidate(newer))).toBe(false);
    expect(store.isForgotten({ ...candidate(newer), evidenceMessageIds: ['old'] })).toBe(true);
    expect(store.isForgotten(candidate(old, { category: 'promise', type: 'promise' }))).toBe(false);
  });

  it('persists scoped forget fences and never applies them across groups or accounts', () => {
    const old = message('old');
    store.enqueue(old);
    store.acknowledge([old]);
    store.forget('group','member','昵称');
    manager.close();
    store = new MemoryPendingStore(manager.initialize(),'app',{ maxMessages: 100, maxBytes: 100_000 });
    expect(store.isForgotten({ ...candidate(old), profileKind: 'nickname' })).toBe(true);
    expect(store.isForgotten(candidate(old))).toBe(false);
    expect(store.isForgotten(candidate(message('old','other-group')))).toBe(false);
    const other = new MemoryPendingStore(manager.getDb(),'other-app',{ maxMessages: 100, maxBytes: 100_000 });
    expect(other.isForgotten({ ...candidate(old), profileKind: 'nickname' })).toBe(false);
    store.forget('group','member','画像');
    expect(store.isForgotten(candidate(old))).toBe(true);
  });
});
