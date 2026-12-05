/**
 * SQLite Schema定义和数据库初始化
 */

export const SCHEMA_VERSION = 1;

export const SCHEMA_SQL = `
-- 核心事实表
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

  UNIQUE(appId, groupOpenId, recordId)
);

CREATE INDEX IF NOT EXISTS idx_facts_app_group
  ON facts(appId, groupOpenId);

CREATE INDEX IF NOT EXISTS idx_facts_app_group_member
  ON facts(appId, groupOpenId, memberId);

CREATE INDEX IF NOT EXISTS idx_facts_app_group_category
  ON facts(appId, groupOpenId, category, updatedAt DESC);

CREATE INDEX IF NOT EXISTS idx_facts_app_group_member_type
  ON facts(appId, groupOpenId, memberId, type);

CREATE INDEX IF NOT EXISTS idx_facts_source_message
  ON facts(sourceMessageId);

CREATE INDEX IF NOT EXISTS idx_facts_status_updated
  ON facts(appId, groupOpenId, status, updatedAt DESC);

CREATE INDEX IF NOT EXISTS idx_facts_valid
  ON facts(appId, groupOpenId, validFrom, validUntil)
  WHERE status = 'committed' AND deletedAt IS NULL;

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

  PRIMARY KEY (appId, groupOpenId, memberId)
);

CREATE INDEX IF NOT EXISTS idx_portrait_pending_sync
  ON portrait_sync(syncStatus, nextRetryAt);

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
  details TEXT                -- JSON：{before, after, reason}
);

CREATE INDEX IF NOT EXISTS idx_audit_app_group
  ON audit_log(appId, groupOpenId);

CREATE INDEX IF NOT EXISTS idx_audit_target
  ON audit_log(appId, groupOpenId, targetRecordId);

-- 性能指标表（可选，用于监控）
CREATE TABLE IF NOT EXISTS metrics (
  timestamp INTEGER NOT NULL,
  metric_type TEXT NOT NULL,  -- 'buffer_size' | 'query_latency' | 'batch_duration'
  value REAL NOT NULL,
  metadata TEXT                -- JSON
);

CREATE INDEX IF NOT EXISTS idx_metrics_type_time
  ON metrics(metric_type, timestamp DESC);
`;

/**
 * 迁移函数接口（未来用）
 */
export type MigrationFn = (db: any) => void | Promise<void>;

export const migrations: Record<number, MigrationFn> = {
  // v2以后的迁移写在这里
};
