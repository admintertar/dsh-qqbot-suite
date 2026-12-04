#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMap, isSeq, parseDocument } from 'yaml';
import { mediaFetch } from '../../../../lib/media/system-proxy.js';
import { readLimited } from '../../../../lib/media/service-http.js';

function usage() {
  return [
    'Usage:',
    '  node .dsh/skills/fish-audio-tts/scripts/fish_tts.mjs --text "要念的文本" [--out output.mp3] [--profile desktop] [--speed 0.95]',
    '',
    'The script reads the Fish Audio provider, API key, model, voice, and format from the selected DSH profile.',
  ].join('\n');
}

export function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') return { help: true };
    if (!['--text', '--out', '--profile', '--speed'].includes(argument)) {
      throw new Error(`Unknown option: ${argument}\n\n${usage()}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${argument}.`);
    values[argument.slice(2)] = value;
    index += 1;
  }
  if (!values.text?.trim()) throw new Error(`--text is required.\n\n${usage()}`);
  return values;
}

function profileName(options) {
  const name = options.profile ?? process.env.DSH_PROFILE ?? 'desktop';
  if (!/^[a-zA-Z0-9._-]+$/.test(name) || name === '.' || name === '..') {
    throw new Error('Invalid DSH profile name.');
  }
  return name;
}

export async function readVoiceConfig(options) {
  const dshHome = resolve(process.env.DSH_HOME || resolve(homedir(), '.dsh'));
  const profile = profileName(options);
  const profileDirectory = resolve(dshHome, 'profiles', profile);
  const patchPath = resolve(profileDirectory, 'cordis.patch.yml');
  if (!patchPath.startsWith(profileDirectory + sep)) throw new Error('Invalid DSH profile path.');

  let patch;
  try {
    const document = parseDocument(await readFile(patchPath, 'utf8'), {
      customTags: [{
        tag: 'tag:yaml.org,2002:js',
        resolve: source => source,
        stringify: item => String(item.value),
      }],
    });
    if (document.errors.length > 0) throw document.errors[0];
    const root = document.contents;
    patch = isSeq(root) ? root.items.map(item => isMap(item) ? item.toJSON() : null) : [];
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot read DSH profile configuration for "${profile}": ${detail}`);
  }

  const entries = Array.isArray(patch) ? patch : [];
  const plugin = entries.find(entry => entry?.id === 'im-qqbot' || entry?.name === 'dsh-qqbot-suite');
  const voice = plugin?.config?.voice;
  if (!voice) throw new Error(`The QQ Bot Suite voice settings were not found in profile "${profile}".`);
  if (voice.ttsProvider !== 'fish-audio' && voice.ttsProtocol !== 'fish-audio') {
    throw new Error(`Profile "${profile}" is not configured to use Fish Audio for TTS.`);
  }
  const apiKey = typeof voice.ttsApiKey === 'string' ? voice.ttsApiKey.trim() : '';
  if (!apiKey) throw new Error(`No Fish Audio TTS API key is saved in profile "${profile}".`);
  const baseUrl = typeof voice.ttsBaseUrl === 'string' ? voice.ttsBaseUrl.trim().replace(/\/+$/, '') : '';
  if (!baseUrl) throw new Error('The Fish Audio TTS endpoint is empty in the profile settings.');
  const format = typeof voice.ttsFormat === 'string' ? voice.ttsFormat.trim().toLowerCase() : 'mp3';
  if (!['wav', 'mp3', 'opus'].includes(format)) throw new Error(`Unsupported Fish Audio format in profile settings: ${format}`);

  return {
    apiKey,
    baseUrl,
    model: typeof voice.ttsModel === 'string' && voice.ttsModel.trim() ? voice.ttsModel.trim() : 's3-pro',
    voice: typeof voice.ttsVoice === 'string' ? voice.ttsVoice.trim() : '',
    format,
    profile,
  };
}

export async function main(argv = process.argv.slice(2), dependencies = { fetch: mediaFetch }) {
  const options = parseArguments(argv);
  if (options.help) {
    console.log(usage());
    return;
  }

  const config = await readVoiceConfig(options);
  const speed = options.speed === undefined ? undefined : Number(options.speed);
  if (speed !== undefined && (!Number.isFinite(speed) || speed < 0.5 || speed > 2)) {
    throw new Error('--speed must be a number between 0.5 and 2.');
  }
  const outputPath = resolve(options.out ?? `fish-audio-${Date.now()}.${config.format}`);
  const response = await dependencies.fetch(`${config.baseUrl}/tts`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(180_000),
    headers: {
      authorization: `Bearer ${config.apiKey}`,
      'content-type': 'application/json',
      model: config.model,
    },
    body: JSON.stringify({
      text: options.text.trim(),
      format: config.format,
      ...(config.voice ? { reference_id: config.voice } : {}),
      ...(speed === undefined ? {} : { prosody: { speed } }),
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Fish Audio returned HTTP ${response.status}. Check the provider response and profile configuration.`);
  }

  const bytes = await readLimited(response, 25 * 1024 * 1024);
  if (bytes.length === 0) throw new Error('Fish Audio returned an empty audio file.');
  await writeFile(outputPath, bytes, { flag: 'wx' });
  console.log(`Saved ${basename(outputPath)} (${bytes.length} bytes) using DSH profile "${config.profile}".`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
