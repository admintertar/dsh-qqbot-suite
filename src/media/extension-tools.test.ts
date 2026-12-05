import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { ConfigSchema } from '../config.ts';
import type { Logger } from '../types.ts';
import { MediaTaskQueue } from './media-task-queue.ts';
import type { MediaSenderLike } from './send-media.ts';
import type { ReplyTarget } from '../types.ts';

const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
const directories: string[] = [];

function tempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'qqbot-suite-tools-'));
  directories.push(directory);
  return directory;
}

function serviceContext(agents?: { get(id: string): { id: string; followup(message: unknown): void } | undefined }) {
  const definitions = new Map<string, {
    execute?: (args: unknown, exec: { signal: AbortSignal; agent?: unknown }) => Promise<Record<string, unknown>>;
  }>();
  const execute = vi.fn(async () => ({ isError: false }));
  const tools = {
    register(definition: unknown) {
      const value = definition as { name: string; execute?: (args: unknown, exec: { signal: AbortSignal; agent?: unknown }) => Promise<Record<string, unknown>> };
      definitions.set(value.name, value);
    },
    get(name: string) { return name === 'qqbot_send_file' ? {} : definitions.get(name); },
    execute,
  };
  return {
    ctx: { get: (name: string) => name === 'tools' ? tools : name === 'agents' ? agents : undefined } as unknown as Context,
    definitions,
    execute,
  };
}

function mediaRuntime() {
  const tasks = new MediaTaskQueue(logger);
  const target: ReplyTarget = { scope: 'c2c', targetId: 'user-1' };
  const mediaSender: MediaSenderLike = {
    sendImage: vi.fn(async () => ({ upload: { file_uuid: 'image-id' } })),
    sendVideo: vi.fn(async () => ({ upload: { file_uuid: 'video-id' } })),
    sendVoice: vi.fn(async () => ({ upload: { file_uuid: 'voice-id' } })),
    sendFile: vi.fn(async () => ({ upload: { file_uuid: 'file-id' } })),
  };
  return { tasks, target, mediaSender, targetForAgent: () => target, notifyFailure: vi.fn(async () => {}) };
}

