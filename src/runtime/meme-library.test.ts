import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memeLibraryProvider } from './meme-library.ts';

const directories: string[] = [];

function profileDirectory(): string {
  const profile = mkdtempSync(join(tmpdir(), 'qqbot-meme-profile-'));
  directories.push(profile);
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'fixture-profile' }));
  return profile;
}

function installMemePackage(profile: string): string {
  const pack = join(profile, 'node_modules', 'dsh-meme', 'memes', 'dafeiyu-001');
  mkdirSync(join(pack, 'memes', 'happy'), { recursive: true });
  writeFileSync(join(profile, 'node_modules', 'dsh-meme', 'package.json'), JSON.stringify({ name: 'dsh-meme' }));
  writeFileSync(join(profile, 'node_modules', 'dsh-meme', 'index.js'), '');
  writeFileSync(join(pack, 'memes', 'happy', 'ok.jpg'), 'image');
  return pack;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (directories.length) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

describe('meme library provider', () => {
  it('installs a missing dependency through the host and discovers the bundled pack', async () => {
    const profile = profileDirectory();
    const installBundle = vi.fn(async (spec: string) => {
      expect(spec).toBe('dsh-meme');
      installMemePackage(profile);
      return { application: 'applied' };
    });
    const provider = memeLibraryProvider({ profileDir: () => profile, manager: () => ({ installBundle }) });

    const before = await provider.status();
    expect(before).toMatchObject({ installed: false, canInstall: true });
    await expect(provider.prepare()).resolves.toMatchObject({
      installed: true, application: 'applied', imageCount: 1,
      packDir: join(profile, 'node_modules', 'dsh-meme', 'memes', 'dafeiyu-001'),
    });
    expect(installBundle).toHaveBeenCalledTimes(1);
  });

  it('does not claim configuration is ready if the installed package has no images', async () => {
    const profile = profileDirectory();
    const installBundle = vi.fn(async () => {
      mkdirSync(join(profile, 'node_modules', 'dsh-meme', 'memes'), { recursive: true });
      writeFileSync(join(profile, 'node_modules', 'dsh-meme', 'package.json'), JSON.stringify({ name: 'dsh-meme' }));
      writeFileSync(join(profile, 'node_modules', 'dsh-meme', 'index.js'), '');
      return { application: 'applied' };
    });
    const provider = memeLibraryProvider({ profileDir: () => profile, manager: () => ({ installBundle }) });

    await expect(provider.prepare(join(profile, 'custom-empty'))).rejects.toThrow('dsh-meme 已安装');
  });

  it('shares an in-flight host installation across concurrent enable requests', async () => {
    const profile = profileDirectory();
    let finishInstall: ((value: { application: string }) => void) | undefined;
    const installBundle = vi.fn(() => new Promise<{ application: string }>(resolve => { finishInstall = resolve; }));
    const provider = memeLibraryProvider({ profileDir: () => profile, manager: () => ({ installBundle }) });

    const first = provider.prepare();
    const second = provider.prepare();
    await Promise.resolve();
    await Promise.resolve();
    expect(installBundle).toHaveBeenCalledTimes(1);
    installMemePackage(profile);
    finishInstall?.({ application: 'applied' });
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
  });
});
