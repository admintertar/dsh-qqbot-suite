import { realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { MEDIA_ROOT } from './media-cleaner.ts';
import { isWithinRoot } from './send-media.ts';

// Only files actually received/generated for this live agent, or selected from the owner's meme pack.
const grants = new WeakMap<object, Map<string, string>>();

export function grantMedia(agent: unknown, path: string, root = MEDIA_ROOT): void {
  if (!agent || typeof agent !== 'object' || !isAbsolute(path) || !isWithinRoot(path, root)) return;
  const files = grants.get(agent) ?? new Map<string, string>();
  try { files.set(resolve(path), realpathSync(path)); } catch { return; }
  if (files.size > 256) files.delete(files.keys().next().value!);
  grants.set(agent, files);
}

export function isGrantedMedia(agent: object | undefined, path: unknown): boolean {
  if (!agent || typeof path !== 'string' || !isAbsolute(path)) return false;
  const granted = grants.get(agent)?.get(resolve(path));
  if (!granted) return false;
  try { return realpathSync(path) === granted; } catch { return false; }
}
