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

  it('should trigger flush when full by message count', () => {
    const flushCallback = vi.fn();
    buffer.setFlushCallback(flushCallback);

    // 添加超过maxMessages的消息
    for (let i = 0; i < 101; i++) {
      buffer.add(
        createTestMessage({ messageId: `msg-${i}` })
      );
    }

    // 由于缓冲满，应该触发flush
    // 注：实际实现中flush是异步的，这里需要等待
    expect(flushCallback).toHaveBeenCalled();
  });

  it('should maintain stats after multiple additions', () => {
    for (let i = 0; i < 10; i++) {
      buffer.add(createTestMessage({ messageId: `msg-${i}` }));
    }

    const stats = buffer.getStats();
    expect(stats.messageCount).toBe(10);
    expect(stats.messageUtilization).toMatch(/^\d+\.\d+%$/);
  });

  it('should track dedup statistics', () => {
    const msg = createTestMessage({ messageId: 'msg-1' });
    buffer.add(msg);
    buffer.add(msg); // 重复

    const stats = buffer.getStats();
    expect(stats.dedupStats).toBeDefined();
    expect(stats.dedupStats.recentMessageIds).toBeGreaterThan(0);
  });

  it('should clean up on destroy', () => {
    buffer.add(createTestMessage({ messageId: 'msg-1' }));
    buffer.destroy();

    // 销毁后调用stats应该返回0
    const stats = buffer.getStats();
    expect(stats.messageCount).toBe(0);
  });
});
