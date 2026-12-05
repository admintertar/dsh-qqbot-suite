import type { Context } from '@deepseek-ai/cordis';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ImQQBotConfig } from '../../config.ts';
import type { DshAgent } from '../../session/types.ts';
import type { Logger } from '../../types.ts';
import { atomicWrite } from '../../shared/atomic-file.ts';
import { PLUGIN_HOME } from '../../shared/dirs.ts';
import { getProfileDir } from '../../shared/index.ts';

interface ScheduleEntry {
  id: string;
  title: string;
  prompt: string;
  kind: string;
  everySeconds?: number;
  status: 'active' | 'paused' | 'ended';
  target: { kind: string; sessionId?: string };
  updatedAt?: string;
}

interface ScheduleService {
  catalog(): Promise<ScheduleEntry[]>;
  create(request: {
    title: string; prompt: string;
    timing: { kind: 'every'; every_seconds: number };
    target: { kind: 'session'; sessionId: string };
  }, actorSessionId?: string, signal?: AbortSignal): Promise<ScheduleEntry>;
  edit(request: { id: string; action: 'update'; patch: Record<string, unknown>; expectedUpdatedAt?: string }, actorSessionId?: string, signal?: AbortSignal): Promise<ScheduleEntry | { code: string }>;
  run(request: { id: string }, signal?: AbortSignal): Promise<ScheduleEntry | { code: string }>;
}

interface ScheduleState {
  owner: string;
  workerSessionId: string;
  taskId?: string;
}

export interface MemoryScheduleOptions {
  workerSessionId: string;
  resolveWorker(): Promise<DshAgent>;
  profileDir?: string;
  directory?: string;
  signal?: AbortSignal;
}

export interface MemoryScheduleHandle {
  readonly taskId: string | undefined;
  requestRun(): Promise<void>;
  dispose(): Promise<void>;
}

const changes = new Map<string, Promise<unknown>>();

/** Profile and account jointly own a single persistent worker and Schedule task. */
export function memoryScheduleIdentity(appId: string, profileDir: string): { owner: string; workerSessionId: string } {
  const profile = process.platform === 'win32' ? resolve(profileDir).toLowerCase() : resolve(profileDir);
  const owner = createHash('sha256').update(JSON.stringify([profile, appId])).digest('hex');
  return { owner, workerSessionId: `session-qqbot-memory-${owner.slice(0, 32)}` };
}

function serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = changes.get(key) ?? Promise.resolve();
  const work = previous.catch(() => undefined).then(operation);
  changes.set(key, work);
  void work.finally(() => { if (changes.get(key) === work) changes.delete(key); }).catch(() => undefined);
  return work;
}

