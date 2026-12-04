import { mediaFetch } from './system-proxy.ts';
import { readLimited } from './service-http.ts';
import { downloadMediaBytes } from '../transport/attachment.ts';

async function requestOutput(endpoint: string, key: string, body: object, signal: AbortSignal) {
  if (!key) throw new Error('请填写阿里云 Token Plan 专属 API Key（sk-sp-）。');
  const response = await mediaFetch(endpoint, {
    method: 'POST', signal, redirect: 'error',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`阿里云 Token Plan 语音请求失败（HTTP ${response.status}）。`);
  const payload = JSON.parse((await readLimited(response, 1024 * 1024)).toString()) as {
    output?: { audio?: { url?: unknown }; text?: unknown; sentence?: { text?: unknown } };
  };
  return payload?.output;
}

/** Token Plan TTS returns a short-lived audio URL instead of streaming audio bytes. */
export async function aliyunTokenPlanTts(
  endpoint: string,
  key: string,
  model: string,
  text: string,
  voice: string,
  format: string,
  signal: AbortSignal,
  limit: number,
): Promise<Buffer> {
  if (!['mp3', 'wav', 'opus'].includes(format)) throw new Error('阿里云 Token Plan TTS 支持 mp3、wav、opus。');
  const output = await requestOutput(endpoint, key, { model, input: { text, voice, format, sample_rate: 22050 } }, signal);
  const audioUrl = output?.audio?.url;
  if (typeof audioUrl !== 'string' || !audioUrl) throw new Error('阿里云 Token Plan 没有返回音频地址。');
  // The signed media URL carries its own authorization. Never forward the plan key.
  const bytes = await downloadMediaBytes(audioUrl, limit, signal, mediaFetch);
  if (!bytes.length) throw new Error('阿里云 Token Plan 返回的音频为空。');
  return bytes;
}

const audioMime = new Map(Object.entries({
  wav: 'audio/wav', mp3: 'audio/mpeg', opus: 'audio/opus', aac: 'audio/aac', amr: 'audio/amr',
  flac: 'audio/flac', m4a: 'audio/mp4', ogg: 'audio/ogg', webm: 'audio/webm',
}));

export async function aliyunTokenPlanAsr(endpoint: string, key: string, model: string, file: Blob,
  filename: string, signal: AbortSignal, language?: string): Promise<string> {
  const extension = filename.split('.').pop()?.toLowerCase() ?? '';
  const mimeType = file.type.split(';')[0];
  const format = audioMime.has(extension) ? extension : [...audioMime].find(([, mime]) => mime === mimeType)?.[0];
  if (!format) throw new Error('阿里云 Token Plan ASR 需要 WAV、MP3、Opus 等支持的音频格式。');
  const data = `data:${audioMime.get(format)};base64,${Buffer.from(await file.arrayBuffer()).toString('base64')}`;
  const output = await requestOutput(endpoint, key, {
    model,
    input: { messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data } }] }] },
    parameters: { format, ...(language ? { language_hints: [language] } : {}) },
  }, signal);
  const text = [output?.text, output?.sentence?.text].find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  if (!text) throw new Error('阿里云 Token Plan 没有返回识别文本。');
  return text.trim();
}
