/**
 * SQLite数据库连接和事务处理
 */

import Database from 'better-sqlite3';
import { createRequire } from 'module';
import path from 'path';
import { SCHEMA_VERSION, SCHEMA_SQL, migrations } from './schema';

const logger = console; // TODO: 使用实际的logger

export class DatabaseManager {
  private db: Database.Database | null = null;
  private dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  /**
   * 初始化数据库连接
   */
  async initialize(): Promise<Database.Database> {
    try {
      this.db = new Database(this.dbPath);

      // 启用外键和WAL模式
      this.db.pragma('foreign_keys = ON');
      this.db.pragma('journal_mode = WAL');

      // 检查schema版本
      const currentVersion = this.getSchemaVersion();

      if (currentVersion === 0) {
        // 首次初始化，执行完整schema
        this.db.exec(SCHEMA_SQL);
        this.setSchemaVersion(SCHEMA_VERSION);
        logger.info('[group-memory:db] Database initialized at', this.dbPath);
      } else if (currentVersion < SCHEMA_VERSION) {
        // 执行迁移
        await this.runMigrations(currentVersion, SCHEMA_VERSION);
      }

      return this.db;
    } catch (err) {
      logger.error('[group-memory:db] Initialization failed:', err);
      // 确保初始化失败时关闭数据库连接
      if (this.db) {
        this.db.close();
        this.db = null;
      }
      throw err;
    }
  }

  /**
   * 获取数据库连接
   */
  getDb(): Database.Database {
    if (!this.db) {
      throw new Error('Database not initialized. Call initialize() first.');
    }
    return this.db;
  }

  /**
   * 执行事务
   */
  transaction<T>(callback: (db: Database.Database) => T): T {
    if (!this.db) {
      throw new Error('Database not initialized');
    }

    const transaction = this.db.transaction(callback);
    return transaction(this.db);
  }

  /**
   * 执行异步事务
   */
  async asyncTransaction<T>(
    callback: (db: Database.Database) => Promise<T>
  ): Promise<T> {
    if (!this.db) {
      throw new Error('Database not initialized');
    }

    this.db.exec('BEGIN TRANSACTION');
    try {
      const result = await callback(this.db);
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * 关闭数据库连接
   */
  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
      logger.info('[group-memory:db] Database closed');
    }
  }

  /**
   * 获取schema版本
   */
  private getSchemaVersion(): number {
    if (!this.db) return 0;

    try {
      // better-sqlite3 使用 pragma user_version
      const result = this.db.prepare('PRAGMA user_version').get() as any;
      return result?.user_version || 0;
    } catch {
      return 0;
    }
  }

  /**
   * 设置schema版本
   */
  private setSchemaVersion(version: number): void {
    if (!this.db) return;
    this.db.exec(`PRAGMA user_version = ${version}`);
  }

  /**
   * 执行数据库迁移
   */
  private async runMigrations(from: number, to: number): Promise<void> {
    if (!this.db) return;

    logger.info(
      `[group-memory:db] Running migrations from v${from} to v${to}`
    );

    for (let v = from + 1; v <= to; v++) {
      if (migrations[v]) {
        logger.info(`[group-memory:db] Applying migration v${v}`);
        const migration = migrations[v];

        // 支持同步和异步迁移
        const result = migration(this.db);
        if (result instanceof Promise) {
          await result;
        }
      }
    }

    this.setSchemaVersion(to);
  }

  /**
   * 检查数据库健康状态
   */
  async health(): Promise<boolean> {
    if (!this.db) return false;

    try {
      const result = this.db.prepare('SELECT 1').get();
      return !!result;
    } catch {
      return false;
    }
  }

  /**
   * 获取数据库统计信息
   */
  getStats(): { tables: Record<string, number> } {
    if (!this.db) {
      return { tables: {} };
    }

    const tables: Record<string, number> = {};

    const tableList = [
      'facts',
      'forgotten_facts',
      'portrait_sync',
      'audit_log',
      'metrics',
    ];

    for (const table of tableList) {
      try {
        const result = this.db
          .prepare(`SELECT COUNT(*) as count FROM ${table}`)
          .get() as any;
        tables[table] = result?.count || 0;
      } catch {
        tables[table] = 0;
      }
    }

    return { tables };
  }
}
