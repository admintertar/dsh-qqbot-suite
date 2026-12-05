import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm';
import { ModelMemoryExtractor, type MemoryLlmLike } from '../model-extractor.ts';
import type { BufferedMessage } from '../types.ts';

const route = { provider: 'configured-provider', model: 'memory-model' };

function message(messageId: string, senderId: string, content: string): BufferedMessage {
  return {
    messageId,
    source: { messageId, senderId, channelId: 'group', timestamp: 1000, senderNickname: senderId === 'booking' ? '小林' : '阿七' },
    content,
    mentions: [],
    receivedAt: 1000,
    expiresAt: 100_000,
  };
}

function llmResponse(output: unknown, finish: StreamChunk = { type: 'finish', reason: { kind: 'stop' } }) {
  const stream = vi.fn(async function* (_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: typeof output === 'string' ? output : JSON.stringify(output) };
    yield finish;
  });
  return { llm: { stream }, stream };
}

afterEach(() => vi.useRealTimers());

describe('model-based group memory extraction', () => {
  it('uses isolated tool-free model context and binds a cross-message promise to its actual speaker', async () => {
    const batch = [
      message('plan', 'organizer', '西街那家吧，周五七点。'),
      message('commitment', 'booking', '行，我来订。'),
    ];
    const candidate = { content: '我负责周五七点西街小馆聚餐的订位', category: 'promise', type: 'promise', messageId: 'commitment', evidenceMessageIds: ['plan','commitment'] };
    const { llm, stream } = llmResponse([candidate]);
    const result = await new ModelMemoryExtractor(llm).extract(batch, route);
    expect(result).toEqual([{ ...candidate, source: batch[1]!.source, confidence: 0.9 }]);
    expect(result[0]!.source).not.toBe(batch[1]!.source);
    const request = stream.mock.calls[0]![0];
    expect(request).toMatchObject({ ...route, tools: [] });
    expect(request.sessionId).toBeUndefined();
    expect(request.messages).toHaveLength(1);
    expect(JSON.stringify(request.messages)).toContain('行，我来订');
    expect(JSON.stringify(request.messages)).toContain('小林');
    expect(request.system).toContain('messageId 必须指向真正作出该陈述或承诺的发送者');
  });

  it('rejects unknown sources, forged ownership, category/type mismatches, questions, and sensitive candidates', async () => {
    const batch = [message('statement', 'one', '我喜欢喝无糖咖啡'), message('question', 'two', '我喜欢喝什么？')];
    const valid = { content: '我喜欢喝无糖咖啡', category: 'member_profile', type: 'self_description', messageId: 'statement', evidenceMessageIds: ['statement'], profileKind: 'preference' };
    const { llm } = llmResponse([
      { ...valid, messageId: 'nonexistent' },
      { ...valid, memberId: 'two' },
      { ...valid, type: 'rule' },
      { ...valid, category: 'unknown' },
      { ...valid, evidenceMessageIds: ['nonexistent'] },
      { ...valid, evidenceMessageIds: ['statement','question'] },
      { ...valid, messageId: 'question' },
      { ...valid, content: '我喜欢喝什么？' },
      { ...valid, content: '推测我喜欢奶茶' },
      { ...valid, content: '我家住在测试路' },
      valid,
      valid,
    ]);
    const result = await new ModelMemoryExtractor(llm).extract(batch, route);
    expect(result).toHaveLength(1);
    expect(result[0]!.source.senderId).toBe('one');
  });

  it('does not send secrets or forget requests to the model', async () => {
    const { llm, stream } = llmResponse([]);
    await new ModelMemoryExtractor(llm).extract([
      message('secret', 'one', '密码是 secret-123'),
      message('forget', 'one', '忘掉我的偏好'),
      message('valid', 'two', '我习惯早上遛狗'),
    ], route);
    const request = JSON.stringify(stream.mock.calls[0]![0].messages);
    expect(request).not.toMatch(/secret-123|忘掉我的偏好/);
    expect(request).toContain('我习惯早上遛狗');
  });

  it('fails mixed-group and ambiguous-message batches before sending any request', async () => {
    const { llm, stream } = llmResponse([]);
    const first = message('same', 'one', '我喜欢奶茶');
    const other = message('other', 'two', '我喜欢咖啡');
    other.source.channelId = 'another-group';
    await expect(new ModelMemoryExtractor(llm).extract([first, other], route)).rejects.toThrow('来源不一致');
    await expect(new ModelMemoryExtractor(llm).extract([first, first], route)).rejects.toThrow('来源不一致');
    expect(stream).not.toHaveBeenCalled();
  });

  it('keeps invalid, truncated, and provider-failed results out of persistence', async () => {
    await expect(new ModelMemoryExtractor(llmResponse([{ content: '缺少证据' }]).llm).extract([message('one','one','我喜欢咖啡')], route))
      .rejects.toThrow('候选字段或证据无效');
    await expect(new ModelMemoryExtractor(llmResponse('```json\n[]\n```').llm).extract([message('one','one','我喜欢咖啡')], route))
      .rejects.toThrow('无效 JSON');
    await expect(new ModelMemoryExtractor(llmResponse([], { type: 'finish', reason: { kind: 'max-tokens' } }).llm)
      .extract([message('one','one','我喜欢咖啡')], route)).rejects.toThrow('未正常完成');
    await expect(new ModelMemoryExtractor(llmResponse([], { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'HTTP 502' } } }).llm)
      .extract([message('one','one','我喜欢咖啡')], route)).rejects.toThrow('HTTP 502');
  });

  it('aborts timed-out background requests and propagates host shutdown cancellation', async () => {
    vi.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    const llm: MemoryLlmLike = {
      async *stream(options) {
        requestSignal = options.signal;
        await new Promise<void>(resolve => options.signal!.addEventListener('abort', () => resolve(), { once: true }));
      },
    };
    const pending = new ModelMemoryExtractor(llm, undefined, 100).extract([message('one','one','我喜欢咖啡')], route);
    const rejection = expect(pending).rejects.toThrow('超时');
    await vi.advanceTimersByTimeAsync(101);
    await rejection;
    expect(requestSignal?.aborted).toBe(true);
    const cancel = new AbortController();
    const cancelled = new ModelMemoryExtractor(llm).extract([message('one','one','我喜欢咖啡')], route, cancel.signal);
    const cancelledRejection = expect(cancelled).rejects.toThrow('host stopped');
    cancel.abort(new Error('host stopped'));
    await cancelledRejection;
  });
});
