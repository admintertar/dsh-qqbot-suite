# 群记忆系统实现规范

技术规范 · 2026-12-05  
基于 `REVIEW-GROUP-MEMORY.md` 的评审结果详细化

---

## 1. 目录和文件组织

```
src/features/group-memory/
├── index.ts                    # 模块入口和初始化
├── types.ts                    # 核心数据类型定义
├── db/
│   ├── schema.ts              # SQLite Schema和初始化
│   ├── migrations.ts          # 数据库迁移管理
│   └── sqlite.ts              # 数据库连接和事务处理
├── buffer/
│   ├── message-buffer.ts      # 短期消息缓冲队列
│   ├── dedup.ts               # 去重逻辑
│   └── batch-processor.ts     # 批处理和后台整理
├── facts/
│   ├── extractor.ts           # L1 事实提取规则
│   ├── validator.ts           # 事实验证和去重
│   └── repository.ts          # 事实CRUD操作
├── portrait/
│   ├── generator.ts           # Markdown画像生成
│   ├── sync-manager.ts        # 文件同步和并发控制
│   └── forgotten-facts.ts     # 遗忘标记管理
├── query/
│   ├── recall.ts              # 记忆召回查询
│   ├── performance.ts         # 性能监控和指标
│   └── indexing.ts            # 索引定义和管理
├── audit/
│   ├── logger.ts              # 操作审计日志
│   └── recovery.ts            # 恢复和回滚
└── __tests__/                 # 单元和集成测试
    ├── buffer.test.ts
    ├── facts.test.ts
    ├── portrait.test.ts
    └── e2e.test.ts
```

---

## 2. 核心数据结构（TypeScript）

### 2.1 记忆类型定义

```typescript
// src/features/group-memory/types.ts

/** 记忆所有权归属 */
export interface MemoryOwnership {
  appId: string;              // QQ Bot AppID
  groupOpenId: string;        // 群OpenID
  memberId?: string;          // 成员OpenID（可选，群级记忆无此项）
}

/** 消息来源标识 */
export interface MessageSource {
  messageId: string;          // QQ消息ID
  channelId: string;          // 群ID
  senderId: string;           // 发送者OpenID
  timestamp: number;          // Unix毫秒时间戳
  senderNickname?: string;    // 发送者昵称（缓存用）
  quoteId?: string;           // 被引用的消息ID（可选）
}

/** 记忆类型 */
export type MemoryType = 'semantic' | 'episodic' | 'work';
// semantic: 语义记忆（长期有效的群约定、成员画像）
// episodic: 情景记忆（特定事件、活动、承诺）
// work: 工作记忆（当前对话上下文，不持久化）

/** 事实状态 */
export type FactStatus = 'raw' | 'staged' | 'committed' | 'forgotten';
// raw: 短期缓冲中，未整理
// staged: 后台待审核
// committed: 已持久化到SQLite
// forgotten: 用户删除标记

/** 记忆类别 */
export type FactCategory = 
  | 'member_profile'   // 成员画像（称呼、偏好、分工等）
  | 'group_rule'       // 群规则和常规安排
  | 'event'            // 活动或临时安排
  | 'promise'          // 承诺或分配任务
  | 'decision'         // 确认的决定
  | 'result';          // 结果或反馈

/** 核心事实结构 */
export interface Fact {
  recordId: string;           // UUID，唯一标识此条目
  ownership: MemoryOwnership;
  category: FactCategory;
  type: MemoryType;
  status: FactStatus;

  // 事实内容
  fact: string;               // 简述内容（<200字）
  detail?: string;            // 详细描述（可选）
  topics: string[];           // 主题词数组（如['奶茶', '饮品']）

  // 时间信息
  happenedAt?: number;        // 事件发生时间（for episodic）
  validFrom?: number;         // 生效时间
  validUntil?: number;        // 失效时间（null=永久）

  // 来源追踪
  source: MessageSource;
  confidence: number;         // 0-1，可信度（1.0=直接自述，0.5=推断）
  
  // 权限和管理
  authority?: string;         // 权威确认者OpenID（for 群规则）
  authorityNickname?: string; // 权威确认者昵称
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;         // 逻辑删除时间
}

/** 成员画像 */
export interface MemberProfile {
  ownership: MemoryOwnership;
  nickname: string;           // 本群昵称
  portrait: {
    preferences: Fact[];      // 偏好类事实
    roles: Fact[];           // 分工类事实
    habits: Fact[];          // 习惯类事实
  };
  lastUpdated: number;
  fileStatus: 'synced' | 'pending' | 'failed';
}

/** 短期缓冲消息 */
export interface BufferedMessage {
  messageId: string;
  source: MessageSource;
  content: string;
  mentions: string[];         // @的成员OpenID列表
  quotedMessageId?: string;
  receivedAt: number;
  expiresAt: number;          // 过期时间戳
}

/** 批处理队列 */
export interface ProcessingBatch {
  batchId: string;
  messages: BufferedMessage[];
  submittedAt: number;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  extractedFacts?: Fact[];
  error?: string;
}
```

---

## 3. SQLite Schema 设计

### 3.1 核心表结构

