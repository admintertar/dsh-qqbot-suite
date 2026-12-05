import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { ConfigSchema } from '../../../config.ts';
import type { DshAgent } from '../../../session/types.ts';
import { createMemorySchedule, memoryScheduleIdentity } from '../schedule.ts';

const directories: string[] = [];
const handles: Array<{ dispose(): Promise<void> }> = [];
const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };
type Entry = { id: string; title: string; prompt: string; kind: string; everySeconds?: number; status: 'active' | 'paused' | 'ended'; target: { kind: string; sessionId: string } };

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'qq-memory-schedule-'));
  directories.push(directory);
  const profile = join(directory, 'desktop');
  const identity = memoryScheduleIdentity('bot', profile);
  const entries: Entry[] = [];
  const listeners: Array<(sessionId: string, next: () => Promise<DshAgent>) => Promise<DshAgent>> = [];
  const stop = vi.fn();
  const schedule = {
    catalog: vi.fn(async () => entries.map(entry => ({ ...entry }))),
    create: vi.fn(async (request: { title: string; prompt: string; timing: { every_seconds: number }; target: Entry['target'] }) => {
      const entry: Entry = { ...request, id: `schedule-${entries.length + 1}`, kind: 'every', everySeconds: request.timing.every_seconds, status: 'active' };
      entries.push(entry); return entry;
    }),
    edit: vi.fn(async (request: { id: string; patch: Record<string, unknown> }) => {
      const entry = entries.find(candidate => candidate.id === request.id)!;
      const { active, timing, ...rest } = request.patch;
      Object.assign(entry, rest);
      if (active !== undefined) entry.status = active ? 'active' : 'paused';
      if (timing) { entry.kind = 'every'; entry.everySeconds = (timing as { every_seconds: number }).every_seconds; }
      return { ...entry };
    }),
    run: vi.fn(async (request: { id: string }) => entries.find(entry => entry.id === request.id)!),
  };
  const worker = { id: identity.workerSessionId } as DshAgent;
  const resolveWorker = vi.fn(async () => worker);
  const ctx = { get: (name: string) => name === 'schedule' ? schedule : undefined,
    on: vi.fn((_event: string, listener: typeof listeners[number]) => { listeners.push(listener); return stop; }) } as unknown as Context;
  const open = async (enabled: boolean, interval = 900000, signal?: AbortSignal) => {
    const config = ConfigSchema({ appId: 'bot', appSecret: 'fixture', groupMemory: { enabled, flushIntervalMs: interval } });
    const handle = await createMemorySchedule(ctx, config, logger, { directory, profileDir: profile, workerSessionId: identity.workerSessionId, resolveWorker, signal });
    handles.push(handle); return handle;
  };
  return { directory, profile, identity, entries, listeners, stop, schedule, worker, resolveWorker, open };
}

afterEach(async () => {
  await Promise.all(handles.splice(0).map(handle => handle.dispose()));
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('DSH group memory Schedule lifecycle', () => {
  it('creates nothing while disabled and creates one active task only after enabling', async () => {
    const f = fixture();
    const off = await f.open(false);
    expect(off.taskId).toBeUndefined();
    expect(f.schedule.create).not.toHaveBeenCalled();
    expect(f.resolveWorker).not.toHaveBeenCalled();
    await off.dispose();
    const on = await f.open(true);
    expect(on.taskId).toBe('schedule-1');
    expect(f.entries[0]).toMatchObject({ status: 'active', kind: 'every', everySeconds: 900, target: { kind: 'session', sessionId: f.identity.workerSessionId } });
    expect(f.resolveWorker).toHaveBeenCalledOnce();
  });

  it('reuses its task across reload, pauses on off and resumes with the updated interval', async () => {
    const f = fixture();
    const first = await f.open(true);
    await first.dispose();
    expect(f.entries[0].status).toBe('active');
    const reloaded = await f.open(true);
    expect(reloaded.taskId).toBe(first.taskId);
    expect(f.schedule.create).toHaveBeenCalledOnce();
    expect(f.schedule.edit).not.toHaveBeenCalled();
    await reloaded.dispose();
    await f.open(false);
    expect(f.entries[0].status).toBe('paused');
    const resumed = await f.open(true, 60000);
    expect(resumed.taskId).toBe(first.taskId);
    expect(f.entries[0]).toMatchObject({ status: 'active', everySeconds: 60 });
    expect(f.schedule.create).toHaveBeenCalledOnce();
  });

  it('does not pause a same-title task with another target or unowned prompt', async () => {
    const f = fixture();
    const on = await f.open(true);
    const owned = f.entries[0];
    f.entries.push({ ...owned, id: 'user-task', prompt: 'user prompt' });
    f.entries.push({ ...owned, id: 'other-account', target: { kind: 'session', sessionId: 'different' } });
    await on.dispose();
    await f.open(false);
    expect(owned.status).toBe('paused');
    expect(f.entries.slice(1).map(entry => entry.status)).toEqual(['active','active']);
  });

  it('coalesces threshold requests and routes only its exact worker through the Schedule activation hook', async () => {
    const f = fixture();
    const handle = await f.open(true);
    const first = handle.requestRun();
    const second = handle.requestRun();
    expect(second).toBe(first);
    await first;
    expect(f.schedule.run).toHaveBeenCalledExactlyOnceWith({ id: handle.taskId }, undefined);
    const next = vi.fn(async () => ({ id: 'other' } as DshAgent));
    expect(await f.listeners[0](f.identity.workerSessionId, next)).toBe(f.worker);
    expect(next).not.toHaveBeenCalled();
    await f.listeners[0]('unrelated', next);
    expect(next).toHaveBeenCalledOnce();
    await handle.dispose();
    await handle.requestRun();
    expect(f.schedule.run).toHaveBeenCalledOnce();
  });

  it('recovers a create committed before its mapping write and pauses duplicate owned tasks', async () => {
    const f = fixture();
    const handle = await f.open(true);
    const entry = f.entries[0];
    f.entries.push({ ...entry, id: 'schedule-duplicate' });
    await handle.dispose();
    rmSync(join(f.directory, 'group-memory-schedules', `${f.identity.owner}.json`));
    const reopened = await f.open(true);
    expect(reopened.taskId).toBe(entry.id);
    expect(f.schedule.create).toHaveBeenCalledOnce();
    expect(f.entries[1].status).toBe('paused');
  });

  it('separates profile/account ownership deterministically', () => {
    expect(memoryScheduleIdentity('bot', 'C:/profile')).toEqual(memoryScheduleIdentity('bot', 'C:/profile'));
    expect(memoryScheduleIdentity('bot', 'C:/profile')).not.toEqual(memoryScheduleIdentity('other', 'C:/profile'));
    expect(memoryScheduleIdentity('bot', 'C:/profile')).not.toEqual(memoryScheduleIdentity('bot', 'C:/different'));
  });

  it('does not activate a task when initialization is canceled while resolving its worker', async () => {
    const f = fixture();
    let release!: () => void;
    f.resolveWorker.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(f.worker); }));
    const controller = new AbortController();
    const pending = f.open(true, 900000, controller.signal);
    await vi.waitFor(() => expect(f.resolveWorker).toHaveBeenCalledOnce());
    controller.abort(new Error('plugin reloaded'));
    release();
    await expect(pending).rejects.toThrow('plugin reloaded');
    expect(f.schedule.create).not.toHaveBeenCalled();
    expect(f.stop).toHaveBeenCalledOnce();
  });
});
