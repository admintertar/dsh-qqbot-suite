/**
 * 端到端集成测试 - 测试完整的记忆流程
 * 场景1: 本周vs平时时间切换
 * 场景2: 成员画像独立性
 * 场景3: 删除请求生效
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'path';
import { promises as fsPromises } from 'fs';
import { DatabaseManager } from '../db/sqlite';
import { MessageBuffer } from '../buffer/message-buffer';
import { FactExtractor } from '../facts/extractor';
import { FactValidator } from '../facts/validator';
import { FactRepository } from '../facts/repository';
import { BufferedMessage } from '../types';

function createTestMessage(overrides?: Partial<BufferedMessage>): BufferedMessage {
  const now = Date.now();
  return {
    messageId: `msg-${Date.now()}-${Math.random()}`,
    source: {
      messageId: `msg-${Date.now()}-${Math.random()}`,
      channelId: 'group-test-123',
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

describe('GroupMemory E2E', () => {
  let dbPath: string;
  let dbManager: DatabaseManager;
  let buffer: MessageBuffer;
  let extractor: FactExtractor;
  let validator: FactValidator;
  let repository: FactRepository;

  beforeEach(async () => {
    // 创建临时数据库（Windows兼容）
    const tmpDir = process.env.TEMP || process.env.TMP || './temp';
    dbPath = path.join(tmpDir, `test-group-memory-${Date.now()}.db`);

    // 确保目录存在
    await fsPromises.mkdir(path.dirname(dbPath), { recursive: true });

    dbManager = new DatabaseManager(dbPath);

    await dbManager.initialize();

    buffer = new MessageBuffer();
    extractor = new FactExtractor();
    validator = new FactValidator(dbManager.getDb());
    repository = new FactRepository(dbManager.getDb());
  });

  afterEach(async () => {
    if (buffer) {
      buffer.destroy();
    }
    if (dbManager) {
      dbManager.close();
    }

    // 清理临时文件
    if (dbPath) {
      try {
        await fsPromises.unlink(dbPath);
        // 清理WAL文件
        try {
          await fsPromises.unlink(`${dbPath}-wal`);
        } catch {}
        try {
          await fsPromises.unlink(`${dbPath}-shm`);
        } catch {}
      } catch (err: any) {
        if (err.code !== 'ENOENT') {
          console.error('Failed to cleanup test db:', err);
        }
      }
    }
  });

  it('场景1: 本周vs平时时间切换', async () => {
    const appId = 'app-test-001';
    const groupId = 'group-test-001';

    // Step 1: 记录常规时间"每周六8点"
    const msg1 = createTestMessage({
      messageId: 'msg-rule-1',
      content: '每周六早上8点集合啊',
      source: {
        messageId: 'msg-rule-1',
        channelId: groupId,
        senderId: 'user-organizer',
        timestamp: Date.now(),
      },
    });

    buffer.add(msg1);

    // Step 2: 提取事实
    const extracted1 = extractor.extractFacts([msg1]);
    expect(extracted1.length).toBeGreaterThan(0);

    // Step 3: 验证和去重
    const validated1 = await validator.validateAndDeduplicate(extracted1, appId, groupId);
    expect(validated1.length).toBeGreaterThan(0);

    // Step 4: 插入到数据库
    for (const fact of validated1) {
      fact.status = 'committed'; // 模拟后台整理
      repository.insert(fact);
    }

    // Step 5: 记录本周变更"这周改9点"
    const msg2 = createTestMessage({
      messageId: 'msg-event-1',
      content: '这周改九点吧',
      source: {
        messageId: 'msg-event-1',
        channelId: groupId,
        senderId: 'user-organizer',
        timestamp: Date.now() + 1000,
      },
    });

    buffer.add(msg2);
    const extracted2 = extractor.extractFacts([msg2]);
    const validated2 = await validator.validateAndDeduplicate(extracted2, appId, groupId);

    for (const fact of validated2) {
      fact.status = 'committed';
      repository.insert(fact);
    }

    // Step 6: 查询验证
    const memories = repository.queryGroupMemories(appId, groupId, 100);

    // 应该能查到两条相关记忆
    expect(memories.map(f => f.fact)).toContain('这周改九点吧');

    // 本周改9点和平时8点应该都有记录
    const ruleMemories = memories.filter(m => m.category === 'group_rule');
    expect(ruleMemories.map(f => f.fact)).toEqual(['每周六早上8点集合啊']);
  });

  it('场景2: 成员画像独立性', async () => {
    const appId = 'app-test-002';
    const groupA = 'group-A';
    const groupB = 'group-B';
    const userId = 'user-member-123';

    // Step 1: 在A群中记录 "我平时喝无糖"
    const msgA = createTestMessage({
      messageId: 'msg-profile-a',
      content: '我平时喝无糖咖啡',
      source: {
        messageId: 'msg-profile-a',
        channelId: groupA,
        senderId: userId,
        timestamp: Date.now(),
      },
    });

    buffer.add(msgA);
    const extractedA = extractor.extractFacts([msgA]);
    const validatedA = await validator.validateAndDeduplicate(extractedA, appId, groupA);

    for (const fact of validatedA) {
      fact.status = 'committed';
      repository.insert(fact);
    }

    // Step 2: 在B群中记录 "我平时喝含糖" (另一个爱好)
    const msgB = createTestMessage({
      messageId: 'msg-profile-b',
      content: '我平时喝含糖奶茶',
      source: {
        messageId: 'msg-profile-b',
        channelId: groupB,
        senderId: userId,
        timestamp: Date.now() + 2000,
      },
    });

    buffer.add(msgB);
    const extractedB = extractor.extractFacts([msgB]);
    const validatedB = await validator.validateAndDeduplicate(extractedB, appId, groupB);

    for (const fact of validatedB) {
      fact.status = 'committed';
      repository.insert(fact);
    }

    // Step 3: 分别查询两个群的成员画像
    const profileA = repository.queryMemberProfile(appId, groupA, userId);
    const profileB = repository.queryMemberProfile(appId, groupB, userId);

    // 两个群的记忆应该是独立的
    expect(profileA.map(f => f.fact)).toEqual(['我平时喝无糖咖啡']);
    expect(profileB.map(f => f.fact)).toEqual(['我平时喝含糖奶茶']);

    // 验证记忆属于正确的群
    for (const fact of profileA) {
      expect(fact.ownership.groupOpenId).toBe(groupA);
    }
    for (const fact of profileB) {
      expect(fact.ownership.groupOpenId).toBe(groupB);
    }
  });

  it('场景3: 删除请求生效', async () => {
    const appId = 'app-test-003';
    const groupId = 'group-test-003';
    const userId = 'user-456';

    // Step 1: 记录成员昵称信息
    const msg1 = createTestMessage({
      messageId: 'msg-nickname',
      content: '我叫小林',
      source: {
        messageId: 'msg-nickname',
        channelId: groupId,
        senderId: userId,
        timestamp: Date.now(),
      },
    });

    buffer.add(msg1);
    const extracted1 = extractor.extractFacts([msg1]);
    const validated1 = await validator.validateAndDeduplicate(extracted1, appId, groupId);

    // 插入事实
    let recordId: string | null = null;
    for (const fact of validated1) {
      fact.status = 'committed';
      repository.insert(fact);
      recordId = fact.recordId;
    }

    // Step 2: 验证记忆存在
    expect(recordId).toBeTruthy();
    if (!recordId) throw new Error("missing nickname");
    {
      let fact = repository.queryById(appId, groupId, recordId);
      expect(fact).not.toBeNull();
      expect(fact?.status).toBe('committed');

      // Step 3: 记录删除请求
      const msg2 = createTestMessage({
        messageId: 'msg-forget-nickname',
        content: '忘掉我的昵称吧',
        source: {
          messageId: 'msg-forget-nickname',
          channelId: groupId,
          senderId: userId,
          timestamp: Date.now() + 1000,
        },
      });

      buffer.add(msg2);
      const extracted2 = extractor.extractFacts([msg2]);
      expect(extracted2.some(f => f.type === 'forget_request')).toBe(true);

      // Step 4: 执行删除
      repository.softDelete(appId, groupId, recordId, 'user_request');

      // Step 5: 验证删除生效
      fact = repository.queryById(appId, groupId, recordId);
      expect(fact).toBeNull();
      expect(await validator.validateAndDeduplicate(extracted1, appId, groupId)).toEqual([]);
    }
  });

  it('应该正确处理数据库统计', async () => {
    const appId = 'app-test-stats';
    const groupId = 'group-test-stats';

    const msg = createTestMessage({
      messageId: 'msg-stats',
      content: '我负责报名',
      source: {
        messageId: 'msg-stats',
        channelId: groupId,
        senderId: 'user-123',
        timestamp: Date.now(),
      },
    });

    buffer.add(msg);
    const extracted = extractor.extractFacts([msg]);
    const validated = await validator.validateAndDeduplicate(extracted, appId, groupId);

    for (const fact of validated) {
      fact.status = 'committed';
      repository.insert(fact);
    }

    const stats = repository.getStats(appId, groupId);
    expect(stats).toHaveProperty('committed');
    expect(stats).toHaveProperty('staged');
    expect(stats).toHaveProperty('forgotten');
    expect(stats.total).toBe(1);
  });
});
