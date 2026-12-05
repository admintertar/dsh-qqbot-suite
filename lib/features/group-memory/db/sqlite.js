import { createRequire } from 'node:module';
import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema.js";
import { factKey } from "../utils.js";
const transactions = new WeakSet();
export function transaction(db, operation) {
    if (transactions.has(db))
        return operation();
    db.exec('BEGIN IMMEDIATE');
    transactions.add(db);
    try {
        const result = operation();
        db.exec('COMMIT');
        return result;
    }
    catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
    finally {
        transactions.delete(db);
    }
}
export class DatabaseManager {
    dbPath;
    db;
    constructor(dbPath) {
        this.dbPath = dbPath;
    }
    initialize() {
        // Load only when memory is enabled; older Node hosts can still run the QQ gateway.
        const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
        const db = new DatabaseSync(this.dbPath);
        try {
            db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON');
            transaction(db, () => {
                const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
                if (version > SCHEMA_VERSION)
                    throw new Error('群记忆数据库版本过高');
                db.exec(SCHEMA_SQL);
                if (version === 1) {
                    // v1 tombstones cover whole messages. Recover fact-level markers before erasing their text.
                    const mark = db.prepare('INSERT OR IGNORE INTO forgotten_items VALUES (?,?,?,?)');
                    for (const row of db.prepare("SELECT * FROM facts WHERE status='forgotten' OR deletedAt IS NOT NULL").all()) {
                        mark.run(row.appId, row.groupOpenId, row.sourceMessageId, factKey(String(row.category), String(row.detail || row.fact)));
                    }
                    db.exec("DELETE FROM facts WHERE deletedAt IS NOT NULL OR status='forgotten'; DROP TABLE IF EXISTS forgotten_facts");
                }
                db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
            });
            this.db = db;
            return db;
        }
        catch (error) {
            db.close();
            throw error;
        }
    }
    getDb() {
        if (!this.db)
            throw new Error('Group memory database is closed');
        return this.db;
    }
    close() { this.db?.close(); this.db = undefined; }
}
//# sourceMappingURL=sqlite.js.map