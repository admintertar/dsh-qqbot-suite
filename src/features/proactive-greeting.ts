import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PLUGIN_HOME } from '../shared/dirs.ts';
import type { GreetingConfig } from '../config.ts';
import type { ReplyTarget } from '../types.ts';
import type { Logger } from '../types.ts';

interface GreetingPeer {
  lastAt: number;
  name: string;
  greetedNight: string;
  count: number;
  lastGreetedAt: number;
}

interface GreetingState {
  version: 1;
  peers: Record<string, GreetingPeer>;
}

interface GreetingSender {
  sendMarkdown(target: ReplyTarget, text: string): Promise<unknown>;
}

const DEFAULT_GREETINGS = [
  '还没睡呀？',
  '在忙吗，主人。',
  '夜深了，记得喝口水。',
  '我还在呢，有事随时叫我。',
];

function emptyState(): GreetingState {
  return { version: 1, peers: {} };
}

function peerFrom(value: unknown): GreetingPeer | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const peer = value as Record<string, unknown>;
  return {
    lastAt: Number(peer.lastAt) || 0,
    name: typeof peer.name === 'string' ? peer.name : '',
    greetedNight: typeof peer.greetedNight === 'string' ? peer.greetedNight : '',
    count: Number(peer.count) || 0,
    lastGreetedAt: Number(peer.lastGreetedAt) || 0,
  };
}

function loadState(file: string): GreetingState {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (!value.peers || typeof value.peers !== 'object' || Array.isArray(value.peers)) return emptyState();
    const peers: Record<string, GreetingPeer> = {};
    for (const [id, raw] of Object.entries(value.peers)) {
      const peer = peerFrom(raw);
      if (id && peer) peers[id] = peer;
    }
    return { version: 1, peers };
  } catch {
    return emptyState();
  }
}

function migrateLegacyState(state: GreetingState, legacyFile: string): GreetingState {
  if (Object.keys(state.peers).length > 0) return state;
  try {
    const value = JSON.parse(readFileSync(legacyFile, 'utf8')) as { peers?: unknown };
    if (!Array.isArray(value.peers)) return state;
    for (const item of value.peers) {
      if (!item || typeof item !== 'object') continue;
      const peer = item as Record<string, unknown>;
      if (peer.scope !== 'c2c' || typeof peer.targetId !== 'string' || !peer.targetId) continue;
      state.peers[peer.targetId] = {
        lastAt: Number(peer.lastActiveAt) || 0,
        name: '',
        greetedNight: '',
        count: 0,
        lastGreetedAt: Number(peer.lastGreetAt) || 0,
      };
    }
  } catch {
    return state;
  }
  return state;
}

function localHour(now: number, offsetHours: number): number {
  return new Date(now + offsetHours * 3_600_000).getUTCHours();
}

function inQuietWindow(hour: number, start: number, end: number): boolean {
  if (start === end) return true;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

function nightKey(now: number, offsetHours: number, quietEndHour: number): string {
  const shifted = new Date(now + offsetHours * 3_600_000);
  const night = shifted.getUTCHours() < quietEndHour
    ? new Date(shifted.getTime() - 24 * 3_600_000)
    : shifted;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${night.getUTCFullYear()}-${pad(night.getUTCMonth() + 1)}-${pad(night.getUTCDate())}`;
}

export class ProactiveGreeting {
  private readonly config: GreetingConfig;
  private readonly sender: GreetingSender;
  private readonly logger: Logger;
  private readonly stateFile: string;
  private readonly peers: Record<string, GreetingPeer>;
  private readonly sending = new Set<string>();
  private timer?: NodeJS.Timeout;

  constructor(config: GreetingConfig, sender: GreetingSender, logger: Logger, stateFile = join(PLUGIN_HOME, 'greeting-state.json')) {
    this.config = config;
    this.sender = sender;
    this.logger = logger;
    this.stateFile = stateFile;
    const legacyFile = join(dirname(stateFile), 'greeter-state.json');
    this.peers = migrateLegacyState(loadState(stateFile), legacyFile).peers;
  }

  record(senderId: string, senderName?: string): void {
    if (!senderId) return;
    const peer = this.peers[senderId] ?? {
      lastAt: 0,
      name: '',
      greetedNight: '',
      count: 0,
      lastGreetedAt: 0,
    };
    peer.lastAt = Date.now();
    if (senderName) peer.name = senderName;
    this.peers[senderId] = peer;
    this.save();
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => { void this.tick(); }, this.config.checkIntervalMs);
    this.timer.unref();
  }

  async tick(now = Date.now()): Promise<void> {
    const config = this.config;
    if (!config.enabled || !inQuietWindow(localHour(now, config.tzOffsetHours), config.quietStartHour, config.quietEndHour)) return;
    const activeNight = nightKey(now, config.tzOffsetHours, config.quietEndHour);
    let changed = false;

    for (const [id, peer] of Object.entries(this.peers)) {
      if (peer.greetedNight !== activeNight) {
        peer.greetedNight = activeNight;
        peer.count = 0;
        changed = true;
      }
      if (this.sending.has(id) || peer.count >= config.maxPerNight || peer.lastAt === 0) continue;
      const jitter = (Math.random() * 2 - 1) * config.jitterRatio;
      if (now - peer.lastAt < config.idleBaseMs * (1 + jitter)) continue;
      if (peer.lastGreetedAt && now - peer.lastGreetedAt < Math.max(60_000, config.idleBaseMs * 0.5)) continue;
      changed = true;

      const messages = config.greetings.filter(message => message.trim());
      const text = (messages.length ? messages : DEFAULT_GREETINGS)[Math.floor(Math.random() * (messages.length || DEFAULT_GREETINGS.length))];
      if (!text) continue;
      this.sending.add(id);
      try {
        const nextCount = peer.count + 1;
        peer.lastAt = now;
        peer.lastGreetedAt = now;
        peer.count = nextCount;
        this.save();
        await this.sender.sendMarkdown({ scope: 'c2c', targetId: id }, text);
        this.logger.info(`qqbot-suite: 私聊主动问候已发送给 ${peer.name || id}`);
      } catch (error) {
        this.logger.warn(`qqbot-suite: 私聊主动问候发送失败: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.sending.delete(id);
      }
    }
    if (changed) this.save();
  }

  dispose(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.save();
  }

  private save(): void {
    const temporaryFile = `${this.stateFile}.${process.pid}.tmp`;
    try {
      mkdirSyncForFile(this.stateFile);
      writeFileSync(temporaryFile, JSON.stringify({ version: 1, peers: this.peers }, null, 2), 'utf8');
      renameSync(temporaryFile, this.stateFile);
    } catch (error) {
      this.logger.warn(`qqbot-suite: 无法保存问候状态: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function mkdirSyncForFile(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
}
