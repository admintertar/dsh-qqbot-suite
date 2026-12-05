/**
 * 事实Repository - CRUD操作
 */

import Database from 'better-sqlite3';
import { Fact, MemoryOwnership, FactCategory, MemoryType } from '../types';
import { generateUuid } from '../utils';

export class FactRepository {
  constructor(private db: Database.Database, private logger?: any) {}

  /**
   * 插入新事实
   */
  insert(fact: Fact): void {
    const stmt = this.db.prepare(`
      INSERT INTO facts (
        recordId, appId, groupOpenId, memberId, category, type, status,
        fact, detail, topics, happenedAt, validFrom, validUntil,
        sourceMessageId, sourceChannelId, sourceSenderId, sourceTimestamp,
        sourceQuoteId, confidence, authority, authorityNickname, createdAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      fact.authorityNickname || null,
      fact.createdAt,
      fact.updatedAt
    );

    this.logger?.debug(`[repo] Inserted fact: ${fact.recordId}`);
  }

  /**
   * 批量插入事实
   */
  insertBatch(facts: Fact[]): void {
    const insert = this.db.transaction((facts: Fact[]) => {
      for (const fact of facts) {
        this.insert(fact);
      }
    });

    insert(facts);
    this.logger?.info(`[repo] Inserted batch of ${facts.length} facts`);
  }

  /**
   * 查询群级所有有效记忆
   */
  queryGroupMemories(
    appId: string,
    groupOpenId: string,
    limit: number = 100
  ): Fact[] {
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
   * 查询成员在群里的画像（所有类别）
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
   * 按主题词查询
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
      const topicConditions = topics
        .map(() => "topics LIKE '%' || ? || '%'")
        .join(' OR ');
      sql += ` AND (${topicConditions})`;
      params.push(...topics);
    }

    // 时间范围
    if (timeWindow) {
      sql += ` AND (happenedAt BETWEEN ? AND ? OR happenedAt IS NULL)`;
      params.push(timeWindow.from, timeWindow.to);
    }

    sql += ` ORDER BY happenedAt DESC, updatedAt DESC LIMIT 50`;

    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...params) as any[];
    return rows.map(row => this.rowToFact(row));
  }

  /**
   * 按ID查询单条事实
   */
  queryById(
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

  /**
   * 更新事实状态
   */
  updateStatus(
    appId: string,
    groupOpenId: string,
    recordId: string,
    status: string
  ): void {
    const stmt = this.db.prepare(`
      UPDATE facts
      SET status = ?, updatedAt = ?
      WHERE appId = ? AND groupOpenId = ? AND recordId = ?
    `);

    stmt.run(status, Date.now(), appId, groupOpenId, recordId);
    this.logger?.debug(`[repo] Updated status for ${recordId} to ${status}`);
  }

  /**
   * 逻辑删除事实
   */
  softDelete(
    appId: string,
    groupOpenId: string,
    recordId: string,
    reason: string
  ): void {
    const now = Date.now();

    const transaction = this.db.transaction(() => {
      // 1. 标记事实为forgotten
      const stmt1 = this.db.prepare(`
        UPDATE facts
        SET deletedAt = ?, status = 'forgotten'
        WHERE recordId = ? AND appId = ? AND groupOpenId = ?
      `);
      stmt1.run(now, recordId, appId, groupOpenId);

      // 2. 获取事实信息
      const fact = this.queryById(appId, groupOpenId, recordId);
      if (fact) {
        // 3. 添加到forgotten_facts表
        const stmt2 = this.db.prepare(`
          INSERT OR REPLACE INTO forgotten_facts
          (appId, groupOpenId, recordId, sourceMessageId, deletedAt, reason)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        stmt2.run(
          appId,
          groupOpenId,
          recordId,
          fact.source.messageId,
          now,
          reason
        );
      }

      // 4. 记录审计日志
      this.logAudit({
        operation: 'delete',
        targetRecordId: recordId,
        appId,
        groupOpenId,
        details: { reason },
      });
    });

    transaction();
    this.logger?.info(`[repo] Soft deleted ${recordId} with reason: ${reason}`);
  }

  /**
   * 获取统计信息
   */
  getStats(appId: string, groupOpenId: string) {
    const committedStmt = this.db.prepare(`
      SELECT COUNT(*) as count FROM facts
      WHERE appId = ? AND groupOpenId = ? AND status = 'committed'
    `);
    const committed = (committedStmt.get(appId, groupOpenId) as any)?.count || 0;

    const stagedStmt = this.db.prepare(`
      SELECT COUNT(*) as count FROM facts
      WHERE appId = ? AND groupOpenId = ? AND status = 'staged'
    `);
    const staged = (stagedStmt.get(appId, groupOpenId) as any)?.count || 0;

    const forgottenStmt = this.db.prepare(`
      SELECT COUNT(*) as count FROM facts
      WHERE appId = ? AND groupOpenId = ? AND status = 'forgotten'
    `);
    const forgotten = (forgottenStmt.get(appId, groupOpenId) as any)?.count || 0;

    return {
      committed,
      staged,
      forgotten,
      total: committed + staged + forgotten,
    };
  }

  /**
   * 数据库行转Fact
   */
  private rowToFact(row: any): Fact {
    return {
      recordId: row.recordId,
      ownership: {
        appId: row.appId,
        groupOpenId: row.groupOpenId,
        memberId: row.memberId,
      },
      category: row.category as FactCategory,
      type: row.type as MemoryType,
      status: row.status as any,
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
      authorityNickname: row.authorityNickname,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
    };
  }

  /**
   * 记录审计日志
   */
  private logAudit(audit: {
    operation: string;
    targetRecordId: string;
    appId: string;
    groupOpenId: string;
    details?: any;
  }): void {
    const stmt = this.db.prepare(`
      INSERT INTO audit_log (auditId, appId, groupOpenId, operation, targetRecordId, timestamp, details)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      generateUuid(),
      audit.appId,
      audit.groupOpenId,
      audit.operation,
      audit.targetRecordId,
      Date.now(),
      JSON.stringify(audit.details || {})
    );
  }
}
