import type { VoiceConfig } from '../config.ts';

export function voiceEndpoint(config: VoiceConfig, kind: 'tts' | 'asr') {
  const env = `DSH_VOICE_${kind.toUpperCase()}`;
  const custom = (config[`${kind}Provider`] ?? 'custom') === 'custom';
  const envBase = custom ? (process.env[`${env}_BASE`] ?? '').trim().replace(/\/+$/, '') : '';
  const base = config[`${kind}BaseUrl`].trim().replace(/\/+$/, '') || envBase;
  // Legacy environment credentials form a pair. Never send them to a UI-selected destination.
  const key = config[`${kind}ApiKey`].trim() || (envBase && base === envBase ? process.env[`${env}_KEY`]?.trim() : '') || '';
  return { base, key };
}
