type Outcome = { isError?: boolean; error?: { message?: string } };
type FileCall = { callId: string; name: string; arguments: Record<string, unknown>; agent?: unknown; signal: AbortSignal };

/** Keep the calling agent on the nested send so its DSH restrictions apply. */
export async function executeFileSender(tools: { execute?: (call: FileCall) => Promise<Outcome>; setExecutor?: unknown }, call: FileCall): Promise<Outcome> {
  if (!tools.execute) throw new Error('QQ 文件发送工具尚未就绪');
  if (typeof tools.setExecutor !== 'function') return tools.execute(call);
  const batch = tools as unknown as { execute(input: unknown): Promise<{ results: Array<{ result: Outcome }> }> };
  const { results } = await batch.execute({
    agent: call.agent, signal: call.signal,
    calls: [{ type: 'tool-call', id: call.callId, name: call.name, arguments: JSON.stringify(call.arguments) }],
  });
  if (!results[0]) throw new Error('QQ 文件发送工具没有返回结果');
  return results[0].result;
}
