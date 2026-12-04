import { mediaFetch } from './system-proxy.ts';
import { suiteTool } from './suite-tools.ts';
import { volcTts } from './volc-voice.ts';
import { aliyunTokenPlanTts } from './aliyun-token-plan.ts';
import { voiceEndpoint } from './voice-credentials.ts';
import { grantMedia } from './group-media.ts';
import { executeFileSender } from './file-dispatch.ts';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { VoiceConfig, SendFileConfig } from '../config.ts';
import { MEDIA_ROOT } from './media-cleaner.ts';
import { asrSettings, transcribe, MAX_AUDIO_BYTES } from './asr.ts';
import { readLimited } from './service-http.ts';
import type { Logger } from '../types.ts';
import { isPathAllowed, resolveAgentCwd } from './send-media.ts';

interface ToolRegistry {
  register(definition: unknown): unknown;
  execute?(options: {
    callId: string;
    name: string;
    arguments: Record<string, unknown>;
    agent?: unknown;
    signal: AbortSignal;
  }): Promise<{ isError?: boolean; error?: { message?: string } }>;
  get?(name: string): unknown;
}

interface VoiceArguments {
  text?: unknown;
  audio?: unknown;
  language?: unknown;
  prompt?: unknown;
  model?: unknown;
  speed?: unknown;
  voice?: unknown;
  send?: unknown;
  reply?: unknown;
}

const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.opus', '.aac', '.amr', '.silk', '.slk', '.m4a', '.flac', '.webm']);
const TTS_FORMATS = new Set(['wav', 'mp3', 'opus', 'aac', 'flac']);

function apiUrl(base: string, path: string): string {
  return `${base.trim().replace(/\/+$/, '')}${path}`;
}

function abortSignal(timeoutMs: number, parent: AbortSignal): AbortSignal {
  return AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]);
}

function mimeFor(path: string): string {
  switch (extname(path).toLowerCase()) {
    case '.mp3': return 'audio/mpeg';
    case '.wav': return 'audio/wav';
    case '.ogg': return 'audio/ogg';
    case '.opus': return 'audio/opus';
    case '.aac': return 'audio/aac';
    case '.amr': return 'audio/amr';
    case '.silk':
    case '.slk': return 'audio/silk';
    case '.m4a': return 'audio/mp4';
    case '.flac': return 'audio/flac';
    case '.webm': return 'audio/webm';
    default: return 'application/octet-stream';
  }
}

function renderText(textOf: (result: unknown) => string) {
  return (_args: unknown, result: unknown): ContentBlock[] => [{ type: 'text', text: textOf(result) }];
}

async function sendGeneratedVoice(ctx: Context, path: string, args: VoiceArguments, exec: { signal: AbortSignal; agent?: unknown }, defaultSend: boolean): Promise<string | undefined> {
  if (typeof args.send === 'boolean' ? !args.send : !defaultSend) return undefined;
  const tools = ctx.get('tools') as ToolRegistry | undefined;
  if (!tools?.execute || tools.get?.('qqbot_send_file') === undefined) return 'QQ 文件发送工具尚未就绪';
  const result = await executeFileSender(tools, {
    callId: `qqbot-voice-${randomUUID()}`,
    name: 'qqbot_send_file',
    arguments: { file_path: path },
    agent: exec.agent,
    signal: exec.signal,
  });
  if (result.isError) return result.error?.message ?? 'QQ 语音发送失败';
  return undefined;
}

