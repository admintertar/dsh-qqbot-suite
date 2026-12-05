import { mediaFetch } from './system-proxy.ts';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { drawingPresets, drawingProviderFor } from '../shared/drawing-providers.ts';
import { suiteTool } from './suite-tools.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { DrawingConfig } from '../config.ts';
import { MEDIA_ROOT } from './media-cleaner.ts';
import { readLimited } from './service-http.ts';
import { downloadMediaBytes, imageExtension } from '../transport/attachment.ts';
import { MediaTaskQueue } from './media-task-queue.ts';
import { sendMediaFile, type MediaSenderLike } from './send-media.ts';
import type { ReplyTarget } from '../types.ts';
import type { Logger } from '../types.ts';

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'plugin:dsh-im-qqbot': { kind: 'plugin:dsh-im-qqbot' };
  }
}

interface ToolRegistry {
  register(definition: unknown): unknown;
}

interface AgentLike {
  readonly id: string;
  followup(message: unknown): void;
}

interface AgentRegistryLike {
  get(id: string): AgentLike | undefined;
}

interface DrawingArguments {
  prompt?: unknown;
  size?: unknown;
  model?: unknown;
  protocol?: unknown;
  character?: unknown;
  nsfw?: unknown;
}

type DrawingProtocol = 'images' | 'chat';

const IMAGE_LIMIT = 25 * 1024 * 1024;
class UnsupportedProtocol extends Error {}

function timeoutSignal(timeoutMs: number, parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return parent === undefined ? timeout : AbortSignal.any([timeout, parent]);
}

function apiBases(baseUrl: string): string[] {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (!base) return [];
  return /\/v\d+$/i.test(base) ? [base] : [`${base}/v1`, base];
}

async function postJson(
  config: DrawingConfig,
  path: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  for (const base of apiBases(config.baseUrl)) {
    const response = await mediaFetch(base + path, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/json',
        ...(config.apiKey ? { authorization: 'Bearer ' + config.apiKey } : {}) },
      body: JSON.stringify(body),
    });
    if ([404, 405, 501].includes(response.status)) {
      await response.body?.cancel();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) {
        throw new Error('绘图服务鉴权失败（HTTP 401）。请检查 API Key 是否有效，以及接口地址是否与该 Key 属于同一供应商。');
      }
      if (response.status === 403) {
        throw new Error('绘图服务拒绝请求（HTTP 403）。请检查 API Key 是否具有当前模型的绘图权限。');
      }
      throw new Error('绘图服务返回 HTTP ' + response.status);
    }
    const json = (await readLimited(response, 36 * 1024 * 1024)).toString('utf8');
    if (json.trimStart().startsWith('<')) continue;
    return JSON.parse(json) as Record<string, unknown>;
  }
  throw new UnsupportedProtocol('绘图接口不支持 ' + path);
}

function dataUriImage(value: string): { bytes: Buffer; mime: string } | undefined {
  const match = /data:image\/([a-z0-9.+-]+);base64,([a-z0-9+/=_-]+)/i.exec(value.trim());
  if (!match?.[2]) return undefined;
  const bytes = Buffer.from(match[2], 'base64');
  return bytes.length > 0 ? { bytes, mime: `image/${match[1]?.toLowerCase() ?? 'png'}` } : undefined;
}

