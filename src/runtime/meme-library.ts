import type { Context } from '@deepseek-ai/cordis';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { findMemePackRoot, listMemes, resolveMemeRoot } from '../media/meme-tool.ts';
import { getProfileDir } from '../shared/index.ts';
import type { MemeLibraryStatus } from '../shared/rpc-protocol.ts';

interface BundleResult {
  application: string;
  error?: unknown;
  packageResult?: { exitCode: number | null };
}

interface PluginManager {
  installBundle(spec: string, options?: { requestId?: string }): Promise<BundleResult>;
}

export interface MemeLibraryProvider {
  status(packDir?: string): Promise<MemeLibraryStatus>;
  prepare(packDir?: string): Promise<MemeLibraryStatus>;
}

interface MemeLibraryOptions {
  profileDir(): string | null;
  manager(): PluginManager | undefined;
}

function packageRoot(profileDir: string | null): string | undefined {
  if (!profileDir) return;
  try {
    const entry = createRequire(join(profileDir, 'package.json')).resolve('dsh-meme');
    const root = dirname(entry);
    const manifest = join(root, 'package.json');
    const metadata = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown };
    if (metadata.name === 'dsh-meme') return root;
  } catch {
    // The dependency may be absent or its install may still be in progress.
  }
  return;
}

function failureMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object') {
    const value = error as { diagnostic?: unknown; message?: unknown; code?: unknown };
    for (const item of [value.diagnostic, value.message, value.code]) {
      if (typeof item === 'string' && item) return item;
    }
  }
  return '宿主未返回具体原因，请在 DSH 插件页查看安装结果。';
}

/** Package writes stay with the Desktop manager so its lock, rollback and HMR remain authoritative. */
export function createMemeLibraryProvider(ctx: Context): MemeLibraryProvider {
  return memeLibraryProvider({
    profileDir: () => {
      const current = ctx.get('profileContext') as { dir?: unknown } | undefined;
      return typeof current?.dir === 'string' && isAbsolute(current.dir) ? current.dir : getProfileDir();
    },
    manager: () => ctx.get('pluginManager') as PluginManager | undefined,
  });
}

/** The options seam also allows exercising missing-package installs without changing a real profile. */
export function memeLibraryProvider(options: MemeLibraryOptions): MemeLibraryProvider {
  let pending: Promise<BundleResult> | undefined;
  const status = async (configured = ''): Promise<MemeLibraryStatus> => {
    const installedRoot = packageRoot(options.profileDir());
    const selected = configured.trim() ? findMemePackRoot(resolveMemeRoot(configured)) : undefined;
    const bundled = installedRoot ? findMemePackRoot(join(installedRoot, 'memes')) : undefined;
    const discovered = installedRoot ? bundled : findMemePackRoot(resolveMemeRoot(''));
    const packDir = selected ?? discovered ?? '';
    const imageCount = packDir ? listMemes(packDir).length : 0;
    const installed = installedRoot !== undefined;
    return {
      installed,
      canInstall: typeof options.manager()?.installBundle === 'function',
      packDir,
      imageCount,
      message: !installed ? (typeof options.manager()?.installBundle === 'function'
        ? '启用表情包后会自动安装 dsh-meme，并配置图库。'
        : '当前运行时未提供插件安装服务，请在 DSH 插件页安装 dsh-meme。')
        : imageCount ? `dsh-meme 已安装，找到 ${imageCount} 张表情包。`
        : 'dsh-meme 已安装，尚未找到可用图库，请检查图库目录。',
    };
  };

  return {
    status,
    async prepare(configured = '') {
      let before = await status(configured);
      let application: string | undefined;
      if (!before.installed) {
        const manager = options.manager();
        if (!manager?.installBundle) throw new Error('DSH 插件安装服务不可用，请在 DSH 插件页安装 dsh-meme 后重试。');
        // Repeated clicks share the same operation. The host owns cancellation and partial-install recovery.
        pending ??= manager.installBundle('dsh-meme', { requestId: `qqbot-meme-${randomUUID()}` });
        let result: BundleResult;
        const operation = pending;
        try { result = await operation; }
        finally { if (pending === operation) pending = undefined; }
        application = result.application;
        if (result.application === 'failed' || (result.packageResult?.exitCode != null && result.packageResult.exitCode !== 0)) {
          throw new Error(`dsh-meme 安装失败。${failureMessage(result.error)}`);
        }
        before = await status(configured);
      }
      if (!before.installed) throw new Error('尚未确认 dsh-meme 安装完成，请刷新检测结果后重试。');
      if (!before.imageCount) throw new Error('dsh-meme 已安装，但图库内没有可发送的图片，请在 DSH 表情包设置中安装图库。');
      return { ...before, ...(application ? { application } : {}), message: application === 'restart-required'
        ? 'dsh-meme 已安装，图库配置已填入，请保存并重启 DSH。'
        : '图库配置已填入，请保存后使用。' };
    },
  };
}