export function registerVoiceTools(
  ctx: Context,
  voice: VoiceConfig,
  sendFileConfig: SendFileConfig,
  cwdConfig: string | undefined,
  logger: Logger,
): void {
  if (!voice.enabled) return;
  const tools = ctx.get('tools') as ToolRegistry | undefined;
  if (tools?.register === undefined) {
    logger.warn('im-qqbot: tools 服务不可用，语音工具未注册');
    return;
  }

  const timeoutMs = Math.max(3000, Math.min(600_000, voice.timeoutMs));
  const { base: ttsBase, key: ttsKey } = voiceEndpoint(voice, 'tts');
  const ttsProtocol = voice.ttsProtocol;
  const asr = asrSettings(voice);

  tools.register(suiteTool({
    name: 'qq_voice_say',
    description: '将文本合成为语音文件并可发送到当前 QQ 会话。用于生成语音内容时使用 text 描述内容并保持普通文字回复。用于直接用语音回答用户时设置 reply=true，text 填最终回复内容，成功发送后本轮无需再发重复文字。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '需要朗读的文本。' },
        voice: { type: 'string', description: '音色或供应商音色 ID。' },
        speed: { type: 'number', description: '语速参数。' },
        send: { type: 'boolean', description: '是否发送到当前 QQ 会话。' },
        reply: { type: 'boolean', description: '是否将这条语音作为本轮对用户的直接回复。仅在语音成功发送时抑制重复文字回复。' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { path: { type: 'string' }, bytes: { type: 'integer' }, sent: { type: 'boolean' }, sendError: { type: 'string' } },
        required: ['path', 'bytes', 'sent'],
        additionalProperties: false,
      },
      render: renderText(result => {
        const value = result as { path: string; sent: boolean; sendError?: string };
        return value.sent ? `语音已生成并发送到当前会话：${value.path}`
          : `语音已生成：${value.path}${value.sendError ? `\n发送失败：${value.sendError}` : ''}`;
      }),
    },
    async execute(rawArgs: unknown, exec: { signal: AbortSignal; agent?: unknown }): Promise<Record<string, unknown>> {
      const args = rawArgs as VoiceArguments;
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      if (!text) throw new Error('qq_voice_say: text 必填。');
      if (!ttsBase) throw new Error('请配置 TTS 服务地址或设置 DSH_VOICE_TTS_BASE。');
      const extension = ttsProtocol === 'gptsovits' ? 'wav' : voice.ttsFormat.trim().toLowerCase();
      if (!TTS_FORMATS.has(extension)) throw new Error('请选择支持的 TTS 音频格式。');
      const speaker = typeof args.voice === 'string' ? args.voice : voice.ttsVoice;
      const signal = abortSignal(timeoutMs, exec.signal);
      const bytes = ttsProtocol === 'aliyun-token-plan'
        ? await aliyunTokenPlanTts(ttsBase, ttsKey, voice.ttsModel, text, speaker, extension, signal, MAX_AUDIO_BYTES)
        : ttsProtocol === 'volcengine'
          ? await volcTts(ttsBase, ttsKey, voice.ttsModel, text, speaker, extension, signal, MAX_AUDIO_BYTES, voice.ttsProvider === 'volc-plan')
        : await (async () => {
          const headers: Record<string, string> = { 'content-type': 'application/json' };
          if (ttsKey) headers.authorization = `Bearer ${ttsKey}`;
          const openAiProtocol = ttsProtocol === 'openai';
          const endpoint = openAiProtocol ? '/audio/speech' : '/tts';
          const fish = ttsProtocol === 'fish-audio';
          if (fish) {
            if (!['wav', 'mp3', 'opus'].includes(extension)) throw new Error('Fish Audio 支持 wav、mp3、opus。');
            headers.model = voice.ttsModel || 's3-pro';
          }
          const body = fish ? { text, format: extension, ...(speaker ? { reference_id: speaker } : {}),
            ...(typeof args.speed === 'number' ? { prosody: { speed: args.speed } } : {}) } : openAiProtocol
            ? {
              model: voice.ttsModel || process.env.DSH_VOICE_TTS_MODEL || 'tts-1',
              voice: speaker,
              input: text,
              response_format: extension,
              ...(typeof args.speed === 'number' ? { speed: args.speed } : {}),
            }
            : { text, ref: voice.ttsVoice, ...(typeof args.speed === 'number' ? { speed: args.speed } : {}) };
          const response = await mediaFetch(apiUrl(ttsBase, endpoint), {
            method: 'POST', redirect: 'error', headers, body: JSON.stringify(body), signal,
          });
          if (!response.ok) throw new Error(`语音合成失败（HTTP ${response.status}）。`);
          const bytes = await readLimited(response, MAX_AUDIO_BYTES);
          if (!bytes.length || /json|text\//i.test(response.headers.get('content-type') ?? '')) throw new Error('TTS 服务没有返回音频。');
          return bytes;
        })();
      const directory = MEDIA_ROOT;
      await mkdir(directory, { recursive: true });
      const path = join(directory, `voice-${Date.now()}-${randomUUID().slice(0, 8)}.${extension}`);
      await writeFile(path, bytes, { flag: 'wx' });
      grantMedia(exec.agent, path);
      let sendError: string | undefined;
      try {
        sendError = await sendGeneratedVoice(ctx, path, args.reply === true ? { ...args, send: true } : args, exec, voice.autoSend);
      } catch (error) {
        sendError = error instanceof Error ? error.message : String(error);
      }
      if (sendError) logger.warn(`im-qqbot: 语音发送失败: ${sendError}`);
      return { path, bytes: bytes.length, sent: sendError === undefined && (args.reply === true || (typeof args.send === 'boolean' ? args.send : voice.autoSend)), ...(sendError ? { sendError } : {}) };
    },
    timeoutMs: timeoutMs + 30_000,
  }));

  tools.register(suiteTool({
    name: 'qq_voice_stt',
    description: '使用配置的 ASR 服务将本地音频文件转写成文字。',
    parameters: {
      type: 'object',
      properties: {
        audio: { type: 'string', description: '本地音频文件绝对路径。' },
        language: { type: 'string', description: '语言提示，如 zh。' },
        prompt: { type: 'string', description: '转写提示。' },
        model: { type: 'string', description: 'ASR 模型名称。' },
      },
      required: ['audio'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { text: { type: 'string' }, model: { type: 'string' }, audio: { type: 'string' } },
        required: ['text', 'model', 'audio'],
        additionalProperties: false,
      },
      render: renderText(result => {
        const value = result as { text: string; model: string };
        return `转写完成（${value.model}）：\n${value.text}`;
      }),
    },
    async execute(rawArgs: unknown, exec: { signal: AbortSignal; agent?: unknown }): Promise<Record<string, unknown>> {
      const args = rawArgs as VoiceArguments;
      const audio = typeof args.audio === 'string' ? args.audio.trim() : '';
      if (!audio) throw new Error('qq_voice_stt: audio 必填。');
      if (!asr.base) throw new Error('请先配置 ASR 服务地址。');
      const cwd = resolveAgentCwd(cwdConfig);
      const audioPath = resolve(cwd, audio);
      if (!isPathAllowed(audioPath, sendFileConfig, cwd)) throw new Error(`音频文件不在允许的目录内：${audioPath}`);
      if (!AUDIO_EXTENSIONS.has(extname(audioPath).toLowerCase())) throw new Error('不支持此音频格式。');
      const info = await stat(audioPath);
      if (!info.isFile() || info.size > MAX_AUDIO_BYTES) throw new Error('音频文件无效或超过 25 MB。');
      const bytes = await readFile(audioPath);
      const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : asr.model;
      const text = await transcribe({ ...asr, model }, new Blob([bytes], { type: mimeFor(audioPath) }), basename(audioPath),
        abortSignal(timeoutMs, exec.signal), { language: typeof args.language === 'string' ? args.language : undefined,
          prompt: typeof args.prompt === 'string' ? args.prompt : undefined });
      return { text, model, audio: audioPath };
    },
    timeoutMs: timeoutMs + 30_000,
  }));

  tools.register(suiteTool({
    name: 'qq_voice_status',
    description: '查看 TTS、ASR 端点配置状态。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', properties: { ttsReady: { type: 'boolean' }, asrReady: { type: 'boolean' }, summary: { type: 'string' } }, required: ['ttsReady', 'asrReady', 'summary'], additionalProperties: false },
      render: renderText(result => (result as { summary: string }).summary),
    },
    async execute(): Promise<Record<string, unknown>> {
      const summary = `TTS：${ttsBase ? `已配置（${ttsProtocol}）` : '未配置'}\nASR：${asr.base ? '已配置' : '未配置地址'}\n自动发送：${voice.autoSend ? '开启' : '关闭'}`;
      return { ttsReady: Boolean(ttsBase), asrReady: Boolean(asr.base), summary };
    },
  }));

  logger.info('im-qqbot: qq_voice_say / qq_voice_stt / qq_voice_status 已注册');
}
