import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import { apply, registerMemoryWorker } from '../worker.ts';

type Step = {
  agent: { session: { id: string } };
  messages: Array<{ source: { kind: string } }>;
};

const stops: Array<() => void> = [];

function worker() {
  let intercept!: (step: Step, next: () => Promise<unknown>) => Promise<{ kind: string }>;
  const ctx = {
    get: () => ({ restrict: vi.fn(), guard: vi.fn() }),
    on: vi.fn((event: string, handler: typeof intercept) => {
      expect(event).toBe('agent/pre-step');
      intercept = handler;
    }),
  } as unknown as Context;
  apply(ctx);
  const next = vi.fn(async () => ({ kind: 'enter' }));
  const run = (sessionId: string, kind: string) => intercept({ agent: { session: { id: sessionId } }, messages: [{ source: { kind } }] }, next);
  return { run, next };
}

afterEach(() => { for (const stop of stops.splice(0)) stop(); });

describe('scheduled memory worker pre-step', () => {
  it('awaits the registered exact session executor for a Schedule delivery and rejects a chat request', async () => {
    let finish!: () => void;
    const extraction = new Promise<void>(resolve => { finish = resolve; });
    const extract = vi.fn(() => extraction);
    stops.push(registerMemoryWorker('memory-session', extract));
    const host = worker();
    const pending = host.run('memory-session', 'schedule');
    expect(extract).toHaveBeenCalledOnce();
    let settled = false;
    void pending.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    finish();
    await expect(pending).resolves.toEqual({ kind: 'reject' });
    expect(host.next).not.toHaveBeenCalled();
  });

  it('does not invoke extraction for another session or a user prompt', async () => {
    const extract = vi.fn(async () => {});
    stops.push(registerMemoryWorker('memory-session', extract));
    const host = worker();
    await expect(host.run('foreign-session', 'schedule')).resolves.toEqual({ kind: 'reject' });
    await expect(host.run('memory-session', 'user')).resolves.toEqual({ kind: 'reject' });
    expect(extract).not.toHaveBeenCalled();
    expect(host.next).not.toHaveBeenCalled();
  });

  it('keeps a disabled worker inert after the owning executor unregisters', async () => {
    const extract = vi.fn(async () => {});
    const unregister = registerMemoryWorker('memory-session', extract);
    stops.push(unregister);
    const host = worker();
    unregister();
    await expect(host.run('memory-session', 'schedule')).resolves.toEqual({ kind: 'reject' });
    expect(extract).not.toHaveBeenCalled();
  });

  it('does not let an old owner disposer remove the replacement executor', async () => {
    const old = vi.fn(async () => {});
    const replacement = vi.fn(async () => {});
    const stopOld = registerMemoryWorker('memory-session', old);
    stops.push(stopOld, registerMemoryWorker('memory-session', replacement));
    stopOld();
    await worker().run('memory-session', 'schedule');
    expect(old).not.toHaveBeenCalled();
    expect(replacement).toHaveBeenCalledOnce();
  });
});
