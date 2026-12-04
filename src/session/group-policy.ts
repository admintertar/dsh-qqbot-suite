import type { Context } from '@deepseek-ai/cordis';
import { isGrantedMedia } from '../media/group-media.ts';
import { isSuiteTool } from '../media/suite-tools.ts';
import { GROUP_TOOL_DENIED } from '../shared/group-preset.ts';

export const name = 'qqbot-suite-group-policy';
export const inject = ['tools'];

interface Execution { name: string; agent?: object; arguments: unknown }
interface ScopedTools {
  get(name: string, agent?: object): object | undefined;
  restrict(filter: { allow: string[] }): unknown;
  guard(policy: (exec: Execution) => string | undefined): unknown;
}

/** Mounted in the DSH preset's scope, including sessions resumed from the desktop. */
export function apply(ctx: Context): void {
  const tools = ctx.get('tools') as ScopedTools;
  const names = ['qqbot_send_file', 'qqbot_draw_image', 'qqbot_describe_image', 'qqbot_send_meme', 'qq_voice_say', 'qq_voice_stt', 'qq_voice_status'];
  const allow = names.filter(name => isSuiteTool(tools.get(name)));
  tools.restrict({ allow });
  tools.guard(({ name, agent, arguments: input }) => {
    if (!allow.includes(name) || !agent || !isSuiteTool(tools.get(name, agent))) return GROUP_TOOL_DENIED;
    const args = (input ?? {}) as Record<string, unknown>;
    if ((name === 'qqbot_send_file' || name === 'qqbot_send_meme') && args.target !== undefined) return '群聊工具只允许向当前群发送。';
    const pathKey = pathArguments[name];
    if (pathKey && !isGrantedMedia(agent, args[pathKey])) return '只能使用本会话收到或生成的媒体。';
    return undefined;
  });
}

const pathArguments: Record<string, string | undefined> = { qqbot_send_file: 'file_path', qqbot_describe_image: 'image', qq_voice_stt: 'audio' };
