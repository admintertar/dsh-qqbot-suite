export const name = 'qqbot-suite-memory-worker';
export const inject = ['tools'];
export const MEMORY_WORKER_PRESET = 'qqbot-suite-memory-worker';
const workers = new Map();
export function registerMemoryWorker(sessionId, run) {
    workers.set(sessionId, run);
    return () => { if (workers.get(sessionId) === run)
        workers.delete(sessionId); };
}
/** The worker consumes Schedule deliveries with the plugin executor, without an extra chat request. */
export function apply(ctx) {
    const tools = ctx.get('tools');
    tools.restrict({ allow: [] });
    tools.guard(() => '群记忆整理工作会话不执行工具');
    ctx.on('agent/pre-step', async ({ agent, messages }) => {
        const run = workers.get(String(agent.session.id));
        if (run && messages.some(message => String(message.source?.kind) === 'schedule'))
            await run();
        // A resumed worker remains inert when its owning plugin is disabled or unavailable.
        return { kind: 'reject' };
    });
}
//# sourceMappingURL=worker.js.map