/** Reconcile the plugin's one owned task without touching unrelated user schedules. */
export async function createMemorySchedule(
  ctx: Context,
  config: ImQQBotConfig,
  logger: Logger,
  options: MemoryScheduleOptions,
): Promise<MemoryScheduleHandle> {
  options.signal?.throwIfAborted();
  const profile = options.profileDir ?? (ctx.get('profileContext') as { dir?: string } | undefined)?.dir ?? getProfileDir();
  if (!profile) throw new Error('无法确定 DSH profile，群记忆定时任务未创建');
  const identity = memoryScheduleIdentity(config.appId, profile);
  if (options.workerSessionId !== identity.workerSessionId) throw new Error('群记忆整理会话与账号归属不匹配');
  const schedule = ctx.get('schedule') as ScheduleService | undefined;
  if (!schedule?.catalog || !schedule.create || !schedule.edit || !schedule.run) {
    throw new Error('DSH Schedule 服务不可用，群记忆整理任务尚未就绪');
  }
  const path = join(options.directory ?? PLUGIN_HOME, 'group-memory-schedules', `${identity.owner}.json`);
  const prompt = `[qqbot-suite-memory:${identity.owner}]\n整理当前机器人账号已接收的群消息，提取记忆并同步成员画像。`;
  const title = `QQ 群记忆整理 · ${config.appId}`;
  const seconds = Math.max(60, Math.ceil(config.groupMemory.flushIntervalMs / 1000));
  let disposed = false;
  let taskId: string | undefined;
  let running: Promise<void> | undefined;

  const owns = (entry: ScheduleEntry): boolean => entry.prompt === prompt
    && entry.target.kind === 'session' && entry.target.sessionId === identity.workerSessionId;
  const readState = (): ScheduleState | undefined => {
    try {
      const state = JSON.parse(readFileSync(path, 'utf8')) as ScheduleState;
      return state.owner === identity.owner && state.workerSessionId === identity.workerSessionId ? state : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  };
  const save = (): void => atomicWrite(path, [JSON.stringify({ ...identity, ...(taskId ? { taskId } : {}) }, null, 2)]);
  const update = async (entry: ScheduleEntry, patch: Record<string, unknown>, signal = options.signal): Promise<void> => {
    signal?.throwIfAborted();
    const result = await schedule.edit({ id: entry.id, action: 'update', patch,
      ...(entry.updatedAt ? { expectedUpdatedAt: entry.updatedAt } : {}) }, undefined, signal);
    if ('code' in result) throw new Error(`DSH Schedule 更新失败：${result.code}`);
  };
  const reconcile = (): Promise<void> => serialize(path, async () => {
    if (disposed) return;
    options.signal?.throwIfAborted();
    const state = readState();
    const owned = (await schedule.catalog()).filter(owns).sort((a, b) => a.id.localeCompare(b.id));
    const selected = owned.find(entry => entry.id === state?.taskId) ?? owned[0];
    options.signal?.throwIfAborted();
    taskId = selected?.id;
    if (!config.groupMemory.enabled) {
      for (const entry of owned) if (entry.status === 'active') await update(entry, { active: false });
      if (selected) save();
      logger.info(`[group-memory] Schedule ${selected ? 'paused' : 'absent'} app=${config.appId}`);
      return;
    }
    // Create the real Session before Schedule validates its existing-session target.
    await options.resolveWorker();
    options.signal?.throwIfAborted();
    if (disposed) return;
    if (!selected) {
      // Persist ownership first. If the result is interrupted, the catalog recovers this exact prompt and target.
      save();
      const created = await schedule.create({ title, prompt, timing: { kind: 'every', every_seconds: seconds },
        target: { kind: 'session', sessionId: identity.workerSessionId } }, undefined, options.signal);
      taskId = created.id;
      save();
      if (options.signal?.aborted) {
        // The host may have committed creation just before noticing cancellation.
        const result = await schedule.edit({ id: created.id, action: 'update', patch: { active: false } });
        if ('code' in result) logger.warn(`[group-memory] canceled Schedule cleanup failed: ${result.code}`);
        options.signal.throwIfAborted();
      }
    } else {
      const patch: Record<string, unknown> = {};
      if (selected.status !== 'active') patch.active = true;
      if (selected.kind !== 'every' || selected.everySeconds !== seconds) patch.timing = { kind: 'every', every_seconds: seconds };
      if (selected.title !== title) patch.title = title;
      if (Object.keys(patch).length) await update(selected, patch);
      for (const duplicate of owned) if (duplicate.id !== selected.id && duplicate.status === 'active') await update(duplicate, { active: false });
    }
    save();
    logger.info(`[group-memory] Schedule active id=${taskId} intervalSeconds=${seconds}`);
  });

  const subscribe = ctx.on as unknown as (name: string, handler: (sessionId: string, next: () => Promise<DshAgent>) => Promise<DshAgent>) => () => void;
  const stop = subscribe.call(ctx, 'schedule/resolve-agent', async (sessionId, next) => {
    if (sessionId !== identity.workerSessionId) return next();
    if (disposed || options.signal?.aborted || !config.groupMemory.enabled) throw new Error('群记忆已关闭，整理会话暂停');
    return options.resolveWorker();
  });
  try { await reconcile(); }
  catch (error) { stop(); throw error; }

  return {
    get taskId() { return taskId; },
    requestRun() {
      if (disposed || options.signal?.aborted || !config.groupMemory.enabled) return Promise.resolve();
      running ??= serialize(path, async () => {
        if (disposed || options.signal?.aborted || !taskId) return;
        const result = await schedule.run({ id: taskId }, options.signal);
        if ('code' in result && result.code !== 'schedule_execution_pending') throw new Error(`DSH Schedule 触发失败：${result.code}`);
        logger.debug(`[group-memory] Schedule threshold trigger id=${taskId}`);
      }).finally(() => { running = undefined; });
      return running;
    },
    async dispose() {
      disposed = true;
      stop();
      await running?.catch(() => undefined);
      // HMR disposal is not the user's off switch. Only disabled-config reconciliation pauses the task.
    },
  };
}
