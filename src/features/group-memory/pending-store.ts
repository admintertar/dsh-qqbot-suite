import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './db/sqlite.ts';
import { nicknameStatement } from './facts/extractor.ts';
import type { BufferedMessage, ExtractedFact } from './types.ts';

interface PendingLimits {
  maxMessages: number;
  maxBytes: number;
}

type GroundedCandidate = ExtractedFact & {
  evidenceMessageIds?: readonly string[];
  profileKind?: string;
};

const NICKNAME = 1;
const OTHER_PROFILE = 2;

/** Durable raw-message queue and body-free source receipts for one bot account. */
export class MemoryPendingStore {
  constructor(private db: DatabaseSync, private appId: string, private limits: PendingLimits) {}

  enqueue(msg: BufferedMessage): boolean {
    return transaction(this.db, () => {
      const group = msg.source.channelId;
      if (this.db.prepare('SELECT 1 FROM memory_receipts WHERE appId=? AND groupOpenId=? AND messageId=?')
        .get(this.appId, group, msg.messageId)) return false;
      const payload = JSON.stringify(msg);
      const bytes = Buffer.byteLength(payload);
      const stats = this.getStats();
      if (stats.messageCount >= this.limits.maxMessages || stats.sizeBytes + bytes > this.limits.maxBytes) return false;
      this.db.prepare(`INSERT INTO memory_receipts(appId,groupOpenId,messageId,senderId,sourceTimestamp)
        VALUES(?,?,?,?,?)`).run(this.appId, group, msg.messageId, msg.source.senderId, msg.source.timestamp);
      this.db.prepare(`INSERT INTO memory_pending(appId,groupOpenId,messageId,payload,byteSize,queuedAt)
        VALUES(?,?,?,?,?,?)`).run(this.appId, group, msg.messageId, payload, bytes, msg.receivedAt);
      return true;
    });
  }

  groups(): string[] {
    return this.db.prepare(`SELECT groupOpenId FROM memory_pending WHERE appId=?
      GROUP BY groupOpenId ORDER BY MIN(queuedAt),groupOpenId`).all(this.appId)
      .map(row => String(row.groupOpenId));
  }

  batch(group: string, limit = 40, maxChars = 24_000): BufferedMessage[] {
    if (limit < 1 || maxChars < 1) return [];
    const rows = this.db.prepare(`SELECT p.payload FROM memory_pending p
      JOIN memory_receipts r ON r.appId=p.appId AND r.groupOpenId=p.groupOpenId AND r.messageId=p.messageId
      WHERE p.appId=? AND p.groupOpenId=? ORDER BY p.queuedAt,r.receiptId LIMIT ?`)
      .all(this.appId, group, Math.floor(limit));
    const messages: BufferedMessage[] = [];
    let chars = 0;
    for (const row of rows) {
      const message = JSON.parse(String(row.payload)) as BufferedMessage;
      if (messages.length && chars + message.content.length > maxChars) break;
      // Keep one oversized message intact so the queue can make progress without truncating evidence.
      messages.push(message);
      chars += message.content.length;
      if (chars >= maxChars) break;
    }
    return messages;
  }

  acknowledge(batch: readonly BufferedMessage[]): void {
    transaction(this.db, () => {
      const complete = this.db.prepare('UPDATE memory_receipts SET processed=1 WHERE appId=? AND groupOpenId=? AND messageId=?');
      const remove = this.db.prepare('DELETE FROM memory_pending WHERE appId=? AND groupOpenId=? AND messageId=?');
      for (const message of batch) {
        const group = message.source.channelId;
        complete.run(this.appId, group, message.messageId);
        remove.run(this.appId, group, message.messageId);
      }
    });
  }

  forget(group: string, member: string, target: string): void {
    const mask = target === '昵称' ? NICKNAME : ['偏好', '喜好'].includes(target) ? OTHER_PROFILE : NICKNAME | OTHER_PROFILE;
    this.db.prepare(`UPDATE memory_receipts SET forgottenScope=forgottenScope | ?
      WHERE appId=? AND groupOpenId=? AND senderId=?`).run(mask, this.appId, group, member);
  }

  isForgotten(candidate: GroundedCandidate): boolean {
    if (candidate.category !== 'member_profile' && candidate.type !== 'self_description') return false;
    const nickname = candidate.profileKind === 'nickname' || candidate.type === 'nickname'
      || nicknameStatement.test(candidate.content);
    const mask = nickname ? NICKNAME : OTHER_PROFILE;
    const sourceIds = new Set([candidate.messageId, candidate.source.messageId, ...(candidate.evidenceMessageIds ?? [])]);
    const read = this.db.prepare(`SELECT forgottenScope FROM memory_receipts
      WHERE appId=? AND groupOpenId=? AND messageId=?`);
    for (const messageId of sourceIds) {
      const row = read.get(this.appId, candidate.source.channelId, messageId);
      if (row && (Number(row.forgottenScope) & mask)) return true;
    }
    return false;
  }

  getStats(): { messageCount: number; sizeBytes: number } {
    const row = this.db.prepare('SELECT COUNT(*) AS messageCount,COALESCE(SUM(byteSize),0) AS sizeBytes FROM memory_pending WHERE appId=?')
      .get(this.appId);
    return { messageCount: Number(row?.messageCount ?? 0), sizeBytes: Number(row?.sizeBytes ?? 0) };
  }

  groupMessageCount(group: string): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM memory_pending WHERE appId=? AND groupOpenId=?')
      .get(this.appId, group)?.n ?? 0);
  }
}
