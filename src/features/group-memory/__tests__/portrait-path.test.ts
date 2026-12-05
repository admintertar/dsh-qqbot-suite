import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { groupPortraitDirectory } from '../portrait-path.ts';

describe('named group portrait directories', () => {
  it('finds and renames the same group while preserving portraits and isolating namesakes', () => {
    const root = mkdtempSync(join(tmpdir(), 'qq-memory-names-'));
    try {
      const original = groupPortraitDirectory(root, 'app', 'group-one', '原群名');
      mkdirSync(join(original, 'members'), { recursive: true });
      writeFileSync(join(original, 'members', 'member.md'), '画像内容');
      expect(groupPortraitDirectory(root, 'app', 'group-one')).toBe(original);
      const renamed = groupPortraitDirectory(root, 'app', 'group-one', '新群名');
      expect(renamed).toContain('新群名--');
      expect(readFileSync(join(renamed, 'members', 'member.md'), 'utf8')).toBe('画像内容');
      expect(groupPortraitDirectory(root, 'app', 'group-one')).toBe(renamed);
      expect(groupPortraitDirectory(root, 'app', 'group-two', '新群名')).not.toBe(renamed);
      expect(groupPortraitDirectory(root, 'app', 'group-three', '../测试/群')).toContain('.._测试_群--');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
