import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { QQBot } from '@tencent-connect/qqbot-nodejs';
import { ConfigSchema } from '../config.ts';
import type { SessionManager } from '../session/index.ts';
import type { DshAgent } from '../session/types.ts';
import { QqInputRegistry } from '../transport/qq-input-origin.ts';

const location = vi.hoisted(() => ({ dir: '' }));
vi.mock('../shared/dirs.ts', async original => ({
  ...await original<object>(),
  get PLUGIN_HOME() { return location.dir; },
}));

const { latestAssistantText, watchSyntheticGroupIngress } = await import('./test-ingress.ts');
const directories: string[] = [];
const stops: Array<() => void> = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  for (const directory of directories.splice(0)) rmSync(directory, { force: true, recursive: true });
});

describe('local synthetic QQ group ingress', () => {
  it('finds a newly appended assistant event without seq and excludes older replies', () => {
    const events = [
      { type: 'assistant/message', message: { content: [{ type: 'text', text: '旧回复' }] } },
      { type: 'user/message' },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '新回复' }] } } },
    ];
    const agent = { session: { snapshotEvents: () => events } } as unknown as DshAgent;
    expect(latestAssistantText(agent, 1)).toEqual({ text: '新回复', index: 2 });
    expect(latestAssistantText(agent, events.length)).toBeUndefined();
  });

  it('does not report a previous assistant response when the requested session fails to resolve', async () => {
    vi.useFakeTimers();
    location.dir = mkdtempSync(join(tmpdir(), 'qq-suite-local-ingress-'));
    directories.push(location.dir);
    const sessionId = 'session-fixture';
    const oldReply = '这是上一轮已经结束的回答。';
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const manager = {
      deliveryAddress: vi.fn(() => ({ scope: 'group', targetId: 'group-fixture' })),
      listPresets: vi.fn(async () => [{ id: 'qqbot-suite-group-safe' }]),
      getEffectiveModel: vi.fn(() => ({ provider: 'magpie', model: 'apikey-casa/gpt-6-luna' })),
      getExistingGroupSession: vi.fn(async () => { throw new Error('test session is unavailable'); }),
      shouldNotifyFailure: vi.fn(() => false),
      getStatus: vi.fn(() => ({ sessionId, preset: 'qqbot-suite-group-safe' })),
      getSessionRecord: vi.fn(() => ({
        sessionId,
        agent: { status: 'idle', session: { snapshotEvents: () => [{
          type: 'assistant/message', seq: 10, message: { content: [{ type: 'text', text: oldReply }] },
        }] } },
      })),
    } as unknown as SessionManager;
    stops.push(watchSyntheticGroupIngress({
      bot: { appId: 'fixture', getMiddlewares: () => [] } as unknown as QQBot,
      manager,
      config: ConfigSchema({ appId: 'fixture', appSecret: 'fixture', groupMemory: { enabled: true } }),
      logger,
      inputs: new QqInputRegistry(),
    }));

    const directory = join(location.dir, 'test-ingress');
    mkdirSync(directory, { recursive: true });
    const token = 'a'.repeat(64);
    writeFileSync(join(directory, 'armed.json'), JSON.stringify({ token, expiresAt: Date.now() + 60_000 }));
    writeFileSync(join(directory, 'request.json'), JSON.stringify({
      token,
      requestId: '4d199ef0-b150-4417-b319-533784f64d9d',
      sessionId,
      groupId: 'group-fixture',
      messages: [{ senderId: 'fake-a', senderName: '阿柚', content: '你记得我什么？', mentionBot: true }],
    }));

    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(() => readFileSync(join(directory, 'result.json'), 'utf8')).not.toThrow());
    const result = JSON.parse(readFileSync(join(directory, 'result.json'), 'utf8')) as {
      ok: boolean;
      results?: Array<{ agentReply?: string }>;
    };
    expect(manager.getExistingGroupSession).toHaveBeenCalledOnce();
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(oldReply);
  });
});