async function fetchImage(address: string, config: DrawingConfig, signal: AbortSignal): Promise<{ bytes: Buffer; mime: string }> {
  const url = new URL(address, config.baseUrl);
  if (url.origin !== new URL(config.baseUrl).origin) {
    return { bytes: await downloadMediaBytes(url.href, IMAGE_LIMIT, signal, mediaFetch), mime: '' };
  }
  const response = await mediaFetch(url, { signal, redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('下载生成图片失败（HTTP ' + response.status + '）。');
  }
  return { bytes: await readLimited(response, IMAGE_LIMIT), mime: '' };
}

async function requestImage(
  config: DrawingConfig,
  prompt: string,
  size: string,
  model: string,
  nsfw: boolean,
  protocol: DrawingProtocol,
  signal: AbortSignal,
): Promise<{ bytes: Buffer; mime: string }> {
  if (protocol === 'images') {
    const provider = drawingProviderFor(config.baseUrl);
    const params = provider === 'volc-plan' ? { output_format: 'png', watermark: true, response_format: 'url' }
      : { n: 1, response_format: 'b64_json', ...(provider === 'pipi' ? {
        quality: model === 'image-2' ? '1k' : 'auto',
        ...(model === 'image-2' && nsfw ? { nsfw: true } : {}),
      } : {}) };
    const payload = await postJson(config, '/images/generations', { model, prompt, size, ...params }, signal);
    const data = payload.data;
    const item = Array.isArray(data) ? data[0] as Record<string, unknown> | undefined : undefined;
    if (typeof item?.b64_json === 'string' && item.b64_json.length > 0) {
      return { bytes: Buffer.from(item.b64_json, 'base64'), mime: 'image/png' };
    }
    if (typeof item?.url === 'string' && item.url !== '') return fetchImage(item.url, config, signal);
    throw new Error('Images API 没有返回图片。');
  }

  const payload = await postJson(config, '/chat/completions', {
    model,
    messages: [{ role: 'user', content: prompt }],
    stream: false,
  }, signal);
  const choices = payload.choices;
  const first = Array.isArray(choices) ? choices[0] as Record<string, unknown> | undefined : undefined;
  const message = first?.message as Record<string, unknown> | undefined;
  const content = message?.content;
  const parts = [...(Array.isArray(message?.images) ? message.images : []), ...(Array.isArray(content) ? content : [])];
  for (const part of parts) {
    const uri = part?.image_url?.url ?? part?.url;
    if (typeof uri === 'string') return dataUriImage(uri) ?? fetchImage(uri, config, signal);
    if (typeof part?.b64_json === 'string') return { bytes: Buffer.from(part.b64_json, 'base64'), mime: '' };
  }
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.map(part => {
      if (typeof part !== 'object' || part === null) return '';
      const record = part as Record<string, unknown>;
      return typeof record.text === 'string' ? record.text : '';
    }).join('\n') : '';
  const inline = dataUriImage(text);
  if (inline !== undefined) return inline;
  const url = /https?:\/\/[^\s)"'<>]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s)"'<>]*)?/i.exec(text)?.[0];
  if (url !== undefined) return fetchImage(url, config, signal);
  throw new Error('Chat Completions 没有返回图片数据或图片链接。');
}

export function registerDrawingTool(
  ctx: Context,
  config: DrawingConfig,
  logger: Logger,
  tasks?: MediaTaskQueue,
  mediaSender?: MediaSenderLike,
  targetForAgent?: (agent: unknown) => ReplyTarget | undefined,
): void {
  if (!config.enabled) return;
  const provider = drawingProviderFor(config.baseUrl);
  if (provider !== 'custom') {
    const preset = drawingPresets[provider];
    config = { ...config, model: config.model || preset.model };
  }
  if (!config.baseUrl || !config.model) {
    logger.info('im-qqbot: qqbot_draw_image 等待绘图接口地址和模型配置');
    return;
  }

  const tools = ctx.get('tools') as ToolRegistry | undefined;
  if (tools?.register === undefined) {
    logger.warn('im-qqbot: tools 服务不可用，qqbot_draw_image 工具未注册');
    return;
  }

  const definition = {
    name: 'qqbot_draw_image',
    timeoutMs: config.timeoutMs + 5000,
    description: '使用配置的绘图服务生成图片并在后台发送到当前 QQ 会话。任务失败时，错误会返回主会话，由主会话结合原请求判断是否重试。',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '图片主体、风格和构图描述。' },
        size: { type: 'string', description: '图片尺寸，如 1024x1024。' },
        model: { type: 'string', description: '绘图模型 ID。' },
        protocol: { type: 'string', enum: ['auto', 'images', 'chat'] },
        character: { type: 'boolean', description: '是否附加角色外观设定。' },
        nsfw: { type: 'boolean', description: '请求生成成人向内容。仅皮皮智绘支持。皮皮供应商会自动切换到 image-2 并发送 nsfw=true，其他供应商忽略此参数。' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          bytes: { type: 'integer' },
          protocol: { type: 'string' },
          model: { type: 'string' },
        },
        required: ['taskId'],
        additionalProperties: false,
      },
      render: (_args: unknown, result: unknown): ContentBlock[] => {
        const value = result as { taskId: string };
        return [{ type: 'text', text: `绘图任务已提交到后台（${value.taskId}），完成后会发送到当前 QQ 会话。` }];
      },
    },
    async execute(rawArgs: unknown, exec: { signal: AbortSignal; agent?: unknown }): Promise<Record<string, unknown>> {
      const args = rawArgs as DrawingArguments;
      if (typeof args.prompt !== 'string' || args.prompt.trim() === '') throw new Error('qqbot_draw_image: prompt 必填。');
      if (!tasks || !mediaSender) throw new Error('绘图后台任务服务尚未就绪。');
      const agent = exec.agent as AgentLike | undefined;
      const target = targetForAgent?.(agent);
      if (!target) throw new Error('无法确定绘图结果的 QQ 发送目标。');
      const prompt = args.prompt.trim();
      const useCharacter = typeof args.character === 'boolean'
        ? args.character
        : config.characterKeywords.some(keyword => keyword !== '' && prompt.includes(keyword));
      const completePrompt = useCharacter && config.characterPrompt
        ? `${prompt}\n\n角色设定：${config.characterPrompt}`
        : prompt;
      const provider = drawingProviderFor(config.baseUrl);
      const allowNsfw = provider === 'pipi' && args.nsfw === true;
      const requestedModel = typeof args.model === 'string' ? args.model : config.model;
      const model = allowNsfw ? 'image-2' : requestedModel;
      const selected = provider !== 'custom' ? 'images' : args.protocol === 'images' || args.protocol === 'chat' || args.protocol === 'auto'
        ? args.protocol : config.protocol;
      const protocols: DrawingProtocol[] = selected === 'auto' ? ['images', 'chat'] : [selected];
      const taskId = tasks.enqueue('绘图', async taskSignal => {
        const signal = timeoutSignal(config.timeoutMs, taskSignal);
        let lastError: unknown;
        let generatedPath: string | undefined;
        for (const protocol of protocols) {
          try {
            const result = await requestImage(config, completePrompt,
              typeof args.size === 'string' ? args.size : config.size,
              model,
              allowNsfw,
              protocol, signal);
            if (result.bytes.length === 0 || result.bytes.length > IMAGE_LIMIT) {
              throw new Error('绘图结果为空或超过 25 MB。');
            }
            const extension = imageExtension(result.bytes);
            if (!extension) throw new Error('绘图服务没有返回支持的图片格式。');
            await mkdir(MEDIA_ROOT, { recursive: true });
            generatedPath = join(MEDIA_ROOT, `draw-${Date.now()}-${randomUUID().slice(0, 8)}${extension}`);
            await writeFile(generatedPath, result.bytes, { flag: 'wx' });
            logger.info(`im-qqbot: 图片已生成 (${protocol}, ${result.bytes.length} bytes)`);
            break;
          } catch (error) {
            if (!(error instanceof UnsupportedProtocol) || signal.aborted) throw error;
            lastError = error;
            logger.debug(`im-qqbot: 绘图协议 ${protocol} 失败: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (!generatedPath) throw lastError instanceof Error ? lastError : new Error(String(lastError ?? '绘图请求失败。'));
        const sent = await sendMediaFile(mediaSender, target, generatedPath);
        if (sent.outcome !== 'sent') throw new Error(sent.outcome === 'failed' ? sent.error : '绘图文件不存在。');
        logger.info(`im-qqbot: 绘图已发送到 ${target.scope}:${target.targetId}`);
      }, async (id, _label, error) => {
        const message = error instanceof Error ? error.message : String(error);
        try {
          const agents = ctx.get('agents') as AgentRegistryLike | undefined;
          const currentAgent = agent ? agents?.get(agent.id) : undefined;
          if (!currentAgent) {
            logger.warn(`im-qqbot: 绘图失败时主会话已不可用 ${id}: ${message}`);
            return;
          }
          currentAgent.followup(createUserMessage({
            content: [{
              type: 'text',
              text: `后台绘图任务 ${id} 未能成功完成。错误信息：${message}\n请结合原绘图请求判断是否值得重试；如果重试，请等待结果并向用户说明最终状态，否则请向用户解释失败原因。`,
            }],
            source: { kind: 'plugin:dsh-im-qqbot' },
          }));
        } catch (followupError) {
          logger.warn(`im-qqbot: 绘图失败结果未能返回主会话 ${id}: ${followupError instanceof Error ? followupError.message : String(followupError)}`);
        }
      });
      return { taskId };
    },
  };

  tools.register(suiteTool(definition));
  logger.info(`im-qqbot: qqbot_draw_image 工具已注册 (${config.model})`);
}
