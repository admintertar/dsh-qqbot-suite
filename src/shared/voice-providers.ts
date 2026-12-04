export const builtinVoiceProviders = [
  { value: 'aliyun-token-plan', label: '阿里云 Token Plan' },
  { value: 'volc-plan', label: '火山方舟 Agent Plan' },
  { value: 'fish-audio', label: 'Fish Audio' },
] as const;

type BuiltinProvider = typeof builtinVoiceProviders[number]['value'];

/** Existing installations may still use a retired preset. Show its real name until explicitly switched. */
export function voiceProviderOptions(current: string) {
  const options: { value: string; label: string; disabled?: boolean }[] = [...builtinVoiceProviders, { value: 'custom', label: '自定义端点' }];
  const legacyNames: Record<string, string> = { openai: 'OpenAI', volcengine: '火山引擎独立语音', 'gpt-sovits': 'GPT-SoVITS' };
  if (Object.hasOwn(legacyNames, current)) options.push({ value: current, label: `${legacyNames[current]}（原配置）`, disabled: true });
  return options;
}

/** Defaults applied only when the user selects a new provider. */
export const ttsPresets = {
  'aliyun-token-plan': { ttsProtocol: 'aliyun-token-plan', ttsBaseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer', ttsModel: 'qwen-audio-3.0-tts-plus', ttsVoice: 'longanhuan_v3.6', ttsFormat: 'mp3' },
  'volc-plan': { ttsProtocol: 'volcengine', ttsBaseUrl: 'https://openspeech.bytedance.com/api/v3/plan', ttsModel: 'seed-tts-2.0', ttsVoice: 'zh_female_vv_uranus_bigtts', ttsFormat: 'mp3' },
  'fish-audio': { ttsProtocol: 'fish-audio', ttsBaseUrl: 'https://api.fish.audio/v1', ttsModel: 's3-pro', ttsVoice: '', ttsFormat: 'mp3' },
} as const satisfies Record<BuiltinProvider, object>;

export const asrPresets = {
  'aliyun-token-plan': { asrBaseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation', asrModel: 'qwen-audio-3.0-asr-flash' },
  'volc-plan': { asrBaseUrl: 'wss://openspeech.bytedance.com/api/v3/plan', asrModel: 'volc.seedasr.sauc.duration' },
  'fish-audio': { asrBaseUrl: 'https://api.fish.audio/v1', asrModel: 'transcribe-1' },
} as const satisfies Record<BuiltinProvider, object>;

export function isBuiltinVoiceProvider(value: string): value is BuiltinProvider {
  return Object.hasOwn(ttsPresets, value);
}
