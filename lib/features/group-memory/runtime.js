import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as yieldToGateway } from 'node:timers/promises';
import { atomicWrite } from "../../shared/atomic-file.js";
import { PLUGIN_HOME } from "../../shared/dirs.js";
import { DatabaseManager, transaction } from "./db/sqlite.js";
import { forgetTarget, nicknameStatement } from "./facts/extractor.js";
import { FactRepository } from "./facts/repository.js";
import { FactValidator } from "./facts/validator.js";
import { MemoryPendingStore } from "./pending-store.js";
import { containsSensitiveContent } from "./utils.js";
import { memoryPathKey, groupPortraitDirectory } from "./portrait-path.js";
import { qqSessionName } from "../../session/session-title.js";
function traceKey(id) { return createHash('sha256').update(id).digest('hex').slice(0, 12); }
/** One account per gateway; the buffer retains group identity for every message. */
export class GroupMemory {
    config;
    logger;
    directory;
    dependencies;
    manager;
    repo;
    validator;
    pending;
    abort = new AbortController();
    extraction;
    closed = false;
    portraitRetry;
    groupNames = new Map();
    constructor(config, logger, directory = PLUGIN_HOME, dependencies) {
        this.config = config;
        this.logger = logger;
        this.directory = directory;
        this.dependencies = dependencies;
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        this.manager = new DatabaseManager(join(directory, 'group-memory.sqlite'));
        const db = this.manager.initialize();
        this.repo = new FactRepository(db);
        this.validator = new FactValidator(db);
        this.pending = new MemoryPendingStore(db, config.appId, { maxMessages: 100_000, maxBytes: config.groupMemory.maxBytes });
        this.syncPortraits();
        this.logger.info(`[group-memory] started app=${traceKey(config.appId)} database=${join(directory, 'group-memory.sqlite')}`);
    }
    /** Runs independently of QQ turns. Failed groups retain their durable input for the next interval. */
    flush() {
        if (this.closed)
            return Promise.resolve();
        if (this.extraction)
            return this.extraction;
        this.extraction = this.extractPending().finally(() => { this.extraction = undefined; });
        return this.extraction;
    }
    async extractPending() {
        if (!this.dependencies)
            throw new Error('群记忆模型提取器不可用');
        const failed = new Set();
        let firstPass = true;
        do {
            for (const group of this.pending.groups()) {
                if (failed.has(group))
                    continue;
                if (!firstPass && this.pending.groupMessageCount(group) < this.config.groupMemory.maxMessages)
                    continue;
                try {
                    // A normal run takes one batch per group, then drains threshold-sized backlogs.
                    const batch = this.pending.batch(group, 40, 24_000);
                    if (!batch.length || this.closed)
                        continue;
                    const inherited = this.dependencies.route(group);
                    const route = this.config.groupMemory.extractionModel
                        ? { provider: this.config.groupMemory.extractionProvider || inherited.provider, model: this.config.groupMemory.extractionModel }
                        : inherited;
                    const started = Date.now();
                    const candidates = await this.dependencies.extractor.extract(batch, route, this.abort.signal);
                    if (this.closed)
                        return;
                    let stored = 0;
                    const ids = new Set(batch.map(message => message.messageId));
                    transaction(this.manager.getDb(), () => {
                        for (const candidate of candidates) {
                            if (!ids.has(candidate.messageId) || candidate.source.channelId !== group
                                || this.pending.isForgotten(candidate))
                                continue;
                            stored += this.persistCandidates([candidate], group);
                        }
                        this.pending.acknowledge(batch);
                    });
                    this.syncPortraits();
                    this.logger.info(`[group-memory] batch complete group=${traceKey(group)} messages=${batch.length} facts=${stored} provider=${route.provider} model=${route.model} elapsedMs=${Date.now() - started}`);
                }
                catch (error) {
                    if (this.closed)
                        return;
                    this.logger.warn(`[group-memory] extraction retained for retry group=${traceKey(group)}: ${error instanceof Error ? error.message : String(error)}`);
                    failed.add(group);
                    continue;
                }
                await yieldToGateway();
            }
            firstPass = false;
            if (this.closed)
                break;
            // A failed group is retried on the next Schedule occurrence, never in a tight loop.
            const remaining = this.pending.groups().filter(group => !failed.has(group)
                && this.pending.groupMessageCount(group) >= this.config.groupMemory.maxMessages);
            if (!remaining.length)
                break;
        } while (!this.closed);
    }
    async observe(ctx) {
        const msg = ctx.message;
        if (this.closed || msg.kind !== 'group' || !msg.groupOpenid || msg.senderIsBot || !msg.senderId || !msg.messageId)
            return;
        let groupName = this.groupNames.get(msg.groupOpenid);
        const raw = msg.raw;
        if (!groupName || (typeof raw?.group_name === 'string' && raw.group_name.trim())) {
            groupName = qqSessionName(ctx, 'group', msg.groupOpenid)();
            this.groupNames.set(msg.groupOpenid, groupName);
        }
        const name = await groupName;
        if (this.closed)
            return;
        mkdirSync(groupPortraitDirectory(this.directory, this.config.appId, msg.groupOpenid, name === `QQ 群 ${msg.groupOpenid}` ? undefined : name), { recursive: true, mode: 0o700 });
        const content = msg.content.replace(/<@!?[^>]+>/g, '').trim();
        const group = traceKey(msg.groupOpenid);
        if (!content || content.startsWith('/') || containsSensitiveContent(content)) {
            this.logger.debug(`[group-memory] inbound skipped group=${group} reason=${!content ? 'empty' : content.startsWith('/') ? 'command' : 'sensitive-filter'}`);
            return;
        }
        const source = { channelId: msg.groupOpenid, messageId: msg.messageId, senderId: msg.senderId, senderNickname: msg.senderName,
            timestamp: Date.parse(msg.timestamp) || ctx.receivedAt };
        const message = { messageId: msg.messageId, source, content, mentions: [], receivedAt: ctx.receivedAt,
            expiresAt: ctx.receivedAt + this.config.groupMemory.flushIntervalMs * 2 };
        if (forgetTarget(content)) {
            this.forget(message);
            this.syncPortraits();
            ctx.state.groupMemoryContext = `插件已执行当前成员 ${msg.senderId} 的遗忘请求，匹配的已保存画像事实和画像文件已同步删除。后续回答遵循此次遗忘请求。`;
            this.logger.info(`[group-memory] forget request processed group=${group} member=${traceKey(msg.senderId)} message=${traceKey(msg.messageId)}`);
            return;
        }
        const added = this.pending.enqueue(message);
        this.logger.debug(`[group-memory] inbound ${added ? 'buffered' : 'dropped'} group=${group} member=${traceKey(msg.senderId)} message=${traceKey(msg.messageId)}${added ? '' : ' reason=duplicate-or-capacity'}`);
        if (added && this.pending.groupMessageCount(msg.groupOpenid) >= this.config.groupMemory.maxMessages) {
            void this.dependencies?.requestRun?.().catch(error => this.logger.warn(`[group-memory] threshold schedule request failed: ${String(error)}`));
        }
    }
    forget(msg) {
        const app = this.config.appId;
        const { channelId: group, senderId: member } = msg.source;
        const db = this.manager.getDb();
        const target = forgetTarget(msg.content);
        if (target) {
            let deleted = 0;
            transaction(db, () => {
                const receipt = db.prepare('INSERT OR IGNORE INTO forget_requests VALUES(?,?,?)').run(app, group, msg.messageId);
                if (!receipt.changes)
                    return;
                this.pending.forget(group, member, target);
                for (const fact of this.repo.queryMemberProfile(app, group, member)) {
                    const nickname = nicknameStatement.test(fact.fact);
                    if ((target === '昵称' && !nickname) || (['偏好', '喜好'].includes(target) && nickname))
                        continue;
                    this.repo.softDelete(app, group, fact.recordId, 'user_request');
                    deleted++;
                }
            });
            this.logger.info(`[group-memory] facts forgotten group=${traceKey(group)} member=${traceKey(member)} count=${deleted}`);
            return;
        }
    }
    persistCandidates(candidates, group) {
        const app = this.config.appId;
        const db = this.manager.getDb();
        let inserted = 0;
        let unauthorizedRules = 0;
        transaction(db, () => {
            for (const fact of this.validator.validateAndDeduplicate(candidates, app, group)) {
                const member = fact.source.senderId;
                if (fact.category === 'group_rule' && !this.config.gate.files.adminOpenids.includes(member)) {
                    unauthorizedRules++;
                    continue;
                }
                const duplicate = db.prepare("SELECT 1 FROM facts WHERE appId=? AND groupOpenId=? AND category=? AND COALESCE(memberId,'')=? AND COALESCE(detail,fact)=? AND status='committed' AND deletedAt IS NULL").get(app, group, fact.category, fact.ownership.memberId || '', fact.detail || fact.fact);
                if (duplicate)
                    continue;
                fact.status = 'committed';
                if (fact.category === 'member_profile' && nicknameStatement.test(fact.fact)) {
                    for (const previous of this.repo.queryMemberProfile(app, group, member)) {
                        if (nicknameStatement.test(previous.fact))
                            this.repo.softDelete(app, group, previous.recordId, 'superseded');
                    }
                }
                this.repo.insert(fact);
                inserted++;
                if (fact.category === 'member_profile')
                    this.repo.markPortrait(app, group, member);
            }
        });
        this.logger.debug(`[group-memory] extraction group=${traceKey(group)} candidates=${candidates.length} inserted=${inserted} unauthorizedRules=${unauthorizedRules}`);
        return inserted;
    }
    syncPortraits() {
        const db = this.manager.getDb();
        const app = this.config.appId;
        try {
            for (const row of db.prepare("SELECT groupOpenId,memberId FROM portrait_sync WHERE appId=? AND syncStatus='pending'").all(app)) {
                const group = String(row.groupOpenId), member = String(row.memberId);
                transaction(db, () => {
                    const file = join(groupPortraitDirectory(this.directory, app, group), 'members', memoryPathKey(member) + '.md');
                    const facts = this.repo.queryMemberProfile(app, group, member);
                    if (facts.length)
                        atomicWrite(file, ['# 本群成员画像\n\n', ...facts.map(f => `- ${f.fact}\n`)]);
                    else
                        rmSync(file, { force: true });
                    db.prepare("UPDATE portrait_sync SET syncStatus='synced', lastSyncAt=? WHERE appId=? AND groupOpenId=? AND memberId=?").run(Date.now(), app, group, member);
                    this.logger.debug(`[group-memory] portrait ${facts.length ? 'written' : 'removed'} group=${traceKey(group)} member=${traceKey(member)} facts=${facts.length}`);
                });
            }
        }
        catch (error) {
            this.logger.warn('群画像文件待重试', error);
            if (!this.portraitRetry) {
                this.portraitRetry = setTimeout(() => {
                    this.portraitRetry = undefined;
                    if (!this.closed)
                        this.syncPortraits();
                }, 60_000);
                this.portraitRetry.unref();
            }
        }
    }
    async prepareReply(ctx) {
        const msg = ctx.message;
        if (this.closed || msg.kind !== 'group' || !msg.groupOpenid || msg.senderIsBot)
            return;
        const text = msg.content.replace(/<@!?[^>]+>/g, '').trim();
        const groupKey = traceKey(msg.groupOpenid);
        if (!/记得|画像|偏好|平时|喜欢|习惯|称呼|叫什么|昵称|老样子|喝什么|几点|上次|这周|本周|聚餐|谁订|谁负责|常规/.test(text) && !forgetTarget(text)) {
            this.logger.debug(`[group-memory] recall skipped group=${groupKey} reason=no-recall-intent`);
            return;
        }
        // Recall reads committed facts immediately while the extraction request runs independently.
        if (this.closed || forgetTarget(text))
            return;
        const mentions = (msg.mentions ?? []).filter(m => !m.bot && !m.is_you);
        if (mentions.length > 1) {
            this.logger.debug(`[group-memory] recall skipped group=${groupKey} reason=ambiguous-member mentions=${mentions.length}`);
            return;
        }
        const target = mentions.length === 1 ? mentions[0]?.member_openid || mentions[0]?.user_openid || mentions[0]?.id : undefined;
        const app = this.config.appId, group = msg.groupOpenid;
        let facts = [];
        const wholeProfile = /你(?:还)?记得我什么|我的画像/.test(text);
        if ((target || /我|老样子/.test(text)) && (wholeProfile || /偏好|平时|喜欢|习惯|怎么称呼|叫什么|昵称|老样子|喝什么/.test(text))) {
            facts = this.repo.queryMemberProfile(app, group, target || msg.senderId);
            if (/喝什么|饮品|喝的/.test(text))
                facts = facts.filter(f => /喝|咖啡|奶茶|饮品/.test(f.fact));
            if (/怎么称呼|叫什么|昵称/.test(text))
                facts = facts.filter(f => nicknameStatement.test(f.fact));
        }
        else if (/几点|上次|这周|本周|聚餐|谁订|谁负责|常规/.test(text)) {
            const topics = this.validator.extractTopics(text);
            facts = this.repo.queryByTopic(app, group, topics).filter(f => f.category !== 'member_profile');
            if (!/上次/.test(text)) {
                const monday = new Date();
                monday.setHours(0, 0, 0, 0);
                monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
                facts = facts.filter(f => f.category === 'group_rule' || f.source.timestamp >= monday.getTime());
            }
            if (/平时|常规/.test(text))
                facts = facts.filter(f => f.category === 'group_rule');
        }
        const selected = wholeProfile ? facts : facts.slice(0, 3);
        if (selected.length)
            ctx.state.groupMemoryContext = selected.map(f => `${new Date(f.source.timestamp).toISOString().slice(0, 10)} [来源成员 ${f.source.senderId}]：${f.fact}`).join('\n');
        this.logger.debug(`[group-memory] recall ${selected.length ? 'hit' : 'miss'} group=${groupKey} member=${traceKey(target || msg.senderId)} candidates=${facts.length} selected=${selected.length} scope=${target ? 'mentioned-member' : 'sender'}`);
    }
    close() {
        this.closed = true;
        clearTimeout(this.portraitRetry);
        this.abort.abort(new Error('群记忆插件已关闭'));
        this.manager.close();
        this.logger.info(`[group-memory] stopped app=${traceKey(this.config.appId)}`);
    }
}
export function inspectGroupMemoryCounts(appId, groupOpenId, memberIds = []) {
    try {
        const manager = new DatabaseManager(join(PLUGIN_HOME, 'group-memory.sqlite'));
        const db = manager.initialize();
        try {
            return {
                facts: Number(db.prepare("SELECT COUNT(*) AS n FROM facts WHERE appId=? AND groupOpenId=? AND status='committed' AND deletedAt IS NULL").get(appId, groupOpenId)?.n ?? 0),
                portraits: Number(db.prepare('SELECT COUNT(*) AS n FROM portrait_sync WHERE appId=? AND groupOpenId=?').get(appId, groupOpenId)?.n ?? 0),
                memberFacts: memberIds.length ? db.prepare(`SELECT recordId,memberId,fact FROM facts WHERE appId=? AND groupOpenId=? AND category='member_profile' AND status='committed' AND deletedAt IS NULL AND memberId IN (${memberIds.map(() => '?').join(',')}) ORDER BY memberId,updatedAt`).all(appId, groupOpenId, ...memberIds) : [],
                memberPortraits: inspectMemberPortraitFiles(appId, groupOpenId, memberIds),
            };
        }
        finally {
            manager.close();
        }
    }
    catch {
        return undefined;
    }
}
/** Read-only diagnostic for local synthetic ingress, limited to explicitly supplied test members. */
function inspectMemberPortraitFiles(appId, groupOpenId, memberIds) {
    const root = join(groupPortraitDirectory(PLUGIN_HOME, appId, groupOpenId), 'members');
    return [...new Set(memberIds)].map(memberId => {
        const path = join(root, `${memoryPathKey(memberId)}.md`);
        const exists = existsSync(path);
        return {
            memberId,
            exists,
            content: exists ? readFileSync(path, 'utf8').slice(0, 4000) : null,
        };
    });
}
//# sourceMappingURL=runtime.js.map