import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigSchema } from '../config.ts';
import { ProactiveGreeting } from './proactive-greeting.ts';
import type { Logger, ReplyTarget } from '../types.ts';

const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const folders: string[] = [];

function makeStore() {
  const folder = mkdtempSync(join(tmpdir(), 'qqbot-suite-greeting-'));
  folders.push(folder);
  return { folder, file: join(folder, 'greeting-state.json') };
}

function settings(overrides: Record<string, unknown> = {}) {
  return ConfigSchema({ appId: 'app', appSecret: 'secret', greeting: {
    idleBaseMs: 60_000,
    jitterRatio: 0,
    quietStartHour: 0,
    quietEndHour: 0,
    maxPerNight: 2,
    greetings: ['你好'],
    ...overrides,
  } }).greeting;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (folders.length) {
    const folder = folders.pop();
    if (folder) rmSync(folder, { recursive: true, force: true });
  }
});

describe('ProactiveGreeting', () => {
  it('only greets opted-in private chatters after idle time and enforces the nightly cap', async () => {
    const { file } = makeStore();
    const now = new Date('2026-12-04T12:00:00Z').getTime();
    const sendMarkdown = vi.fn(async (_target: ReplyTarget, _text: string) => undefined);
    const greeting = new ProactiveGreeting(settings(), { sendMarkdown }, logger, file);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    greeting.record('openid-a', '小明');
    greeting.record('openid-new', '新用户');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { peers: Record<string, { lastAt: number; name: string }> };
    saved.peers['openid-a']!.lastAt = now - 5 * 60_000;
    delete saved.peers['openid-new'];
    saved.peers['openid-old'] = { lastAt: now - 5 * 60_000, name: '旧版', greetedNight: '', count: 0, lastGreetedAt: 0 } as typeof saved.peers[string];
    greeting.dispose();
    writeFileSync(file, JSON.stringify(saved));

    const reloaded = new ProactiveGreeting(settings(), { sendMarkdown }, logger, file);
    await reloaded.tick(now);
    await reloaded.tick(now + 120_000);

    expect(sendMarkdown).toHaveBeenCalledTimes(4);
    expect(sendMarkdown).toHaveBeenCalledWith({ scope: 'c2c', targetId: 'openid-a' }, '你好');
    const state = JSON.parse(readFileSync(file, 'utf8')) as { peers: Record<string, { count: number }> };
    expect(state.peers['openid-a']?.count).toBe(2);
    expect(state.peers['openid-old']?.count).toBe(2);
    reloaded.dispose();
  });

  it('honours its quiet time and reserves a greeting slot before sending', async () => {
    const { file } = makeStore();
    const current = new Date('2026-12-04T12:00:00Z').getTime();
    vi.spyOn(Date, 'now').mockReturnValue(current);
    const hour = new Date(current + 8 * 3_600_000).getUTCHours();
    const sendMarkdown = vi.fn(async () => { throw new Error('network down'); });
    const greeting = new ProactiveGreeting(settings({ quietStartHour: (hour + 1) % 24, quietEndHour: (hour + 2) % 24 }), { sendMarkdown }, logger, file);
    greeting.record('openid-a', '小明');

    await greeting.tick(current + 5 * 60_000);
    expect(sendMarkdown).not.toHaveBeenCalled();

    const enabled = new ProactiveGreeting(settings(), { sendMarkdown }, logger, file);
    await enabled.tick(current + 5 * 60_000);
    const state = JSON.parse(readFileSync(file, 'utf8')) as { peers: Record<string, { count: number }> };
    expect(sendMarkdown).toHaveBeenCalledOnce();
    expect(state.peers['openid-a']?.count).toBe(1);
    enabled.dispose();
  });

  it('migrates the old private-chat state file', async () => {
    const { folder, file } = makeStore();
    writeFileSync(join(folder, 'greeter-state.json'), JSON.stringify({ peers: [
      { scope: 'c2c', targetId: 'openid-old', lastActiveAt: 123, lastGreetAt: 45 },
      { scope: 'group', targetId: 'group-old', lastActiveAt: 678 },
    ] }));
    const greeting = new ProactiveGreeting(settings({ maxPerNight: 0 }), { sendMarkdown: vi.fn() }, logger, file);
    await greeting.tick(Date.now());
    greeting.dispose();

    const state = JSON.parse(readFileSync(file, 'utf8')) as { peers: Record<string, { lastAt: number; lastGreetedAt: number }> };
    expect(state.peers['openid-old']).toMatchObject({ lastAt: 123, lastGreetedAt: 45 });
    expect(state.peers['group-old']).toBeUndefined();
  });
});
