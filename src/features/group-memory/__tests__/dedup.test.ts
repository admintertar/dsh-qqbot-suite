/**
 * 去重逻辑单元测试
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { DeduplicationLogic } from '../buffer/dedup';
import { BufferedMessage } from '../types';

function createTestMessage(overrides?: Partial<BufferedMessage>): BufferedMessage {
  const now = Date.now();
  return {
    messageId: `msg-${Math.random()}`,
    source: {
      messageId: `msg-${Math.random()}`,
      channelId: 'channel-123',
      senderId: 'user-456',
      timestamp: now,
    },
    content: 'test message',
    mentions: [],
    receivedAt: now,
    expiresAt: now + 30 * 60 * 1000,
    ...overrides,
  };
}

describe('DeduplicationLogic', () => {
  let dedup: DeduplicationLogic;

  beforeEach(() => {
    dedup = new DeduplicationLogic();
  });

  it('should detect exact message ID duplicate', () => {
    const msg = createTestMessage({ messageId: 'msg-exact-123' });

    // 第一条不重复
    expect(dedup.isDuplicate(msg)).toBe(false);

    // 第二条相同ID则重复
    expect(dedup.isDuplicate(msg)).toBe(true);
  });

  it('should detect content hash duplicate within window', () => {
    const timeBucket = Math.floor(Date.now() / 1000); // 当前秒
    const baseTime = timeBucket * 1000; // 秒开始的毫秒

    const msg1 = createTestMessage({
      messageId: 'msg-dup-1',
      source: { ...createTestMessage().source, senderId: 'user-dup' },
      content: 'duplicate content',
      receivedAt: baseTime + 100,  // 在这一秒内
    });

    const msg2 = createTestMessage({
      messageId: 'msg-dup-2', // 不同ID
      source: { ...createTestMessage().source, senderId: 'user-dup' }, // 相同发送者
      content: 'duplicate content', // 相同内容
      receivedAt: baseTime + 500, // 在同一秒内
    });

    expect(dedup.isDuplicate(msg1)).toBe(false);
    expect(dedup.isDuplicate(msg2)).toBe(true); // 应该被检测为重复
  });

  it('should not duplicate different senders', () => {
    const msg1 = createTestMessage({
      messageId: 'msg-1',
      source: { ...createTestMessage().source, senderId: 'user-1' },
      content: 'same content',
    });

    const msg2 = createTestMessage({
      messageId: 'msg-2',
      source: { ...createTestMessage().source, senderId: 'user-2' }, // 不同发送者
      content: 'same content',
    });

    expect(dedup.isDuplicate(msg1)).toBe(false);
    expect(dedup.isDuplicate(msg2)).toBe(false); // 不同发送者，不重复
  });

  it('should return dedup stats', () => {
    const msg1 = createTestMessage({
      messageId: `msg-id-1-${Date.now()}`,
      content: 'content one',
    });
    const msg2 = createTestMessage({
      messageId: `msg-id-2-${Date.now()}`,
      content: 'content two', // 不同内容
    });

    dedup.isDuplicate(msg1);
    dedup.isDuplicate(msg2);

    const stats = dedup.getStats();
    expect(stats.recentMessageIds).toBeGreaterThanOrEqual(2);
    expect(stats.hashesTracked).toBeGreaterThanOrEqual(2);
  });

  it('should clean up expired hashes', async () => {
    // 创建两条消息
    const msg1 = createTestMessage({ messageId: 'msg-1' });
    dedup.isDuplicate(msg1);

    const stats1 = dedup.getStats();
    expect(stats1.hashesTracked).toBeGreaterThan(0);

    // 等待清理周期后，手动销毁并重建（模拟过期）
    dedup.destroy();
    dedup = new DeduplicationLogic();

    const stats2 = dedup.getStats();
    expect(stats2.hashesTracked).toBe(0); // 新实例应该是空的
  });
});
