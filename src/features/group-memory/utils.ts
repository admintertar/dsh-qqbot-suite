/**
 * 工具函数
 */

import { createHash, randomUUID } from 'node:crypto';

export function factKey(category: string, content: string): string {
  return createHash('sha256').update(JSON.stringify([category, content])).digest('hex');
}

/**
 * 生成UUID
 */
export function generateUuid(): string {
  return randomUUID();
}

/**
 * 计算内容哈希（用于去重）
 */
export function hashContent(content: string, timeBucket?: number): string {
  // 简单hash：内容前缀 + 时间桶
  const prefix = content.substring(0, 50).toLowerCase();
  if (timeBucket !== undefined) {
    return `${prefix}|${timeBucket}`;
  }
  return prefix;
}

/**
 * 计算消息哈希（用于去重）
 */
export function hashMessage(
  senderId: string,
  content: string,
  timestamp: number
): string {
  // 时间分组到秒级
  const timeBucket = Math.floor(timestamp / 1000);
  return createHash('sha256').update(JSON.stringify([senderId, content, timeBucket])).digest('hex');
}

/**
 * 计算JSON序列化大小（字节）
 */
export function getJsonSize(obj: any): number {
  return Buffer.byteLength(JSON.stringify(obj));
}

/**
 * 验证OpenID格式（简单检查）
 */
export function isValidOpenId(openId: string): boolean {
  // OpenID通常是UUID或数字字符串
  return /^[a-zA-Z0-9_-]+$/.test(openId) && openId.length > 0;
}

/**
 * 计算置信度（基于消息特征）
 */
export function calculateConfidence(features: {
  isSelfDescription?: boolean;
  hasDirectMention?: boolean;
  hasConfirmation?: boolean;
  hasMultipleSources?: boolean;
}): number {
  let confidence = 0.5; // 基础置信度

  if (features.isSelfDescription) {
    confidence = 0.95; // 自述最可信
  } else if (features.hasConfirmation) {
    confidence = 0.8; // 确认的决定较可信
  } else if (features.hasDirectMention) {
    confidence = 0.7; // 直接提及
  }

  // 多来源可提高置信度
  if (features.hasMultipleSources) {
    confidence = Math.min(0.95, confidence + 0.1);
  }

  return confidence;
}

/**
 * 提取中文和ASCII词汇（简单分词）
 */
export function extractWords(text: string): string[] {
  const words: string[] = [];

  // 中文词
  const chineseMatch = text.match(/[一-龥]+/g);
  if (chineseMatch) {
    words.push(...chineseMatch);
  }

  // ASCII单词
  const englishMatch = text.match(/[a-zA-Z]+/g);
  if (englishMatch) {
    words.push(...englishMatch);
  }

  return words;
}

/**
 * 检测敏感内容（简单规则）
 */
export function containsSensitiveContent(content: string): boolean {
  const patterns = [
    /密码|token|key|secret|(?:sk|ark)-[a-z0-9_-]{8,}|我家住|家庭住址/i,
    /验证码|captcha/i,
    /身份证|护照|证件/i,
    /\d{3}[-\s]?\d{3}[-\s]?\d{4}/,  // 电话号
    /\d{11,}/,                       // 长数字序列（身份证等）
  ];

  return patterns.some(p => p.test(content));
}

/**
 * 格式化时间戳为可读字符串
 */
export function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN');
}

/**
 * 计算时间差（人类可读）
 */
export function getTimeDiff(timestamp: number): string {
  const now = Date.now();
  const diff = now - timestamp;

  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (seconds < 60) {
    return '刚刚';
  } else if (minutes < 60) {
    return `${minutes}分钟前`;
  } else if (hours < 24) {
    return `${hours}小时前`;
  } else if (days < 7) {
    return `${days}天前`;
  } else {
    return formatTime(timestamp);
  }
}

/**
 * 安全的文件名转换
 */
export function sanitizeFilename(name: string): string {
  // 去掉特殊字符，转小写
  return name.replace(/[^a-z0-9-_]/gi, '_').toLowerCase();
}

/**
 * 延迟函数（Promise）
 */
export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 计算指数退避延迟
 */
export function exponentialBackoff(
  baseDelayMs: number,
  retryCount: number,
  maxDelayMs?: number
): number {
  const delay = baseDelayMs * Math.pow(2, retryCount);
  if (maxDelayMs) {
    return Math.min(delay, maxDelayMs);
  }
  return delay;
}