```sql
-- 初始化脚本：src/features/group-memory/db/schema.ts

CREATE TABLE IF NOT EXISTS facts (
  -- 主键和归属
  recordId TEXT PRIMARY KEY,
  appId TEXT NOT NULL,
  groupOpenId TEXT NOT NULL,
  memberId TEXT,              -- NULL 表示群级记忆
  
  -- 分类和状态
  category TEXT NOT NULL,     -- member_profile | group_rule | event | promise | decision | result
  type TEXT NOT NULL,         -- semantic | episodic | work
  status TEXT NOT NULL,       -- raw | staged | committed | forgotten
  
  -- 内容
  fact TEXT NOT NULL,         -- 简述
  detail TEXT,                -- 详述
  topics TEXT,                -- JSON数组：["奶茶", "饮品"]
  
  -- 时间信息
  happenedAt INTEGER,         -- 事件时间（情景记忆用）
  validFrom INTEGER,
  validUntil INTEGER,
  
  -- 来源和信任度
  sourceMessageId TEXT NOT NULL,
  sourceChannelId TEXT NOT NULL,
  sourceSenderId TEXT NOT NULL,
  sourceTimestamp INTEGER NOT NULL,
  sourceQuoteId TEXT,
  confidence REAL NOT NULL DEFAULT 1.0,  -- 0.0-1.0
  
  -- 权威确认
  authority TEXT,             -- 确认人OpenID
  authorityNickname TEXT,
  
  -- 时间戳
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  deletedAt INTEGER,          -- 逻辑删除
  
  -- 复合索引
  UNIQUE(appId, groupOpenId, recordId),
  INDEX idx_app_group (appId, groupOpenId),
  INDEX idx_app_group_member (appId, groupOpenId, memberId),
  INDEX idx_app_group_category (appId, groupOpenId, category, updatedAt DESC),
  INDEX idx_app_group_member_type (appId, groupOpenId, memberId, type),
  INDEX idx_source_message (sourceMessageId)
);

-- 遗忘标记表
CREATE TABLE IF NOT EXISTS forgotten_facts (
  appId TEXT NOT NULL,
  groupOpenId TEXT NOT NULL,
  recordId TEXT NOT NULL,
  sourceMessageId TEXT,       -- 来源消息，防止重新收录
  deletedAt INTEGER NOT NULL,
  reason TEXT,                -- 'user_request' | 'retention_policy' | 'privacy'
  
  PRIMARY KEY (appId, groupOpenId, recordId),
  UNIQUE(appId, groupOpenId, sourceMessageId)
);

-- 成员画像同步状态表
CREATE TABLE IF NOT EXISTS portrait_sync (
  appId TEXT NOT NULL,
  groupOpenId TEXT NOT NULL,
  memberId TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,  -- 每次更改递增
  lastSyncAt INTEGER,         -- 最后成功同步的时间
  syncStatus TEXT NOT NULL,   -- 'synced' | 'pending' | 'failed'
  error TEXT,                 -- 最后一次失败的错误
  nextRetryAt INTEGER,
  
  PRIMARY KEY (appId, groupOpenId, memberId),
  INDEX idx_pending_sync (syncStatus, nextRetryAt)
);

-- 操作审计日志
CREATE TABLE IF NOT EXISTS audit_log (
  auditId TEXT PRIMARY KEY,
  appId TEXT NOT NULL,
  groupOpenId TEXT NOT NULL,
  operation TEXT NOT NULL,    -- 'insert' | 'update' | 'delete' | 'restore'
  targetRecordId TEXT,
  actorId TEXT,               -- 执行人OpenID（NULL=自动）
  actorRole TEXT,             -- 'owner' | 'admin' | 'bot' | 'member'
  timestamp INTEGER NOT NULL,
  details TEXT,               -- JSON：{before, after, reason}
  
  INDEX idx_app_group (appId, groupOpenId),
  INDEX idx_target (appId, groupOpenId, targetRecordId)
);

-- 性能指标表（可选，用于监控）
CREATE TABLE IF NOT EXISTS metrics (
  timestamp INTEGER NOT NULL,
  metric_type TEXT NOT NULL,  -- 'buffer_size' | 'query_latency' | 'batch_duration'
  value REAL NOT NULL,
  metadata TEXT,              -- JSON
  
  PRIMARY KEY (timestamp, metric_type),
  INDEX idx_type_time (metric_type, timestamp DESC)
);

-- 创建必要的索引
CREATE INDEX IF NOT EXISTS idx_facts_status_updated 
  ON facts(appId, groupOpenId, status, updatedAt DESC);

CREATE INDEX IF NOT EXISTS idx_facts_valid 
  ON facts(appId, groupOpenId, validFrom, validUntil)
  WHERE status = 'committed' AND deletedAt IS NULL;
```

### 3.2 初始化和迁移

```typescript
// src/features/group-memory/db/schema.ts

import Database from 'better-sqlite3'; // 或 node:sqlite
import { logger } from '@deepseek-ai/dsh-logger';

const SCHEMA_VERSION = 1;

export async function initializeDatabase(dbPath: string): Promise<Database.Database> {
  const db = new Database(dbPath);
  
  // 检查schema版本
  const versionStmt = db.prepare(
    "SELECT value FROM pragma_user_version WHERE key = 'schema_version'"
  );
  const current = (versionStmt.get() as any)?.value || 0;
  
  if (current === 0) {
    // 首次初始化，执行完整schema
    db.exec(SCHEMA_SQL);
    db.pragma('user_version = 1');
    logger.info('[group-memory] Database initialized at', dbPath);
  } else if (current < SCHEMA_VERSION) {
    // 执行迁移
    await runMigrations(db, current, SCHEMA_VERSION);
  }
  
  // 启用外键和WAL模式
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  
  return db;
}

async function runMigrations(
  db: Database.Database,
  from: number,
  to: number
): Promise<void> {
  const migrations: Record<number, (db: Database.Database) => void> = {
    // 1: { ... }  当前为v1，后续v2改动写在这里
  };
  
  for (let v = from + 1; v <= to; v++) {
    if (migrations[v]) {
      logger.info(`[group-memory] Running migration v${from} -> v${v}`);
      migrations[v](db);
    }
  }
  
  db.pragma(`user_version = ${to}`);
}

const SCHEMA_SQL = `
  -- 完整的Schema，见上一节 3.1
`;
```

---

## 4. 短期缓冲实现

### 4.1 消息缓冲队列

