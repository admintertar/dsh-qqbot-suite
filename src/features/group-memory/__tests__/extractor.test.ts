/**
 * 事实提取器单元测试
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { FactExtractor } from '../facts/extractor';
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

describe('FactExtractor', () => {
  let extractor: FactExtractor;

  beforeEach(() => {
    extractor = new FactExtractor();
  });

  it('should extract promise facts', () => {
    const msg = createTestMessage({
      messageId: 'msg-promise',
      content: '我负责报名吧',
      mentions: ['user-123'],
    });

    const facts = extractor.extractFacts([msg]);
    expect(facts.length).toBeGreaterThan(0);
    expect(facts[0].type).toBe('promise');
    expect(facts[0].category).toBe('promise');
  });

  it('should extract rule facts', () => {
    const msg = createTestMessage({
      messageId: 'msg-rule',
      content: '每周六早上8点集合',
    });

    const facts = extractor.extractFacts([msg]);
    expect(facts.length).toBeGreaterThan(0);
    expect(facts[0].category).toBe('group_rule');
  });

  it('should extract self-description facts', () => {
    const msg = createTestMessage({
      messageId: 'msg-self',
      content: '我平时喝无糖咖啡',
      source: {
        messageId: 'msg-self',
        channelId: 'channel-123',
        senderId: 'user-456',
        timestamp: Date.now(),
      },
    });

    const facts = extractor.extractFacts([msg]);
    // 自述描述应该被提取
    const selfDescFacts = facts.filter(f => f.type === 'self_description');
    expect(selfDescFacts.length).toBeGreaterThan(0);
    expect(selfDescFacts[0].confidence).toBe(0.95); // 自述最高置信度
  });

  it('should extract forget requests', () => {
    const msg = createTestMessage({
      messageId: 'msg-forget',
      content: '忘掉我的昵称吧',
    });

    const facts = extractor.extractFacts([msg]);
    const forgetFacts = facts.filter(f => f.type === 'forget_request');
    expect(forgetFacts.length).toBeGreaterThan(0);
    expect(forgetFacts[0].confidence).toBe(0.9);
  });

  it('should handle batch of messages', () => {
    const batch = [
      createTestMessage({
        messageId: 'msg-1',
        content: '我负责订餐',
      }),
      createTestMessage({
        messageId: 'msg-2',
        content: '每周六晚上7点',
      }),
      createTestMessage({
        messageId: 'msg-3',
        content: '随便聊天的内容',
      }),
    ];

    const facts = extractor.extractFacts(batch);
    // 应该提取出约2个事实（有意义的）
    expect(facts.map(f => f.category)).toEqual(['promise', 'group_rule']);
  });

  it('should extract topics from content', () => {
    const msg = createTestMessage({
      messageId: 'msg-topics',
      content: '这周六聚餐，点奶茶',
    });

    const facts = extractor.extractFacts([msg]);
    // 应该至少提取出一些内容
    expect(facts.some(f => f.category === 'event')).toBe(true);
  });

  it('should handle empty batch', () => {
    const facts = extractor.extractFacts([]);
    expect(facts).toEqual([]);
  });

  it('keeps an event location attached to the time without retaining unrelated chat', () => {
    const facts = extractor.extractFacts([createTestMessage({
      content: '这周聚餐改到周五晚上七点，地点在西街小馆，今天好累',
    })]);
    expect(facts).toHaveLength(1);
    expect(facts[0].content).toBe('这周聚餐改到周五晚上七点，地点在西街小馆');
  });

  it('does not persist the first clause of a question as an event', () => {
    const facts = extractor.extractFacts([createTestMessage({
      content: '这周聚餐几点，谁负责订位？只用文字回复。',
    })]);
    expect(facts).toEqual([]);
  });

  it('should detect mention in promises', () => {
    const msg = createTestMessage({
      messageId: 'msg-mention',
      content: '我负责报名吧',
      mentions: ['user-123', 'user-456'],
    });

    const facts = extractor.extractFacts([msg]);
    // "我负责" 应该被识别为promise
    const promiseFacts = facts.filter(f => f.type === 'promise');
    expect(promiseFacts.length).toBeGreaterThan(0);
  });

  it('should return reasonable confidence scores', () => {
    const batch = [
      createTestMessage({
        messageId: 'msg-self',
        content: '我平时喜欢咖啡',
      }),
      createTestMessage({
        messageId: 'msg-rule',
        content: '每周五下午3点开会',
      }),
      createTestMessage({
        messageId: 'msg-forget',
        content: '忘掉我的信息',
      }),
    ];

    const facts = extractor.extractFacts(batch);

    for (const fact of facts) {
      expect(fact.confidence).toBeGreaterThanOrEqual(0);
      expect(fact.confidence).toBeLessThanOrEqual(1);
    }
  });
});
