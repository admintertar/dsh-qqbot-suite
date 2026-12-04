import { mediaFetch } from './system-proxy.ts';
import type { VoiceConfig } from '../config.ts';
import { volcAsr } from './volc-voice.ts';
import { readLimited } from './service-http.ts';
import { voiceEndpoint } from './voice-credentials.ts';
import { planAsr } from './volc-plan-asr.ts';
import { aliyunTokenPlanAsr } from './aliyun-token-plan.ts';

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

export function asrSettings(config: VoiceConfig) {
  return {
    ...voiceEndpoint(config, 'asr'),
    model: config.asrModel,
    provider: config.asrProvider,
  };
}

export async function transcribe(settings: ReturnType<typeof asrSettings>, file: Blob, filename: string,
  signal: AbortSignal, options: { language?: string; prompt?: string } = {}): Promise<string> {
  if (!settings.base) throw new Error('请先在「语音」设置 ASR 服务地址。');
  if (!file.size || file.size > MAX_AUDIO_BYTES) throw new Error('音频为空或超过 25 MB。');
  if (settings.provider === 'aliyun-token-plan') return aliyunTokenPlanAsr(settings.base, settings.key, settings.model, file, filename, signal, options.language);
  if (settings.provider === 'volc-plan') return planAsr(settings.base, settings.key, settings.model, file, signal);
  if (settings.provider === 'volcengine') return volcAsr(settings.base, settings.key, settings.model, file, signal);
  const fish = settings.provider === 'fish-audio';
  const body = new FormData();
  body.append(fish ? 'audio' : 'file', file, filename);
  if (!fish) body.append('model', settings.model);
  if (options.language) body.append('language', options.language);
  if (!fish && options.prompt) body.append('prompt', options.prompt);
  const response = await mediaFetch(`${settings.base}/${fish ? 'asr' : 'audio/transcriptions'}`, {
    method: 'POST', body, signal, redirect: 'error',
    headers: { ...(settings.key ? { authorization: `Bearer ${settings.key}` } : {}), ...(fish ? { model: settings.model } : {}) },
  });
  if (!response.ok) throw new Error(`语音转写失败（HTTP ${response.status}）。`);
  const payload = JSON.parse((await readLimited(response, 1024 * 1024)).toString()) as { text?: unknown };
  if (typeof payload.text !== 'string' || !payload.text.trim()) throw new Error('ASR 服务没有返回文字。');
  return payload.text.trim();
}