```typescript
// src/features/group-memory/buffer/message-buffer.ts

export interface BufferConfig {
  maxMessages: number;        // 最大消息数（默认10,000）
  maxBytes: number;           // 最大字节数（默认50MB）
  flushIntervalMs: number;    // 定时刷新间隔（默认15分钟）
  ttlMs: number;              // 单条消息过期时间（默认30分钟）
}

export class MessageBuffer {
  private messages: Map<string, BufferedMessage> = new Map();
  private sizeBytes: number = 0;
  private flushTimer?: NodeJS.Timeout;
  private dedup: DeduplicatieLogic;

  constructor(
    private config: BufferConfig,
    private processor: BatchProcessor,
    private logger: Logger
  ) {
    this.dedup = new DeduplicatieLogic(this.logger);
    this.startFlushTimer();
  }

  /**
   * 添加消息到缓冲
   * 返回true=成功添加，false=缓冲满或重复
   */
  add(msg: BufferedMessage): boolean {
    // 1. 去重检查
    if (this.dedup.isDuplicate(msg)) {
      this.logger.debug(`[buffer] Duplicate message: ${msg.messageId}`);
      return false;
    }

    // 2. 检查是否满
    const msgSize = JSON.stringify(msg).length;
    if (
      this.messages.size >= this.config.maxMessages ||
      this.sizeBytes + msgSize > this.config.maxBytes
    ) {
      this.logger.warn('[buffer] Buffer full, flushing...');
      this.flush().catch(err => this.logger.error('[buffer] Flush failed:', err));
      
      // 满了还是要加回来
      if (this.messages.size < this.config.maxMessages &&
          this.sizeBytes + msgSize <= this.config.maxBytes) {
        this.messages.set(msg.messageId, msg);
        this.sizeBytes += msgSize;
        return true;
      }
      return false;
    }

    // 3. 添加消息
    this.messages.set(msg.messageId, msg);
    this.sizeBytes += msgSize;
    this.logger.debug(`[buffer] Added message ${msg.messageId}, size: ${this.messages.size}`);
    
    return true;
  }

  /**
   * 强制刷新缓冲到后台处理
   */
  async flush(): Promise<void> {
    if (this.messages.size === 0) {
      return;
    }

    const batch = Array.from(this.messages.values())
      .sort((a, b) => a.receivedAt - b.receivedAt);

    this.logger.info(`[buffer] Flushing ${batch.length} messages...`);

    try {
      await this.processor.processBatch(batch);
      
      // 刷新成功，清空缓冲
      this.messages.clear();
      this.sizeBytes = 0;
    } catch (err) {
      this.logger.error('[buffer] Batch processing failed:', err);
      throw err;
    }
  }

  /**
   * 清理过期消息
   */
  private cleanup(): void {
    const now = Date.now();
    for (const [id, msg] of this.messages.entries()) {
      if (msg.expiresAt < now) {
        const size = JSON.stringify(msg).length;
        this.messages.delete(id);
        this.sizeBytes -= size;
        this.logger.debug(`[buffer] Cleaned expired message: ${id}`);
      }
    }
  }

  /**
   * 启动定时刷新
   */
  private startFlushTimer(): void {
    this.flushTimer = setInterval(async () => {
      this.cleanup();
      if (this.messages.size > 0) {
        await this.flush().catch(err => {
          this.logger.error('[buffer] Timer flush failed:', err);
        });
      }
    }, this.config.flushIntervalMs);
  }

  /**
   * 销毁，清理定时器
   */
  destroy(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
    }
  }

  getStats() {
    return {
      messageCount: this.messages.size,
      sizeBytes: this.sizeBytes,
      utilization: `${((this.messages.size / this.config.maxMessages) * 100).toFixed(1)}%`
    };
  }
}
```

### 4.2 去重逻辑

```typescript
// src/features/group-memory/buffer/dedup.ts

export class DeduplicatieLogic {
  private recentMessageIds: Set<string> = new Set();
  private hashToTime: Map<string, number> = new Map();
  private readonly DEDUP_WINDOW_MS = 60000; // 1分钟内去重

  constructor(private logger: Logger) {
    // 定时清理过期hash
    setInterval(() => this.cleanup(), this.DEDUP_WINDOW_MS);
  }

  isDuplicate(msg: BufferedMessage): boolean {
    // 1. 完全相同messageId（QQ保证）
    if (this.recentMessageIds.has(msg.messageId)) {
      return true;
    }

    // 2. 内容hash去重（防止客户端重发）
    const hash = this.hashMessage(msg);
    const lastTime = this.hashToTime.get(hash);
    
    if (lastTime && Date.now() - lastTime < this.DEDUP_WINDOW_MS) {
      this.logger.debug(`[dedup] Content duplicate: ${msg.messageId}`);
      return true;
    }

    // 不是重复，记录
    this.recentMessageIds.add(msg.messageId);
    this.hashToTime.set(hash, Date.now());
    return false;
  }

  private hashMessage(msg: BufferedMessage): string {
    // 简单hash：发送者 + 内容 + 时间戳(秒级)
    const timeBucket = Math.floor(msg.receivedAt / 1000);
    return `${msg.source.senderId}|${msg.content}|${timeBucket}`;
  }

  private cleanup(): void {
    const cutoff = Date.now() - this.DEDUP_WINDOW_MS;
    for (const [hash, time] of this.hashToTime.entries()) {
      if (time < cutoff) {
        this.hashToTime.delete(hash);
      }
    }
  }
}
```

---

## 5. 事实提取和验证

### 5.1 L1 规则快速筛（MVP版）

