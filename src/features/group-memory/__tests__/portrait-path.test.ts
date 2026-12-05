import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountPortraitDirectory, groupPortraitDirectory, memoryPathKey } from '../portrait-path.ts';

describe('named account portrait directories', () => {
  it('migrates legacy portraits and preserves them across bot renames and unnamed lookups', () => {
    const root = mkdtempSync(join(tmpdir(), 'qq-memory-account-'));
    try {
      const legacy = join(root, 'group-memory', memoryPathKey('app'));
      const relative = join('测试群--123', 'members', 'member.md');
      mkdirSync(join(legacy, '测试群--123', 'members'), { recursive: true });
      writeFileSync(join(legacy, relative), '已有画像');
      const named = accountPortraitDirectory(root, 'app', '小助手');
      expect(named).toBe(join(root, 'group-memory', `小助手--${memoryPathKey('app').slice(0, 12)}`));
      expect(existsSync(legacy)).toBe(false);
      expect(readFileSync(join(named, relative), 'utf8')).toBe('已有画像');
      expect(accountPortraitDirectory(root, 'app')).toBe(named);
      const renamed = accountPortraitDirectory(root, 'app', '新助手');
      expect(existsSync(named)).toBe(false);
      expect(readFileSync(join(renamed, relative), 'utf8')).toBe('已有画像');
      expect(accountPortraitDirectory(root, 'app')).toBe(renamed);
      expect(accountPortraitDirectory(root, 'other-app', '新助手')).not.toBe(renamed);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('uses a safe fallback until QQ supplies a name and rejects conflicting account directories', () => {
    const root = mkdtempSync(join(tmpdir(), 'qq-memory-account-'));
    try {
      const fallback = accountPortraitDirectory(root, 'app');
      expect(fallback).toContain('QQ机器人--');
      mkdirSync(fallback, { recursive: true });
      const named = accountPortraitDirectory(root, 'app', '../助手/:*');
      expect(named).toBe(join(root, 'group-memory', `.._助手___--${memoryPathKey('app').slice(0, 12)}`));
      mkdirSync(join(root, 'group-memory', memoryPathKey('app')));
      expect(() => accountPortraitDirectory(root, 'app', '新名称')).toThrow('多个记忆目录');
      expect(existsSync(named)).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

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
