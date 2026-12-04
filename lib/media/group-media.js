import { realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { MEDIA_ROOT } from "./media-cleaner.js";
import { isWithinRoot } from "./send-media.js";
// Only files actually received/generated for this live agent, or selected from the owner's meme pack.
const grants = new WeakMap();
export function grantMedia(agent, path, root = MEDIA_ROOT) {
    if (!agent || typeof agent !== 'object' || !isAbsolute(path) || !isWithinRoot(path, root))
        return;
    const files = grants.get(agent) ?? new Map();
    try {
        files.set(resolve(path), realpathSync(path));
    }
    catch {
        return;
    }
    if (files.size > 256)
        files.delete(files.keys().next().value);
    grants.set(agent, files);
}
export function isGrantedMedia(agent, path) {
    if (!agent || typeof path !== 'string' || !isAbsolute(path))
        return false;
    const granted = grants.get(agent)?.get(resolve(path));
    if (!granted)
        return false;
    try {
        return realpathSync(path) === granted;
    }
    catch {
        return false;
    }
}
//# sourceMappingURL=group-media.js.map