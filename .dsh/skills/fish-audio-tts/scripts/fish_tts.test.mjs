import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, readVoiceConfig } from './fish_tts.mjs';

const originalDshHome = process.env.DSH_HOME;
const profileRoots = [];

async function profileWith(content) {
  const root = await mkdtemp(join(tmpdir(), 'qqsuite-fish-profile-'));
  profileRoots.push(root);
  const directory = join(root, 'profiles', 'desktop');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'cordis.patch.yml'), content);
  process.env.DSH_HOME = root;
  return root;
}

afterEach(async () => {
  if (originalDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = originalDshHome;
  while (profileRoots.length > 0) {
    const root = profileRoots.pop();
    if (root) await rm(root, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe('Fish Audio standalone script', () => {
  it('reads the saved Fish configuration and synthesizes without printing its key', async () => {
    const root = await profileWith([
      '- id: im-qqbot',
      '  config:',
      '    voice:',
      '      ttsProvider: fish-audio',
      '      ttsProtocol: fish-audio',
      '      ttsBaseUrl: https://api.fish.audio/v1',
      '      ttsApiKey: fish-test-secret',
      '      ttsModel: s3-pro-free',
      '      ttsVoice: reference-id',
      '      ttsFormat: mp3',
    ].join('\n'));
    const output = join(root, 'voice.mp3');
    const fetch = vi.fn(async (_url, options) => {
      expect(options.headers.authorization).toBe('Bearer fish-test-secret');
      expect(options.headers.model).toBe('s3-pro-free');
      expect(JSON.parse(options.body)).toMatchObject({
        text: '[happy] 你好', format: 'mp3', reference_id: 'reference-id',
      });
      return new Response(Buffer.from('fixture-audio'), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await main(['--text', '[happy] 你好', '--out', output], { fetch });

    expect(fetch).toHaveBeenCalledOnce();
    expect(await readFile(output)).toEqual(Buffer.from('fixture-audio'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('using DSH profile "desktop"'));
    expect(JSON.stringify(log.mock.calls)).not.toContain('fish-test-secret');
  });

  it('rejects profiles that do not select Fish Audio and does not reveal credentials', async () => {
    await profileWith([
      '- id: im-qqbot',
      '  config:',
      '    voice:',
      '      ttsProvider: custom',
      '      ttsApiKey: fish-hidden-key',
      '      ttsBaseUrl: https://tts.example',
    ].join('\n'));

    await expect(readVoiceConfig({})).rejects.toThrow('not configured to use Fish Audio');
    await expect(readVoiceConfig({})).rejects.not.toThrow('fish-hidden-key');
  });
});
