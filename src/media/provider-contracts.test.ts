import { gzipSync } from 'node:zlib';
import { promises as dns } from 'node:dns';
import { afterEach, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../config.ts';
import { asrSettings, transcribe } from './asr.ts';
import { volcTts } from './volc-voice.ts';
import { parsePlanAsrReply } from './volc-plan-asr.ts';
import { executeFileSender } from './file-dispatch.ts';
import { asrPresets, ttsPresets, voiceProviderOptions } from '../shared/voice-providers.ts';
import { aliyunTokenPlanTts } from './aliyun-token-plan.ts';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('offers three named TTS/ASR providers and preserves the selected retired provider', () => {
  const expected = ['aliyun-token-plan', 'volc-plan', 'fish-audio'];
  expect(Object.keys(ttsPresets)).toEqual(expected);
  expect(Object.keys(asrPresets)).toEqual(expected);
  expect(voiceProviderOptions('custom').map(option => option.value)).toEqual([...expected, 'custom']);
  expect(voiceProviderOptions('volcengine').at(-1)).toMatchObject({ value: 'volcengine', disabled: true });
});

it('posts Token Plan TTS and downloads the signed audio without the plan credential', async () => {
  const preset = ttsPresets['aliyun-token-plan'];
  const signal = new AbortController().signal;
  const signed = 'https://voice.example/result.mp3?sig=test';
  vi.spyOn(dns, 'resolve4').mockResolvedValue(['203.0.113.37']);
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ output: { audio: { url: signed } } }))
    .mockResolvedValueOnce(new Response('audio'));
  vi.stubGlobal('fetch', fetcher);
  const audio = await aliyunTokenPlanTts(preset.ttsBaseUrl, 'sk-sp-test', preset.ttsModel, '你好', preset.ttsVoice, preset.ttsFormat, signal, 1024);
  expect(audio.toString()).toBe('audio');
  const [url, request] = fetcher.mock.calls[0]!;
  expect(url).toBe('https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
  expect(request.headers.authorization).toBe('Bearer sk-sp-test');
  expect(JSON.parse(request.body)).toEqual({ model: 'qwen-audio-3.0-tts-plus', input: { text: '你好', voice: 'longanhuan_v3.6', format: 'mp3', sample_rate: 22050 } });
  expect(fetcher.mock.calls[1]).toEqual([signed, expect.objectContaining({ signal, redirect: 'error' })]);
  expect(fetcher.mock.calls[1]![1]).not.toHaveProperty('headers');
});

it.each([{ text: '转写' }, { sentence: { text: '转写' } }])('sends Token Plan ASR audio as a data URI and reads the transcript', async output => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ output }));
  vi.stubGlobal('fetch', fetcher);
  const voice = ConfigSchema({ voice: { ...asrPresets['aliyun-token-plan'], asrProvider: 'aliyun-token-plan', asrApiKey: 'sk-sp-test' } }).voice;
  const signal = new AbortController().signal;
  await expect(transcribe(asrSettings(voice), new Blob(['QQ']), 'voice.mp3', signal, { language: 'zh' })).resolves.toBe('转写');
  const [url, request] = fetcher.mock.calls[0]!;
  expect(url).toBe('https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
  expect(request.headers.authorization).toBe('Bearer sk-sp-test');
  expect(JSON.parse(request.body)).toEqual({ model: 'qwen-audio-3.0-asr-flash', parameters: { format: 'mp3', language_hints: ['zh'] },
    input: { messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: 'data:audio/mpeg;base64,UVE=' } }] }] } });
});

it('switching to Fish uses its ASR model header and audio field without a previous environment key', async () => {
  vi.stubEnv('DSH_VOICE_ASR_BASE', 'https://previous.example');
  vi.stubEnv('DSH_VOICE_ASR_KEY', 'previous');
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ text: '你好' })));
  vi.stubGlobal('fetch', fetcher);
  const settings = asrSettings(ConfigSchema({ voice: { ...asrPresets['fish-audio'], asrProvider: 'fish-audio' } }).voice);
  expect(settings.key).toBe('');
  await expect(transcribe({ ...settings, key: 'fixture' }, new Blob(['test']), 'fixture.wav', new AbortController().signal)).resolves.toBe('你好');
  const [url, request] = fetcher.mock.calls[0]!;
  expect(url).toBe('https://api.fish.audio/v1/asr');
  expect(request.body.has('audio')).toBe(true);
  expect(request.headers).toMatchObject({ authorization: 'Bearer fixture', model: 'transcribe-1' });
});

it.each([true, false])('decodes the documented TTS wire format for plan=%s', async plan => {
  const preset = plan ? ttsPresets['volc-plan'] : { ...ttsPresets['volc-plan'], ttsBaseUrl: 'https://openspeech.bytedance.com/api/v3' };
  const prefix = plan ? '' : 'data: ';
  const fetcher = vi.fn().mockResolvedValue(new Response(`${prefix}{"code":0,"data":"UVE="}\n${prefix}{"code":20000000}\n`));
  vi.stubGlobal('fetch', fetcher);
  const result = await volcTts(preset.ttsBaseUrl, 'fixture', preset.ttsModel, '你好', preset.ttsVoice, 'mp3', new AbortController().signal, 4096, plan);
  expect(result.toString()).toBe('QQ');
  expect(fetcher.mock.calls[0]![0]).toBe(`https://openspeech.bytedance.com/api/v3/${plan ? 'plan/tts/unidirectional' : 'tts/unidirectional/sse'}`);
});

it('reads the Agent Plan ASR terminal flag and compressed transcript', () => {
  const json = gzipSync(Buffer.from(JSON.stringify({ result: { text: '你好' } })));
  const header = Buffer.from([0x11, 0x93, 0x11, 0, 0xff, 0xff, 0xff, 0xfe, 0, 0, 0, 0]);
  header.writeUInt32BE(json.length, 8);
  expect(parsePlanAsrReply(Buffer.concat([header, json]))).toEqual({ final: true, text: '你好' });
  expect(() => parsePlanAsrReply(header)).toThrow();
});

it('keeps file delivery on the same agent in a desktop tool batch', async () => {
  const agent = {}, signal = new AbortController().signal;
  const execute = vi.fn().mockResolvedValue({ results: [{ result: { isError: false } }] });
  await expect(executeFileSender({ setExecutor() {}, execute }, { name: 'qqbot_send_file', callId: 'id', agent, arguments: { file_path: '/fixture' }, signal })).resolves.toEqual({ isError: false });
  expect(execute).toHaveBeenCalledWith({ agent, signal, calls: [{ type: 'tool-call', name: 'qqbot_send_file', id: 'id', arguments: '{"file_path":"/fixture"}' }] });
});