async function loadMediaModules(directory: string) {
  vi.stubEnv('QQBOT_DATA_DIR', directory);
  vi.resetModules();
  return {
    drawing: await import('./drawing-tool.ts'),
    voice: await import('./voice-tools.ts'),
    asr: await import('./asr.ts'),
    attachment: await import('../middleware/attachment.ts'),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

describe('extension media tools', () => {
  it('saves Images API output with the detected image extension and character prompt', async () => {
    const directory = tempDirectory();
    const modules = await loadMediaModules(directory);
    const response = vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', response);
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', drawing: {
      baseUrl: 'https://draw.example/v1', apiKey: 'secret', model: 'image-model', protocol: 'images',
    } });
    const service = serviceContext();
    const runtime = mediaRuntime();

    modules.drawing.registerDrawingTool(service.ctx, config.drawing, logger, runtime.tasks, runtime.mediaSender, runtime.targetForAgent);
    const draw = service.definitions.get('qqbot_draw_image');
    const result = await draw?.execute?.({ prompt: '蓝汐自拍' }, { signal: new AbortController().signal, agent: { id: 'agent-1' } });
    await runtime.tasks.whenIdle();
    const payload = JSON.parse(String(response.mock.calls[0]?.[0] && response.mock.calls[0]?.[1]?.body)) as {
      prompt: string;
      model: string;
    };

    expect(result).toMatchObject({ taskId: expect.any(String) });
    expect(runtime.mediaSender.sendImage).toHaveBeenCalledWith(runtime.target, expect.objectContaining({ localPath: expect.stringMatching(/draw-.*\.png$/) }));
    expect(payload).toMatchObject({ model: 'image-model' });
    expect(payload.prompt).toContain(config.drawing.characterPrompt);
    expect(response).toHaveBeenCalledWith('https://draw.example/v1/images/generations', expect.any(Object));
  });

  it('sends the NSFW flag only to Pipi Grok image-2 when enabled', async () => {
    const directory = tempDirectory();
    const modules = await loadMediaModules(directory);
    const response = vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', response);
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', drawing: {
      enabled: true, baseUrl: 'https://img.pipiwangcom.com/api/v1', apiKey: 'secret', model: 'image-1',
    } }).drawing;
    const service = serviceContext();
    const runtime = mediaRuntime();
    modules.drawing.registerDrawingTool(service.ctx, config, logger, runtime.tasks, runtime.mediaSender, runtime.targetForAgent);
    await service.definitions.get('qqbot_draw_image')?.execute?.({ prompt: 'portrait', nsfw: true }, { signal: new AbortController().signal, agent: { id: 'agent-1' } });
    await runtime.tasks.whenIdle();

    const body = JSON.parse(String(response.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'image-2', nsfw: true, quality: '1k' });
    expect(response.mock.calls[0]?.[0]).toBe('https://img.pipiwangcom.com/api/v1/images/generations');
  });

  it.each([
    { label: 'Pipi when the call does not request NSFW', baseUrl: 'https://img.pipiwangcom.com/api/v1', model: 'image-1', nsfw: false, resultUrl: '', expectedModel: 'image-1' },
    { label: 'Volcengine Agent Plan even when the call requests NSFW', baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3', model: 'doubao-seedream-5.0-pro', nsfw: true, resultUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3/generated.png', expectedModel: 'doubao-seedream-5.0-pro' },
  ])('does not send the NSFW flag for $label', async ({ baseUrl, model, nsfw, resultUrl, expectedModel }) => {
    const directory = tempDirectory();
    const modules = await loadMediaModules(directory);
    const response = vi.fn(async (url: string | URL) => {
      if (String(url).endsWith('/images/generations') && resultUrl) {
        return new Response(JSON.stringify({ data: [{ url: resultUrl }] }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      if (String(url).endsWith('.png')) return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      return new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', response);
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', drawing: {
      enabled: true, baseUrl, apiKey: 'secret', model,
    } }).drawing;
    const service = serviceContext();
    const runtime = mediaRuntime();
    modules.drawing.registerDrawingTool(service.ctx, config, logger, runtime.tasks, runtime.mediaSender, runtime.targetForAgent);
    await service.definitions.get('qqbot_draw_image')?.execute?.({ prompt: 'portrait', nsfw }, { signal: new AbortController().signal, agent: { id: 'agent-1' } });
    await runtime.tasks.whenIdle();

    const body = JSON.parse(String(response.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty('nsfw');
    expect(body.model).toBe(expectedModel);
  });

  it('falls back from unsupported Images API to an inline Chat Completions image', async () => {
    const directory = tempDirectory();
    const modules = await loadMediaModules(directory);
    const response = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: `data:image/png;base64,${png.toString('base64')}` } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', response);
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', drawing: {
      baseUrl: 'https://draw.example/v1', model: 'image-model', protocol: 'auto',
    } });
    const service = serviceContext();
    const runtime = mediaRuntime();

    modules.drawing.registerDrawingTool(service.ctx, config.drawing, logger, runtime.tasks, runtime.mediaSender, runtime.targetForAgent);
    const draw = service.definitions.get('qqbot_draw_image');
    const result = await draw?.execute?.({ prompt: '夜空中的风筝' }, { signal: new AbortController().signal, agent: { id: 'agent-1' } });
    await runtime.tasks.whenIdle();

    expect(result).toMatchObject({ taskId: expect.any(String) });
    expect(runtime.mediaSender.sendImage).toHaveBeenCalledOnce();
    expect(response.mock.calls.map(([url]) => url)).toEqual([
      'https://draw.example/v1/images/generations',
      'https://draw.example/v1/chat/completions',
    ]);
  });

  it('returns a background drawing failure to the originating agent for a possible retry', async () => {
    const directory = tempDirectory();
    const modules = await loadMediaModules(directory);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('upstream unavailable', { status: 502 })));
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', drawing: {
      baseUrl: 'https://draw.example/v1', model: 'image-model', protocol: 'images',
    } });
    const runtime = mediaRuntime();
    const agent = { id: 'agent-1', followup: vi.fn() };
    const service = serviceContext({ get: id => id === agent.id ? agent : undefined });

    modules.drawing.registerDrawingTool(service.ctx, config.drawing, logger, runtime.tasks,
      runtime.mediaSender, runtime.targetForAgent);
    const result = await service.definitions.get('qqbot_draw_image')?.execute?.(
      { prompt: '夜空中的风筝' }, { signal: new AbortController().signal, agent },
    );
    await runtime.tasks.whenIdle();

    expect(result).toMatchObject({ taskId: expect.any(String) });
    expect(agent.followup).toHaveBeenCalledOnce();
    expect(agent.followup.mock.calls[0]?.[0]).toMatchObject({
      role: 'user',
      source: { kind: 'plugin:dsh-im-qqbot' },
      content: [{ type: 'text', text: expect.stringContaining('HTTP 502') }],
    });
    expect(runtime.notifyFailure).not.toHaveBeenCalled();
  });

  it('returns an actionable authentication error to the originating agent on HTTP 401', async () => {
    const directory = tempDirectory();
    const modules = await loadMediaModules(directory);
    const response = vi.fn(async () => new Response('unauthorized', { status: 401 }));
    vi.stubGlobal('fetch', response);
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', drawing: {
      baseUrl: 'https://draw.example/v1', apiKey: 'secret', model: 'image-model', protocol: 'images',
    } });
    const runtime = mediaRuntime();
    const agent = { id: 'agent-1', followup: vi.fn() };
    const service = serviceContext({ get: id => id === agent.id ? agent : undefined });

    modules.drawing.registerDrawingTool(service.ctx, config.drawing, logger, runtime.tasks,
      runtime.mediaSender, runtime.targetForAgent);
    await service.definitions.get('qqbot_draw_image')?.execute?.(
      { prompt: '夜空中的风筝' }, { signal: new AbortController().signal, agent },
    );
    await runtime.tasks.whenIdle();

    const request = response.mock.calls[0]?.[1];
    const feedback = agent.followup.mock.calls[0]?.[0] as { content?: Array<{ text?: string }> } | undefined;
    expect(request?.headers).toMatchObject({ authorization: 'Bearer secret' });
    expect(agent.followup).toHaveBeenCalledOnce();
    expect(feedback?.content?.[0]?.text).toContain('鉴权失败（HTTP 401）');
    expect(feedback?.content?.[0]?.text).toContain('API Key 是否有效');
    expect(feedback?.content?.[0]?.text).not.toContain('secret');
  });

  it('generates TTS audio and invokes the current-chat file sender when auto-send is enabled', async () => {
    const directory = tempDirectory();
    const modules = await loadMediaModules(directory);
    const audio = Buffer.from('RIFF-test-audio');
    const response = vi.fn(async () => new Response(audio, {
      status: 200, headers: { 'content-type': 'audio/wav' },
    }));
    vi.stubGlobal('fetch', response);
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', voice: {
      ttsBaseUrl: 'https://tts.example', ttsApiKey: 'secret', ttsProtocol: 'openai',
      ttsModel: 'voice-model', ttsVoice: 'neutral', autoSend: true,
    } });
    const service = serviceContext();
    const runtime = mediaRuntime();

    modules.voice.registerVoiceTools(service.ctx, config.voice, config.sendFile, config.cwd, logger, runtime.tasks, runtime.mediaSender, runtime.targetForAgent, runtime.notifyFailure);
    const speak = service.definitions.get('qq_voice_say');
    const result = await speak?.execute?.({ text: '你好', background: true }, { signal: new AbortController().signal, agent: { id: 'agent-1' } });
    await runtime.tasks.whenIdle();
    const request = response.mock.calls[0]?.[1];

    expect(result).toMatchObject({ taskId: expect.any(String), sent: true });
    expect(request).toMatchObject({ method: 'POST', headers: expect.objectContaining({ authorization: 'Bearer secret' }) });
    expect(JSON.parse(String(request?.body))).toMatchObject({ model: 'voice-model', voice: 'neutral', input: '你好' });
    expect(runtime.mediaSender.sendVoice).toHaveBeenCalledWith(runtime.target, expect.objectContaining({ localPath: expect.stringMatching(/voice-.*\.wav$/) }));
  });

  it('keeps TTS in the current tool call unless background is explicitly enabled', async () => {
    const directory = tempDirectory();
    const modules = await loadMediaModules(directory);
    const response = vi.fn(async () => new Response(Buffer.from('RIFF-test-audio'), {
      status: 200, headers: { 'content-type': 'audio/wav' },
    }));
    vi.stubGlobal('fetch', response);
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', voice: {
      ttsBaseUrl: 'https://tts.example', ttsProtocol: 'openai', autoSend: false,
    } });
    const service = serviceContext();
    const runtime = mediaRuntime();
    modules.voice.registerVoiceTools(service.ctx, config.voice, config.sendFile, config.cwd, logger,
      runtime.tasks, runtime.mediaSender, runtime.targetForAgent, runtime.notifyFailure);
    const result = await service.definitions.get('qq_voice_say')?.execute?.({ text: '同步语音' }, {
      signal: new AbortController().signal, agent: { id: 'agent-1' },
    });

    expect(result).toMatchObject({ sent: false, path: expect.stringMatching(/voice-.*\.wav$/) });
    expect(response).toHaveBeenCalledOnce();
    expect(runtime.mediaSender.sendVoice).not.toHaveBeenCalled();
  });

  it('transcribes external ASR responses and trusts QQ-native transcripts without an external request', async () => {
    const directory = tempDirectory();
    const modules = await loadMediaModules(directory);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ text: '外部识别文本' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', voice: {
      asrBaseUrl: 'https://asr.example', asrApiKey: 'secret', asrModel: 'whisper-test',
    } });
    const transcript = await modules.asr.transcribe(modules.asr.asrSettings(config.voice),
      new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }), 'sample.wav', new AbortController().signal,
      { language: 'zh', prompt: '保留专有名词' });
    const nativeMessage = {
      kind: 'group',
      senderId: 'member',
      content: '',
      messageId: 'voice-message',
      timestamp: new Date().toISOString(),
      groupOpenid: 'group',
      attachments: [{ content_type: 'audio/silk', url: 'https://qq.example/voice.silk', filename: 'voice.silk', asr_refer_text: 'QQ 原生识别文本' }],
      replyTarget: { scope: 'group', targetId: 'group' },
    } as const;
    const middleware = modules.attachment.attachmentProcessor(config, logger);
    await middleware({ message: nativeMessage, state: {}, signal: new AbortController().signal } as never, async () => undefined);

    expect(transcript).toBe('外部识别文本');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://asr.example/audio/transcriptions');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: { authorization: 'Bearer secret' },
      method: 'POST',
    });
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBeInstanceOf(FormData);
    expect(nativeMessage.attachments[0].asr_refer_text).toBe('QQ 原生识别文本');
  });
});