```typescript
// src/features/group-memory/facts/extractor.ts

export class FactExtractor {
  private patterns = {
    mention: /@(\S+)/g,              // @提及
    time: /((这)?周[一-日]|今天|明天|下周|下月|\d{1,2}[日号])/,
    promise: /(我|咱们|大家).{0,10}(负责|订|订好|安排|准备|明天).{0,10}(吧|啦|了)/,
    rule: /(每|每次|每周|定期|规定|规则|约定).{0,10}(早上|晚上|周[一-日]|号)\d{0,2}(点|:/,
    forget: /(忘掉|删掉|别记得|清除)(.{0,10})(昵称|画像|信息|记录)/,
    confirm: /(同意|确认|就这样|就这么|决定了|定了).{0,5}(吧|啦|了)/,
  };

  constructor(private logger: Logger) {}

  /**
   * 从消息批次提取候选事实
   */
  extractFacts(batch: BufferedMessage[]): ExtractedFact[] {
    const candidates: ExtractedFact[] = [];

    for (const msg of batch) {
      // 1. 检测关键特征
      const features = this.detectFeatures(msg);
      
      if (features.hasMention || features.hasTime || features.hasPromise) {
        // 2. 生成候选事实
        const facts = this.generateCandidates(msg, features);
        candidates.push(...facts);
      }

      // 3. 检测删除请求
      if (features.hasForget) {
        candidates.push({
          type: 'forget_request',
          messageId: msg.messageId,
          content: msg.content,
          targets: features.forgetTargets,
          source: msg.source,
          confidence: 0.9,
        });
      }
    }

    this.logger.info(`[extractor] Extracted ${candidates.length} candidates from ${batch.length} messages`);
    return candidates;
  }

  private detectFeatures(msg: BufferedMessage) {
    return {
      hasMention: msg.mentions.length > 0 || /@/.test(msg.content),
      hasTime: this.patterns.time.test(msg.content),
      hasPromise: this.patterns.promise.test(msg.content),
      hasRule: this.patterns.rule.test(msg.content),
      hasForget: this.patterns.forget.test(msg.content),
      hasConfirm: this.patterns.confirm.test(msg.content),
      forgetTargets: this.extractForgetTargets(msg.content),
    };
  }

  private generateCandidates(msg: BufferedMessage, features: ReturnType<typeof this.detectFeatures>): ExtractedFact[] {
    const facts: ExtractedFact[] = [];

    // 场景A：承诺（@成员 + 动词"负责|订|安排"）
    if ((features.hasMention || features.hasPromise) && features.hasPromise) {
      facts.push({
        type: 'promise',
        category: 'promise',
        content: msg.content,
        messageId: msg.messageId,
        source: msg.source,
        extractedMentions: msg.mentions,
        confidence: 0.7,
      });
    }

    // 场景B：规则（"每周X点" / "每次"）
    if (features.hasRule) {
      facts.push({
        type: 'rule',
        category: 'group_rule',
        content: msg.content,
        messageId: msg.messageId,
        source: msg.source,
        confidence: 0.6,
      });
    }

    // 场景C：确认（@提及 + 确认词）
    if (features.hasMention && features.hasConfirm) {
      facts.push({
        type: 'confirmed_decision',
        category: 'decision',
        content: msg.content,
        messageId: msg.messageId,
        source: msg.source,
        confidence: 0.8,
      });
    }

    // 场景D：直接自述（本人说"我平时..." / "我通常..."）
    if (this.detectSelfDescription(msg.content)) {
      facts.push({
        type: 'self_description',
        category: 'member_profile',
        content: msg.content,
        messageId: msg.messageId,
        source: msg.source,
        confidence: 0.95, // 自述最可信
      });
    }

    return facts;
  }

  private extractForgetTargets(content: string): string[] {
    const match = content.match(this.patterns.forget);
    if (!match) return [];
    
    // 粗略提取：昵称/画像/信息/记录
    const target = match[3];
    return target ? [target] : [];
  }

  private detectSelfDescription(content: string): boolean {
    // 检测 "我平时..." / "我通常..." / "我一般..." 等
    return /(我|咱|俺).{0,3}(平时|通常|一般|喜欢|喜欢|习惯)./.test(content);
  }
}

export interface ExtractedFact {
  type: string;
  category?: FactCategory;
  content: string;
  messageId: string;
  source: MessageSource;
  extractedMentions?: string[];
  confidence: number;
}
```

### 5.2 事实验证和去重

