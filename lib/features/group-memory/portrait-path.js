import { createHash } from 'node:crypto';
import { readdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
export function memoryPathKey(id) {
    return createHash('sha256').update(id).digest('hex');
}
function directoryLabel(name, fallback) {
    return (name || fallback).replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_')
        .trim().replace(/[. ]+$/g, '').slice(0, 60) || fallback;
}
function renameWithin(root, source, target) {
    const absoluteRoot = resolve(root);
    for (const path of [source, target]) {
        if (!resolve(path).startsWith(absoluteRoot + '/') && !resolve(path).startsWith(absoluteRoot + '\\')) {
            throw new Error('群记忆目录超出数据目录');
        }
    }
    renameSync(source, target);
}
/** Resolve by stable AppID, migrating the legacy hash directory and following bot renames. */
export function accountPortraitDirectory(directory, appId, name) {
    const root = join(directory, 'group-memory');
    const hash = memoryPathKey(appId);
    const suffix = `--${hash.slice(0, 12)}`;
    const target = join(root, `${directoryLabel(name, 'QQ机器人')}${suffix}`);
    try {
        const matches = readdirSync(root, { withFileTypes: true })
            .filter(entry => entry.isDirectory() && (entry.name === hash || entry.name.endsWith(suffix)));
        if (matches.length > 1)
            throw new Error('同一机器人存在多个记忆目录，请先检查目录冲突');
        const existing = matches[0];
        if (existing) {
            const source = join(root, existing.name);
            // Calls without a fresh name must preserve the last known robot name.
            if (source === target || (!name?.trim() && existing.name !== hash))
                return source;
            try {
                renameWithin(root, source, target);
            }
            catch (error) {
                // Explorer can hold a Windows directory open. Keep memory working until it is released.
                if (!name?.trim() && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code ?? ''))
                    return source;
                throw error;
            }
        }
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    return target;
}
export function groupPortraitDirectory(directory, appId, groupId, name) {
    const root = accountPortraitDirectory(directory, appId);
    const suffix = `--${memoryPathKey(groupId).slice(0, 12)}`;
    const label = directoryLabel(name, 'QQ 群');
    const target = join(root, `${label}${suffix}`);
    // The ID suffix locates the same group even when its display name changes.
    try {
        const existing = readdirSync(root, { withFileTypes: true }).find(entry => entry.isDirectory() && entry.name.endsWith(suffix));
        if (existing) {
            const source = join(root, existing.name);
            if (!name || source === target)
                return source;
            renameWithin(root, source, target);
            return target;
        }
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    return target;
}
//# sourceMappingURL=portrait-path.js.map