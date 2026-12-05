import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { ConfigSchema } from '../config.ts';
import type { Logger } from '../types.ts';
import { findMemePackRoot, listMemes, registerMemeTool, resolveMemeRoot } from './meme-tool.ts';

const logger: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const directories: string[] = [];
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'qqbot-suite-meme-'));
  directories.push(directory);
  return directory;
}

function addImage(root: string, tag: string, name: string): string {
  const folder = join(root, 'memes', tag);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  writeFileSync(path, PNG);
  return path;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (directories.length) {
    const directory = directories.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

describe('qqbot_send_meme', () => {
  it('finds a package-bundled pack below the aggregate memes directory', () => {
    const packageMemes = join(temporaryDirectory(), 'node_modules', 'dsh-meme', 'memes');
    const pack = join(packageMemes, 'dafeiyu-001');
    mkdirSync(join(pack, 'memes', 'happy'), { recursive: true });
    writeFileSync(join(pack, 'memes', 'happy', 'ok.jpg'), 'image');
    expect(findMemePackRoot(packageMemes)).toBe(pack);
    expect(resolveMemeRoot(packageMemes)).toBe(pack);
  });

  it('discovers DSH meme pack roots and enumerates image-only pack entries', () => {
    const dshHome = temporaryDirectory();
    const pack = join(dshHome, 'meme-packs', 'test-pack');
    const image = addImage(pack, 'happy', 'smile.png');
    writeFileSync(join(dshHome, 'dsh-expression.json'), JSON.stringify({ enabledPacks: ['test-pack'] }));

    expect(resolveMemeRoot('', dshHome)).toBe(pack);
    expect(listMemes(pack)).toEqual([{ tag: 'happy', path: image }]);
  });

  it('selects a tagged meme and delegates sending to qqbot_send_file', async () => {
    const root = temporaryDirectory();
    const pack = join(root, 'pack');
    const allowed = addImage(pack, 'happy', 'smile.png');
    addImage(pack, 'sad', 'tears.png');
    const definitions = new Map<string, { execute?: (args: unknown, exec: { signal: AbortSignal; agent?: unknown }) => Promise<Record<string, unknown>> }>();
    const execute = vi.fn(async () => ({ isError: false }));
    const tools = {
      register(definition: unknown) {
        const value = definition as { name: string; execute?: (args: unknown, exec: { signal: AbortSignal; agent?: unknown }) => Promise<Record<string, unknown>> };
        definitions.set(value.name, value);
      },
      get(name: string) { return name === 'qqbot_send_file' ? {} : definitions.get(name); },
      execute,
    };
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', meme: {
      enabled: true, packDir: pack, chance: 1, maxRecent: 1,
    } });

    registerMemeTool({ get: name => name === 'tools' ? tools : undefined } as unknown as Context,
      config.meme, { restrictPaths: false, extraRoots: [] } as typeof config.sendFile,
      root, logger);
    const tool = definitions.get('qqbot_send_meme');
    const result = await tool?.execute?.({ tag: 'happy' }, { signal: new AbortController().signal, agent: { id: 'agent-a' } });

    expect(result).toMatchObject({ sent: true, reason: 'ok', path: allowed, tag: 'happy' });
    expect(basename(String(result?.path))).toBe('smile.png');
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({
      name: 'qqbot_send_file',
      arguments: { file_path: allowed },
      agent: { id: 'agent-a' },
    }));
  });

  it('respects the configured probability and reports an empty pack', async () => {
    const root = temporaryDirectory();
    const definitions = new Map<string, { execute?: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>> }>();
    const tools = { register(definition: unknown) { const value = definition as { name: string; execute?: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>> }; definitions.set(value.name, value); } };
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', meme: {
      enabled: true, packDir: root, chance: 0, maxRecent: 3,
    } });
    registerMemeTool({ get: name => name === 'tools' ? tools : undefined } as unknown as Context,
      config.meme, config.sendFile, root, logger);
    const tool = definitions.get('qqbot_send_meme');
    expect(await tool?.execute?.({}, { signal: new AbortController().signal })).toMatchObject({ sent: false, reason: 'chance' });

    const all = ConfigSchema({ appId: 'bot', appSecret: 'test', meme: { enabled: true, packDir: root, chance: 1 } });
    const second = new Map<string, { execute?: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>> }>();
    const secondTools = { register(definition: unknown) { const value = definition as { name: string; execute?: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>> }; second.set(value.name, value); } };
    registerMemeTool({ get: name => name === 'tools' ? secondTools : undefined } as unknown as Context,
      all.meme, all.sendFile, root, logger);
    const empty = await second.get('qqbot_send_meme')?.execute?.({}, { signal: new AbortController().signal });
    expect(empty).toMatchObject({ sent: false, reason: 'empty' });
  });

  it('reports blocked images separately and sends after the pack is allowed', async () => {
    const workspace = temporaryDirectory();
    const pack = temporaryDirectory();
    const image = addImage(pack, 'happy', 'ok.png');
    let definition: { execute: (args: unknown, exec: { signal: AbortSignal }) => Promise<Record<string, unknown>> };
    const execute = vi.fn(async () => ({ isError: false }));
    const tools = {
      register(value: unknown) { definition = value as typeof definition; },
      get() { return {}; },
      execute,
    };
    const config = ConfigSchema({ appId: 'bot', appSecret: 'test', meme: { packDir: pack, chance: 1 } });
    registerMemeTool({ get: () => tools } as unknown as Context, config.meme, config.sendFile, workspace, logger);
    const exec = { signal: new AbortController().signal };
    expect(await definition!.execute({}, exec)).toMatchObject({ sent: false, reason: 'path-denied' });
    expect(execute).not.toHaveBeenCalled();

    registerMemeTool({ get: () => tools } as unknown as Context,
      config.meme, { ...config.sendFile, extraRoots: [pack] }, workspace, logger);
    expect(await definition!.execute({}, exec)).toMatchObject({ sent: true, path: image });
    expect(execute).toHaveBeenCalledOnce();
  });
});