```typescript
// src/features/group-memory/facts/validator.ts

export class FactValidator {
  constructor(
    private db: Database,
    private logger: Logger
  ) {}

  /**
   * 验证和去重候选事实，返回应提交的Fact对象
   */
  async validateAndDeduplicate(candidates: ExtractedFact[]): Promise<Fact[]> {
    const validated: Fact[] = [];

    for (const candidate of candidates) {
      // 1. 基础验证
      if (!this.validateBasic(candidate)) {
        this.logger.debug(`[validator] Failed basic validation: ${candidate.messageId}`);
        continue;
      }

      // 2. 检查是否已遗忘
      if (await this.isInForgottenList(candidate.source)) {
        this.logger.debug(`[validator] Source in forgotten list: ${candidate.messageId}`);
        continue;
      }

      // 3. 检查重复（同源消息）
      const existing = this.findSimilarFact(candidate);
      if (existing && existing.confidence >= candidate.confidence) {
        this.logger.debug(`[validator] Duplicate with higher confidence: ${candidate.messageId}`);
        continue;
      }

      // 4. 转换为Fact
      const fact = this.candidateToFact(candidate);
      validated.push(fact);
    }

    return validated;
  }

  private validateBasic(candidate: ExtractedFact): boolean {
    // 1. 内容长度检查
    if (!candidate.content || candidate.content.length < 2 || candidate.content.length > 1000) {
      return false;
    }

    // 2. 置信度检查
    if (candidate.confidence < 0.5) {
      return false;
    }

    // 3. 排除规则（隐私、凭据等）
    if (this.containsSensitiveContent(candidate.content)) {
      return false;
    }

    return true;
  }

  private containsSensitiveContent(content: string): boolean {
    // 排除规则
    const patterns = [
      /密码|token|key|secret/i,
      /验证码|captcha/i,
      /身份证|护照|证件/i,
      /\d{3}[-\s]?\d{3}[-\s]?\d{4}/,  // 电话号
      /\d{6,}/,                        // 长数字序列
    ];

    return patterns.some(p => p.test(content));
  }

  private async isInForgottenList(source: MessageSource): Promise<boolean> {
    // 检查是否在forgotten_facts表中
    const stmt = this.db.prepare(`
      SELECT 1 FROM forgotten_facts 
      WHERE sourceMessageId = ? LIMIT 1
    `);
    return !!(stmt.get(source.messageId) as any);
  }

  private findSimilarFact(candidate: ExtractedFact): Fact | null {
    // 按内容hash查找相似事实
    const contentHash = this.hashContent(candidate.content);
    const stmt = this.db.prepare(`
      SELECT * FROM facts 
      WHERE sourceChannelId = ? 
        AND type = ? 
        AND status IN ('staged', 'committed')
      ORDER BY confidence DESC
      LIMIT 1
    `);
    
    const result = stmt.get(candidate.source.channelId, candidate.category) as any;
    return result ? this.rowToFact(result) : null;
  }

  private hashContent(content: string): string {
    // 简单hash
    return content.substring(0, 50).toLowerCase();
  }

  private candidateToFact(candidate: ExtractedFact): Fact {
    const now = Date.now();
    
    // TODO: 从候选提取更多信息（如话题词、时间范围等）
    
    return {
      recordId: generateUuid(),
      ownership: {
        appId: candidate.source.channelId.split(':')[0],
        groupOpenId: candidate.source.channelId,
        memberId: candidate.type === 'member_profile' ? candidate.source.senderId : undefined,
      },
      category: candidate.category || 'decision',
      type: 'semantic', // MVP都当作语义记忆
      status: 'staged',
      fact: candidate.content.substring(0, 200),
      topics: this.extractTopics(candidate.content),
      source: candidate.source,
      confidence: candidate.confidence,
      createdAt: now,
      updatedAt: now,
    };
  }

  private extractTopics(content: string): string[] {
    // 简单提取：中文词汇和关键词
    // MVP版本只做基础分词，后续可用jieba或其他NLP库
    const topics: string[] = [];
    
    // 检测常见话题词
    const topicPatterns: Record<string, string[]> = {
      'food': ['奶茶', '咖啡', '饮品', '点餐', '饭', '吃'],
      'activity': ['聚餐', '聚会', '游戏', '活动', '开会'],
      'time': ['周一', '周二', '周三', '周四', '周五', '周六', '周日', '晚上', '早上'],
    };

    for (const [category, keywords] of Object.entries(topicPatterns)) {
      for (const kw of keywords) {
        if (content.includes(kw)) {
          topics.push(kw);
        }
      }
    }

    return [...new Set(topics)]; // 去重
  }

  private rowToFact(row: any): Fact {
    return {
      recordId: row.recordId,
      ownership: {
        appId: row.appId,
        groupOpenId: row.groupOpenId,
        memberId: row.memberId,
      },
      category: row.category,
      type: row.type,
      status: row.status,
      fact: row.fact,
      detail: row.detail,
      topics: JSON.parse(row.topics || '[]'),
      source: {
        messageId: row.sourceMessageId,
        channelId: row.sourceChannelId,
        senderId: row.sourceSenderId,
        timestamp: row.sourceTimestamp,
        quoteId: row.sourceQuoteId,
      },
      confidence: row.confidence,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }
}
```

---

## 6. 核心API设计

### 6.1 Repository - 事实CRUD

