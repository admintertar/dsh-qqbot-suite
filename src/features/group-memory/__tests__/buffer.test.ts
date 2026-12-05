/**
 * 消息缓冲单元测试
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MessageBuffer, DEFAULT_BUFFER_CONFIG } from '../buffer/message-buffer';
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

describe('MessageBuffer', () => {
  let buffer: MessageBuffer;

  beforeEach(() => {
    buffer = new MessageBuffer({
      ...DEFAULT_BUFFER_CONFIG,
      maxMessages: 100, // 测试用小限制
      maxBytes: 1024 * 1024, // 1MB
      flushIntervalMs: 60000, // 1分钟
    });
  });

  it('should add message to buffer', () => {
    const msg = createTestMessage({ messageId: 'msg-1' });
    const result = buffer.add(msg);

    expect(result).toBe(true);
    const stats = buffer.getStats();
    expect(stats.messageCount).toBe(1);
  });

  it('should reject duplicate message', () => {
    const msg = createTestMessage({ messageId: 'msg-exact' });

    expect(buffer.add(msg)).toBe(true);
    expect(buffer.add(msg)).toBe(false); // 重复拒绝

    const stats = buffer.getStats();
    expect(stats.messageCount).toBe(1); // 只有1条
  });

  it('should track buffer size in bytes', () => {
    const msg = createTestMessage({ messageId: 'msg-1' });
    buffer.add(msg);

    const stats = buffer.getStats();
    expect(stats.sizeBytes).toBeGreaterThan(0);
    expect(stats.sizeMB).toMatch(/^\d+\.\d+$/); // 格式为数字.数字
  });

  it('should trigger flush when full by message count', async () => {
    let flushedCount = 0;
    buffer.setFlushCallback(async (messages) => {
      flushedCount += messages.length;
    });

    // 添加超过maxMessages的消息（100是limit）
    for (let i = 0; i < 101; i++) {
      buffer.add(
        createTestMessage({
          messageId: `msg-flush-${i}`,
          content: `message ${i}`, // 不同内容，避免去重
        })
      );
    }

    // 由于缓冲满，应该触发flush
    expect(flushedCount).toBeGreaterThan(0);
  });

  it('should maintain stats after multiple additions', () => {
    // 创建一个较大的缓冲，这样不会自动刷新
    const largeBuffer = new MessageBuffer({
      ...DEFAULT_BUFFER_CONFIG,
      maxMessages: 10000, // 很大的限制
      maxBytes: 500 * 1024 * 1024, // 500MB
      flushIntervalMs: 60000,
    });

    for (let i = 0; i < 10; i++) {
      largeBuffer.add(
        createTestMessage({
          messageId: `msg-stats-${i}`,
          content: `message ${i}`, // 不同内容
        })
      );
    }

    const stats = largeBuffer.getStats();
    expect(stats.messageCount).toBe(10);
    expect(stats.messageUtilization).toMatch(/^\d+\.\d+%$/);

    largeBuffer.destroy();
  });

  it('should track dedup statistics', () => {
    const msg = createTestMessage({ messageId: 'msg-1' });
    buffer.add(msg);
    buffer.add(msg); // 重复

    const stats = buffer.getStats();
    expect(stats.dedupStats).toBeDefined();
    expect(stats.dedupStats.recentMessageIds).toBeGreaterThan(0);
  });

  it('keeps arrivals while a batch is pending and retries the failed batch', async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_, fail) => { reject = fail; });
    buffer.setFlushCallback(() => pending);
    buffer.add(createTestMessage({ messageId: 'one', content: 'first' }));
    const first = buffer.flush();
    buffer.add(createTestMessage({ messageId: 'two', content: 'second' }));
    reject(new Error('temporary write error'));
    await expect(first).rejects.toThrow('temporary write error');
    const sent: string[] = [];
    buffer.setFlushCallback(async messages => { sent.push(...messages.map(m => m.messageId)); });
    await buffer.flush();
    expect(sent).toEqual(['one', 'two']);
    buffer.destroy();
  });

  it('should clean up on destroy', () => {
    buffer.add(createTestMessage({ messageId: 'msg-1' }));
    buffer.destroy();

    // 销毁后调用stats应该返回0
    const stats = buffer.getStats();
    expect(stats.messageCount).toBe(0);
  });

  it('should reject add after destroy', () => {
    const msg = createTestMessage({ messageId: 'msg-1' });
    expect(buffer.add(msg)).toBe(true); // 正常添加

    buffer.destroy();

    // 销毁后尝试添加应该被拒绝
    const msg2 = createTestMessage({ messageId: 'msg-2' });
    expect(buffer.add(msg2)).toBe(false);

    const stats = buffer.getStats();
    expect(stats.messageCount).toBe(0); // 没有新消息
  });
});
