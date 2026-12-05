import type { Context } from '@deepseek-ai/cordis';

export const name = 'qqbot-suite-memory-worker';
export const inject = ['tools'];
export const MEMORY_WORKER_PRESET = 'qqbot-suite-memory-worker';
const workers = new Map<string, () => Promise<void>>();

export function registerMemoryWorker(sessionId: string, run: () => Promise<void>): () => void {
  workers.set(sessionId, run);
  return () => { if (workers.get(sessionId) === run) workers.delete(sessionId); };
}

/** The worker consumes Schedule deliveries with the plugin executor, without an extra chat request. */
export function apply(ctx: Context): void {
  const tools = ctx.get('tools') as { restrict(filter: { allow: string[] }): unknown; guard(policy: () => string): unknown };
  tools.restrict({ allow: [] });
  tools.guard(() => '群记忆整理工作会话不执行工具');
  ctx.on('agent/pre-step', async ({ agent, messages }) => {
    const run = workers.get(String(agent.session.id));
    if (run && messages.some(message => String(message.source?.kind) === 'schedule')) await run();
    // A resumed worker remains inert when its owning plugin is disabled or unavailable.
    return { kind: 'reject' };
  });
}