```typescript
// src/features/group-memory/facts/repository.ts

export class FactRepository {
  constructor(private db: Database) {}

  /**
   * 插入新事实
   */
  insert(fact: Fact): void {
    const stmt = this.db.prepare(`
      INSERT INTO facts (
        recordId, appId, groupOpenId, memberId, category, type, status,
        fact, detail, topics, happenedAt, validFrom, validUntil,
        sourceMessageId, sourceChannelId, sourceSenderId, sourceTimestamp,
        sourceQuoteId, confidence, authority, createdAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      fact.recordId,
      fact.ownership.appId,
      fact.ownership.groupOpenId,
      fact.ownership.memberId || null,
      fact.category,
      fact.type,
      fact.status,
      fact.fact,
      fact.detail || null,
      JSON.stringify(fact.topics || []),
      fact.happenedAt || null,
      fact.validFrom || null,
      fact.validUntil || null,
      fact.source.messageId,
      fact.source.channelId,
      fact.source.senderId,
      fact.source.timestamp,
      fact.source.quoteId || null,
      fact.confidence,
      fact.authority || null,
      fact.createdAt,
      fact.updatedAt
    );
  }

  /**
   * 查询群级所有有效记忆（用于对话上下文）
   */
  queryGroupMemories(appId: string, groupOpenId: string, limit: number = 100): Fact[] {
    const stmt = this.db.prepare(`
      SELECT * FROM facts
      WHERE appId = ? AND groupOpenId = ? 
        AND status = 'committed' AND deletedAt IS NULL
        AND (validUntil IS NULL OR validUntil > ?)
      ORDER BY updatedAt DESC
      LIMIT ?
    `);

    const rows = stmt.all(appId, groupOpenId, Date.now(), limit) as any[];
    return rows.map(row => this.rowToFact(row));
  }

  /**
   * 查询成员在群里的画像
   */
  queryMemberProfile(
    appId: string,
    groupOpenId: string,
    memberId: string
  ): Fact[] {
    const stmt = this.db.prepare(`
      SELECT * FROM facts
      WHERE appId = ? AND groupOpenId = ? AND memberId = ?
        AND status = 'committed' AND deletedAt IS NULL
        AND type = 'semantic'
        AND (validUntil IS NULL OR validUntil > ?)
      ORDER BY category, updatedAt DESC
    `);

    const rows = stmt.all(appId, groupOpenId, memberId, Date.now()) as any[];
    return rows.map(row => this.rowToFact(row));
  }

  /**
   * 按主题词查询（用于回答特定问题）
   */
  queryByTopic(
    appId: string,
    groupOpenId: string,
    topics: string[],
    timeWindow?: { from: number; to: number }
  ): Fact[] {
    let sql = `
      SELECT * FROM facts
      WHERE appId = ? AND groupOpenId = ?
        AND status = 'committed' AND deletedAt IS NULL
        AND (validUntil IS NULL OR validUntil > ?)
    `;

    const params: any[] = [appId, groupOpenId, Date.now()];

    // 主题词匹配（简单实现，后续可用FTS）
    if (topics.length > 0) {
      const placeholders = topics.map(() => '?').join(',');
      sql += ` AND (${topics.map(() => "topics LIKE '%' || ? || '%'").join(' OR ')})`;
      params.push(...topics);
    }

    // 时间范围
    if (timeWindow) {
      sql += ` AND happenedAt BETWEEN ? AND ?`;
      params.push(timeWindow.from, timeWindow.to);
    }

    sql += ` ORDER BY happenedAt DESC, updatedAt DESC LIMIT 50`;

    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...params) as any[];
    return rows.map(row => this.rowToFact(row));
  }

  /**
   * 逻辑删除事实（标记为forgotten）
   */
  softDelete(
    appId: string,
    groupOpenId: string,
    recordId: string,
    reason: string
  ): void {
    const now = Date.now();
    
    const db = this.db;
    db.exec('BEGIN TRANSACTION');
    
    try {
      // 1. 标记事实为forgotten
      const stmt1 = db.prepare(`
        UPDATE facts SET deletedAt = ?, status = 'forgotten'
        WHERE recordId = ? AND appId = ? AND groupOpenId = ?
      `);
      stmt1.run(now, recordId, appId, groupOpenId);

      // 2. 添加到forgotten_facts表
      const fact = this.queryById(appId, groupOpenId, recordId);
      if (fact) {
        const stmt2 = db.prepare(`
          INSERT OR REPLACE INTO forgotten_facts
          (appId, groupOpenId, recordId, sourceMessageId, deletedAt, reason)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        stmt2.run(
          appId, groupOpenId, recordId,
          fact.source.messageId, now, reason
        );
      }

      // 3. 记录审计日志
      this.logAudit({
        operation: 'delete',
        targetRecordId: recordId,
        appId,
        groupOpenId,
        details: { reason },
      });

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * 根据ID查询单条事实
   */
  private queryById(
    appId: string,
    groupOpenId: string,
    recordId: string
  ): Fact | null {
    const stmt = this.db.prepare(`
      SELECT * FROM facts
      WHERE appId = ? AND groupOpenId = ? AND recordId = ?
    `);
    const row = stmt.get(appId, groupOpenId, recordId) as any;
    return row ? this.rowToFact(row) : null;
  }

  private rowToFact(row: any): Fact {
    return {
      recordId: row.recordId,
      ownership: {
        appId: row.appId,
        groupOpenId: row.groupOpenId,
        memberId: row.memberId,
      },
      category: row.category,
      type: row.type,
      status: row.status,
      fact: row.fact,
      detail: row.detail,
      topics: JSON.parse(row.topics || '[]'),
      happenedAt: row.happenedAt,
      validFrom: row.validFrom,
      validUntil: row.validUntil,
      source: {
        messageId: row.sourceMessageId,
        channelId: row.sourceChannelId,
        senderId: row.sourceSenderId,
        timestamp: row.sourceTimestamp,
        quoteId: row.sourceQuoteId,
      },
      confidence: row.confidence,
      authority: row.authority,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }

  private logAudit(audit: any): void {
    const stmt = this.db.prepare(`
      INSERT INTO audit_log (auditId, appId, groupOpenId, operation, targetRecordId, timestamp, details)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      generateUuid(),
      audit.appId,
      audit.groupOpenId,
      audit.operation,
      audit.targetRecordId || null,
      Date.now(),
      JSON.stringify(audit.details || {})
    );
  }
}
```

---

## 7. 成员画像生成和同步

### 7.1 Markdown画像生成

```typescript
// src/features/group-memory/portrait/generator.ts

export class PortraitGenerator {
  constructor(
    private repo: FactRepository,
    private logger: Logger
  ) {}

  /**
   * 生成成员在群里的Markdown画像
   */
  generatePortrait(
    appId: string,
    groupOpenId: string,
    memberId: string,
    nickname: string
  ): string {
    // 1. 查询成员所有有效记忆
    const facts = this.repo.queryMemberProfile(appId, groupOpenId, memberId);
    
    if (facts.length === 0) {
      return ''; // 无记忆，不生成文件
    }

    // 2. 分类整理
    const profileSections = this.organizeByCategory(facts);

    // 3. 生成Markdown
    let md = `# ${nickname}\n\n`;
    md += `**群**：${groupOpenId.substring(0, 8)}...  \n`;
    md += `**更新时间**：${new Date().toLocaleString('zh-CN')}\n\n`;

    if (profileSections.preferences.length > 0) {
      md += `## 偏好\n\n`;
      profileSections.preferences.forEach(fact => {
        md += `- ${fact.fact}`;
        if (fact.source.senderNickname) {
          md += ` (本人在 ${new Date(fact.source.timestamp).toLocaleDateString('zh-CN')} 提及)\n`;
        } else {
          md += `\n`;
        }
      });
      md += '\n';
    }

    if (profileSections.roles.length > 0) {
      md += `## 分工\n\n`;
      profileSections.roles.forEach(fact => {
        md += `- ${fact.fact}\n`;
      });
      md += '\n';
    }

    if (profileSections.habits.length > 0) {
      md += `## 习惯\n\n`;
      profileSections.habits.forEach(fact => {
        md += `- ${fact.fact}\n`;
      });
      md += '\n';
    }

    return md;
  }

  private organizeByCategory(facts: Fact[]) {
    const sections: Record<string, Fact[]> = {
      preferences: [],
      roles: [],
      habits: [],
    };

    for (const fact of facts) {
      if (['preference', 'hobby', 'style'].includes(fact.category)) {
        sections.preferences.push(fact);
      } else if (['role', 'responsibility', 'duty'].includes(fact.category)) {
        sections.roles.push(fact);
      } else if (['habit', 'routine', 'pattern'].includes(fact.category)) {
        sections.habits.push(fact);
      }
    }

    return sections;
  }
}
```

### 7.2 文件同步管理

```typescript
// src/features/group-memory/portrait/sync-manager.ts

export interface SyncConfig {
  basePath: string;            // 画像存储基目录
  maxRetries: number;          // 失败重试次数
  retryDelayMs: number;        // 重试延迟
}

export class PortraitSyncManager {
  private syncQueue: Set<string> = new Set();
  private processing: boolean = false;

  constructor(
    private config: SyncConfig,
    private db: Database,
    private generator: PortraitGenerator,
    private logger: Logger
  ) {
    this.startSyncWorker();
  }

  /**
   * 标记成员画像待同步
   */
  markForSync(appId: string, groupOpenId: string, memberId: string): void {
    const key = `${appId}:${groupOpenId}:${memberId}`;
    this.syncQueue.add(key);

    // 更新DB中的同步标记
    const stmt = this.db.prepare(`
      UPDATE portrait_sync
      SET syncStatus = 'pending', version = version + 1
      WHERE appId = ? AND groupOpenId = ? AND memberId = ?
    `);
    stmt.run(appId, groupOpenId, memberId);
  }

  /**
   * 后台同步工作线程
   */
  private startSyncWorker(): void {
    setInterval(async () => {
      if (this.processing || this.syncQueue.size === 0) {
        return;
      }

      this.processing = true;
      try {
        for (const key of this.syncQueue) {
          const [appId, groupOpenId, memberId] = key.split(':');
          await this.syncSinglePortrait(appId, groupOpenId, memberId);
          this.syncQueue.delete(key);
        }
      } catch (err) {
        this.logger.error('[sync] Worker error:', err);
      } finally {
        this.processing = false;
      }
    }, 5000); // 每5秒检查一次
  }

  /**
   * 同步单个成员的画像文件
   */
  private async syncSinglePortrait(
    appId: string,
    groupOpenId: string,
    memberId: string,
    retryCount: number = 0
  ): Promise<void> {
    try {
      // 1. 查询成员昵称和信息
      const syncRow = await this.db.prepare(`
        SELECT * FROM portrait_sync
        WHERE appId = ? AND groupOpenId = ? AND memberId = ?
      `).get(appId, groupOpenId, memberId) as any;

      if (!syncRow) {
        return; // 记录不存在
      }

      // 2. 生成Markdown
      const nickname = '群友'; // TODO: 从数据库查询实际昵称
      const markdown = this.generator.generatePortrait(
        appId, groupOpenId, memberId, nickname
      );

      if (!markdown) {
        // 无内容，删除文件
        await this.deletePortraitFile(appId, groupOpenId, memberId);
        this.markSynced(appId, groupOpenId, memberId);
        return;
      }

      // 3. 写入临时文件
      const filePath = this.getPortraitPath(appId, groupOpenId, memberId);
      const tempPath = `${filePath}.${generateUuid()}.tmp`;

      await fsPromises.writeFile(tempPath, markdown, 'utf-8');

      // 4. 原子替换
      await fsPromises.rename(tempPath, filePath);

      // 5. 标记已同步
      this.markSynced(appId, groupOpenId, memberId);
      this.logger.info(`[sync] Portrait synced: ${appId}/${groupOpenId}/${memberId}`);
    } catch (err) {
      this.logger.error(`[sync] Failed to sync portrait:`, err);

      // 重试逻辑
      if (retryCount < this.config.maxRetries) {
        const delay = this.config.retryDelayMs * Math.pow(2, retryCount);
        setTimeout(() => {
          this.syncSinglePortrait(appId, groupOpenId, memberId, retryCount + 1);
        }, delay);
      } else {
        this.markSyncFailed(appId, groupOpenId, memberId, (err as Error).message);
      }
    }
  }

  private getPortraitPath(appId: string, groupOpenId: string, memberId: string): string {
    // 路径格式：{basePath}/{appId}/{groupOpenId}/{memberId}.md
    const appKey = this.sanitizeKey(appId);
    const groupKey = this.sanitizeKey(groupOpenId);
    const memberKey = this.sanitizeKey(memberId);
    
    return `${this.config.basePath}/${appKey}/${groupKey}/${memberKey}.md`;
  }

  private async deletePortraitFile(appId: string, groupOpenId: string, memberId: string): Promise<void> {
    const filePath = this.getPortraitPath(appId, groupOpenId, memberId);
    try {
      await fsPromises.unlink(filePath);
    } catch (err: any) {
      if (err.code !== 'ENOENT') {
        throw err;
      }
    }
  }

  private markSynced(appId: string, groupOpenId: string, memberId: string): void {
    const stmt = this.db.prepare(`
      UPDATE portrait_sync
      SET syncStatus = 'synced', lastSyncAt = ?
      WHERE appId = ? AND groupOpenId = ? AND memberId = ?
    `);
    stmt.run(Date.now(), appId, groupOpenId, memberId);
  }

  private markSyncFailed(appId: string, groupOpenId: string, memberId: string, error: string): void {
    const stmt = this.db.prepare(`
      UPDATE portrait_sync
      SET syncStatus = 'failed', error = ?, nextRetryAt = ?
      WHERE appId = ? AND groupOpenId = ? AND memberId = ?
    `);
    // 下次重试时间：30分钟后
    const nextRetry = Date.now() + 30 * 60 * 1000;
    stmt.run(error, nextRetry, appId, groupOpenId, memberId);
  }

  private sanitizeKey(key: string): string {
    // 转换为安全的文件名：去掉特殊字符，转小写
    return key.replace(/[^a-z0-9-_]/gi, '_').toLowerCase();
  }
}
```

---

## 8. 记忆召回接口

### 8.1 查询和召回

```typescript
// src/features/group-memory/query/recall.ts

export class MemoryRecall {
  constructor(
    private repo: FactRepository,
    private logger: Logger
  ) {}

  /**
   * 对话前：加载群记忆作为背景上下文
   */
  async loadGroupContext(
    appId: string,
    groupOpenId: string,
    maxItems: number = 10
  ): Promise<string> {
    const facts = this.repo.queryGroupMemories(appId, groupOpenId, maxItems);
    
    if (facts.length === 0) {
      return '';
    }

    // 组织为Markdown格式
    let context = '## 群记忆\n\n';
    
    for (const fact of facts) {
      context += `- **${fact.category}**: ${fact.fact}\n`;
    }

    return context;
  }

  /**
   * 回答特定问题时召回相关记忆
   * 例如："我平时玩什么？" / "上次几点开始？"
   */
  async recallForQuestion(
    appId: string,
    groupOpenId: string,
    memberId: string,
    question: string
  ): Promise<RecallResult> {
    // 1. 解析问题意图和时间范围
    const intent = this.parseQuestionIntent(question);
    
    // 2. 提取查询参数（主题词、时间范围等）
    const queryParams = this.buildQueryParams(question, intent);

    // 3. 执行查询
    const facts = this.repo.queryByTopic(
      appId, groupOpenId,
      queryParams.topics,
      queryParams.timeWindow
    );

    // 4. 筛选相关记忆（前3条）
    const relevant = this.rankByRelevance(facts, question).slice(0, 3);

    return {
      facts: relevant,
      summary: this.formatRecallResult(relevant, intent),
    };
  }

  /**
   * 成员查看自己的完整画像
   */
  async viewOwnProfile(
    appId: string,
    groupOpenId: string,
    memberId: string
  ): Promise<string> {
    const facts = this.repo.queryMemberProfile(appId, groupOpenId, memberId);
    
    if (facts.length === 0) {
      return '你在本群还没有记录。';
    }

    // 按分类展示
    let profile = `## 我的群记忆\n\n`;
    
    const categories: Record<string, string> = {
      'member_profile': '**个人信息**',
      'preference': '**偏好**',
      'role': '**分工**',
      'habit': '**习惯**',
    };

    for (const [category, title] of Object.entries(categories)) {
      const categoryFacts = facts.filter(f => f.category === category);
      if (categoryFacts.length === 0) continue;

      profile += `\n${title}\n\n`;
      categoryFacts.forEach(f => {
        profile += `- ${f.fact}\n`;
      });
    }

    return profile;
  }

  private parseQuestionIntent(question: string): string {
    // 简单的意图识别
    if (/平时|通常|一般|喜欢/.test(question)) {
      return 'semantic'; // 查询长期特性
    }
    if (/上次|那次|之前/.test(question)) {
      return 'episodic'; // 查询特定事件
    }
    return 'general';
  }

  private buildQueryParams(
    question: string,
    intent: string
  ): { topics: string[]; timeWindow?: { from: number; to: number } } {
    // 提取关键词作为主题词
    const topics: string[] = [];

    // 常见主题词匹配
    const topicMap: Record<string, string[]> = {
      '饮食': ['奶茶', '咖啡', '饮品', '点餐'],
      '活动': ['聚餐', '聚会', '游戏', '活动'],
      '时间': ['周一', '周二', '早上', '晚上'],
    };

    for (const keywords of Object.values(topicMap)) {
      for (const kw of keywords) {
        if (question.includes(kw)) {
          topics.push(kw);
        }
      }
    }

    const params: any = { topics };

    // 时间范围
    if (intent === 'episodic') {
      params.timeWindow = {
        from: Date.now() - 30 * 24 * 60 * 60 * 1000, // 过去30天
        to: Date.now(),
      };
    }

    return params;
  }

  private rankByRelevance(facts: Fact[], question: string): Fact[] {
    // 按置信度和更新时间排序
    return facts.sort((a, b) => {
      // 置信度优先
      if (a.confidence !== b.confidence) {
        return b.confidence - a.confidence;
      }
      // 再按更新时间
      return b.updatedAt - a.updatedAt;
    });
  }

  private formatRecallResult(facts: Fact[], intent: string): string {
    if (facts.length === 0) {
      return '';
    }

    let result = '';
    for (const fact of facts) {
      result += `- ${fact.fact}`;
      if (fact.source.senderNickname) {
        result += ` (${fact.source.senderNickname})`;
      }
      result += '\n';
    }

    return result;
  }
}

export interface RecallResult {
  facts: Fact[];
  summary: string;
}
```

---

## 9. 实现检查清单

### 第一阶段（MVP验收）

- [ ] SQLite Schema初始化和迁移框架
- [ ] MessageBuffer实现（容量控制、去重、定时刷新）
- [ ] FactExtractor（L1规则提取）
- [ ] FactValidator（基础验证和去重）
- [ ] FactRepository基础CRUD
- [ ] 验收场景1-3测试通过
  - [ ] 场景1：本周vs平时时间切换
  - [ ] 场景2：成员画像独立性
  - [ ] 场景3：删除请求生效

### 第二阶段（核心功能）

- [ ] PortraitGenerator和SyncManager
- [ ] 遗忘标记表和逻辑删除
- [ ] 审计日志记录
- [ ] MemoryRecall查询和召回
- [ ] 性能索引验证（<100ms P95）
- [ ] 验收场景4-6测试通过
  - [ ] 场景4：混杂消息处理
  - [ ] 场景5：主动插话决策
  - [ ] 场景6：多群隔离

### 第三阶段（增强）

- [ ] L2 LLM精筛集成
- [ ] 权限模型和命令接口
- [ ] FTS全文搜索（可选）
- [ ] 导出和迁移工具

---

## 10. 关键实现决策记录

| 决策 | 结果 | 理由 |
|------|------|------|
| 缓冲淘汰策略 | FIFO + 15min定时 | 平衡响应和吞吐 |
| MVP事实判断 | 规则L1，不用LLM | 降低成本和复杂度 |
| 画像同步 | 异步后台 + 重试 | 不阻塞消息处理 |
| 删除方式 | 逻辑标记 | 便于审计和恢复 |
| 并发控制 | SQLite事务 | 简化实现，够用 |
| 存储 | 单个SQLite | 避免分布式复杂度 |

**下一步：** 基于本规范开始第一阶段开发

