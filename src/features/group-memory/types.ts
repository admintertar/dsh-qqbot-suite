/**
 * 群记忆系统核心数据类型定义
 * 2026-12-05
 */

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

  // 权威确认
  authority?: string;         // 权威确认者OpenID（for 群规则）
  authorityNickname?: string; // 权威确认者昵称

  // 时间戳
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

/** 提取的候选事实 */
export interface ExtractedFact {
  type: string;
  category?: FactCategory;
  content: string;
  messageId: string;
  source: MessageSource;
  extractedMentions?: string[];
  profileKind?: 'nickname' | 'preference' | 'role' | 'habit' | 'other';
  evidenceMessageIds?: string[];
  confidence: number;
}

/** 记忆召回结果 */
export interface RecallResult {
  facts: Fact[];
  summary: string;
}

/** 缓冲配置 */
export interface BufferConfig {
  maxMessages: number;        // 最大消息数（默认10,000）
  maxBytes: number;           // 最大字节数（默认50MB）
  flushIntervalMs: number;    // 定时刷新间隔（默认15分钟）
  ttlMs: number;              // 单条消息过期时间（默认30分钟）
}

/** 同步配置 */
export interface SyncConfig {
  basePath: string;            // 画像存储基目录
  maxRetries: number;          // 失败重试次数
  retryDelayMs: number;        // 重试延迟
}
