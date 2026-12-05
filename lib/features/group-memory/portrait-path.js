import { createHash } from 'node:crypto';
import { readdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
export function memoryPathKey(id) {
    return createHash('sha256').update(id).digest('hex');
}
export function groupPortraitDirectory(directory, appId, groupId, name) {
    const root = join(directory, 'group-memory', memoryPathKey(appId));
    const suffix = `--${memoryPathKey(groupId).slice(0, 12)}`;
    const label = (name || 'QQ 群').replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_')
        .trim().replace(/[. ]+$/g, '').slice(0, 60) || 'QQ 群';
    const target = join(root, `${label}${suffix}`);
    // The ID suffix locates the same group even when its display name changes.
    try {
        const existing = readdirSync(root, { withFileTypes: true }).find(entry => entry.isDirectory() && entry.name.endsWith(suffix));
        if (existing) {
            const source = join(root, existing.name);
            if (!name || source === target)
                return source;
            const absoluteRoot = resolve(root);
            if (!resolve(source).startsWith(absoluteRoot + '/') && !resolve(source).startsWith(absoluteRoot + '\\'))
                throw new Error('群记忆目录超出账号目录');
            if (!resolve(target).startsWith(absoluteRoot + '/') && !resolve(target).startsWith(absoluteRoot + '\\'))
                throw new Error('群记忆目录超出账号目录');
            renameSync(source, target);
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