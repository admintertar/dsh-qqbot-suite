import { grantMedia } from "./group-media.js";
import { executeFileSender } from "./file-dispatch.js";
import { suiteTool } from "./suite-tools.js";
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { isPathAllowed, resolveAgentCwd } from "./send-media.js";
const IMAGE_EXTENSIONS = /\.(?:gif|png|jpe?g|webp|bmp)$/i;
function expandHome(path) {
    return path === '~' ? homedir() : path.startsWith('~/') || path.startsWith('~\\')
        ? resolve(homedir(), path.slice(2))
        : path;
}
function firstDirectory(files, base) {
    for (const file of files) {
        if (!file.isDirectory())
            continue;
        const root = join(base, file.name);
        try {
            if (readdirSync(join(root, 'memes')).length > 0)
                return root;
        }
        catch {
            continue;
        }
    }
    return undefined;
}
export function resolveMemeRoot(configuredPath, dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')) {
    if (configuredPath.trim()) {
        const directory = resolve(expandHome(configuredPath.trim()));
        return findMemePackRoot(directory) ?? directory;
    }
    const homes = [...new Set([dshHome, join(homedir(), '.dsh')])];
    for (const home of homes) {
        try {
            const expression = JSON.parse(readFileSync(join(home, 'dsh-expression.json'), 'utf8'));
            if (typeof expression.memeRoot === 'string' && expression.memeRoot.trim())
                return resolve(expandHome(expression.memeRoot.trim()));
            if (Array.isArray(expression.enabledPacks) && typeof expression.enabledPacks[0] === 'string') {
                const selected = join(home, 'meme-packs', expression.enabledPacks[0]);
                if (readdirSync(join(selected, 'memes')).length > 0)
                    return selected;
            }
        }
        catch {
            // Try the next DSH data root.
        }
    }
    for (const home of homes) {
        try {
            const found = firstDirectory(readdirSync(join(home, 'meme-packs'), { withFileTypes: true }), join(home, 'meme-packs'));
            if (found)
                return found;
        }
        catch {
            // Try the default pack location below.
        }
    }
    return join(homedir(), '.dsh', 'meme-packs', 'meme-pair-dict');
}
export function listMemes(root) {
    const memesRoot = join(root, 'memes');
    const entries = [];
    let tags;
    try {
        tags = readdirSync(memesRoot, { withFileTypes: true }).filter(entry => entry.isDirectory());
    }
    catch {
        return entries;
    }
    for (const tag of tags) {
        try {
            const files = readdirSync(join(memesRoot, tag.name), { withFileTypes: true });
            for (const file of files) {
                if (file.isFile() && IMAGE_EXTENSIONS.test(file.name)) {
                    entries.push({ tag: tag.name, path: join(memesRoot, tag.name, file.name) });
                }
            }
        }
        catch {
            continue;
        }
    }
    return entries;
}
/** Accept a pack directory or an installed package's aggregate memes directory. */
export function findMemePackRoot(directory) {
    const direct = listMemes(directory);
    if (direct.length)
        return resolve(directory);
    let children;
    try {
        children = readdirSync(directory);
    }
    catch {
        return undefined;
    }
    for (const child of children) {
        const candidate = join(directory, child);
        if (listMemes(candidate).length)
            return resolve(candidate);
    }
    return undefined;
}
export function registerMemeTool(ctx, meme, sendFile, cwdConfig, logger) {
    if (!meme.enabled)
        return;
    const tools = ctx.get('tools');
    if (!tools?.register) {
        logger.warn('qqbot-suite: tools 服务不可用，qqbot_send_meme 工具未注册');
        return;
    }
    const cwd = resolveAgentCwd(cwdConfig);
    const usage = new Map();
    const definition = {
        name: 'qqbot_send_meme',
        description: '从本地表情包图库挑一张并发到当前 QQ 会话。返回 sent:false 时本轮只回复文字，不要重试。',
        parameters: {
            type: 'object',
            properties: {
                tag: { type: 'string', description: '情绪分类，例如 happy、sad、angry 或 confused。' },
                query: { type: 'string', description: '按图片文件名关键词筛选。' },
                target: { type: 'string', description: '可选发送目标，格式 c2c:openid 或 group:openid。' },
            },
            additionalProperties: false,
        },
        output: {
            schema: {
                type: 'object',
                properties: { sent: { type: 'boolean' }, reason: { type: 'string' }, path: { type: 'string' }, tag: { type: 'string' }, hint: { type: 'string' } },
                required: ['sent', 'reason'],
                additionalProperties: true,
            },
            render: (_args, result) => {
                const value = result;
                return [{ type: 'text', text: value.sent ? `表情包已发出：${value.tag ?? ''}` : `这一轮不发表情包：${value.reason}${value.hint ? `\n${value.hint}` : ''}` }];
            },
        },
        async execute(rawArgs, exec) {
            if (Math.random() >= meme.chance)
                return { sent: false, reason: 'chance', hint: '本轮只回文字，不要重试' };
            const args = (rawArgs ?? {});
            const root = resolveMemeRoot(meme.packDir);
            const images = listMemes(root);
            if (images.length === 0) {
                logger.warn(`qqbot-suite: 表情包图库未找到图片 (${root})`);
                return { sent: false, reason: 'empty', hint: `表情包图库未找到图片，请检查图库目录（应包含 memes/分类/图片）：${root}` };
            }
            const all = images.filter(entry => isPathAllowed(entry.path, sendFile, cwd));
            if (all.length === 0) {
                logger.warn(`qqbot-suite: 表情包图库的 ${images.length} 张图片均被文件白名单拒绝 (${root})`);
                return { sent: false, reason: 'path-denied', hint: `图库中有 ${images.length} 张图片，但文件白名单未放行。请在 sendFile.extraRoots 中加入图库目录：${root}` };
            }
            const requestedTag = typeof args.tag === 'string' ? args.tag.trim() : '';
            const tagged = requestedTag && requestedTag !== 'any' ? all.filter(entry => entry.tag === requestedTag) : all;
            const query = typeof args.query === 'string' ? args.query.trim().toLocaleLowerCase() : '';
            const queried = query ? tagged.filter(entry => entry.path.toLocaleLowerCase().includes(query)) : tagged;
            const pool = queried.length ? queried : tagged.length ? tagged : all;
            const key = typeof exec.agent?.id === 'string'
                ? String(exec.agent.id) : 'default';
            const recent = usage.get(key)?.recent ?? [];
            const fresh = pool.filter(entry => !recent.includes(entry.path));
            const candidates = fresh.length ? fresh : pool;
            const selected = candidates[Math.floor(Math.random() * candidates.length)];
            if (!selected || !isPathAllowed(selected.path, sendFile, cwd))
                return { sent: false, reason: 'path-denied' };
            if (!tools.execute || tools.get?.('qqbot_send_file') === undefined) {
                return { sent: false, reason: 'no-file-sender', hint: 'QQ 文件发送工具尚未就绪' };
            }
            try {
                grantMedia(exec.agent, selected.path, join(root, 'memes'));
                const result = await executeFileSender(tools, {
                    callId: `qqbot-meme-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                    name: 'qqbot_send_file',
                    arguments: { file_path: selected.path, ...(typeof args.target === 'string' && args.target ? { target: args.target } : {}) },
                    agent: exec.agent,
                    signal: exec.signal,
                });
                if (result.isError)
                    return { sent: false, reason: 'send-error', hint: result.error?.message ?? '表情包发送失败' };
            }
            catch (error) {
                return { sent: false, reason: 'send-error', hint: error instanceof Error ? error.message : String(error) };
            }
            const previous = usage.get(key) ?? { last: 0, recent: [] };
            previous.last = Date.now();
            previous.recent.push(selected.path);
            if (previous.recent.length > Math.max(1, meme.maxRecent))
                previous.recent.shift();
            usage.set(key, previous);
            logger.info(`qqbot-suite: 表情包已发送 (${selected.tag})`);
            return { sent: true, reason: 'ok', path: selected.path, tag: selected.tag };
        },
    };
    tools.register(suiteTool(definition));
    logger.info('qqbot-suite: qqbot_send_meme 工具已注册');
}
//# sourceMappingURL=meme-tool.js.map