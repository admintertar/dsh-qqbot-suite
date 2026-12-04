import { mediaFetch } from "./system-proxy.js";
import { suiteTool } from "./suite-tools.js";
import { volcTts } from "./volc-voice.js";
import { aliyunTokenPlanTts } from "./aliyun-token-plan.js";
import { voiceEndpoint } from "./voice-credentials.js";
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { MEDIA_ROOT } from "./media-cleaner.js";
import { asrSettings, transcribe, MAX_AUDIO_BYTES } from "./asr.js";
import { readLimited } from "./service-http.js";
import { isPathAllowed, resolveAgentCwd } from "./send-media.js";
import { sendMediaFile } from "./send-media.js";
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.opus', '.aac', '.amr', '.silk', '.slk', '.m4a', '.flac', '.webm']);
const TTS_FORMATS = new Set(['wav', 'mp3', 'opus', 'aac', 'flac']);
function apiUrl(base, path) {
    return `${base.trim().replace(/\/+$/, '')}${path}`;
}
function abortSignal(timeoutMs, parent) {
    return AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]);
}
function mimeFor(path) {
    switch (extname(path).toLowerCase()) {
        case '.mp3': return 'audio/mpeg';
        case '.wav': return 'audio/wav';
        case '.ogg': return 'audio/ogg';
        case '.opus': return 'audio/opus';
        case '.aac': return 'audio/aac';
        case '.amr': return 'audio/amr';
        case '.silk':
        case '.slk': return 'audio/silk';
        case '.m4a': return 'audio/mp4';
        case '.flac': return 'audio/flac';
        case '.webm': return 'audio/webm';
        default: return 'application/octet-stream';
    }
}
function renderText(textOf) {
    return (_args, result) => [{ type: 'text', text: textOf(result) }];
}
export function registerVoiceTools(ctx, voice, sendFileConfig, cwdConfig, logger, tasks, mediaSender, targetForAgent, notifyFailure) {
    if (!voice.enabled)
        return;
    const tools = ctx.get('tools');
    if (tools?.register === undefined) {
        logger.warn('im-qqbot: tools 服务不可用，语音工具未注册');
        return;
    }
    const timeoutMs = Math.max(3000, Math.min(600_000, voice.timeoutMs));
    const { base: ttsBase, key: ttsKey } = voiceEndpoint(voice, 'tts');
    const ttsProtocol = voice.ttsProtocol;
    const asr = asrSettings(voice);
    const fishGuidance = ttsProtocol === 'fish-audio'
        ? ' 当前供应商为 Fish Audio：可在 text 中使用简短的方括号情绪标签（如 [happy]、[calm]、[empathetic]），放在对应短句开头并与语气相符；保持原意，不添加用户未要求的表演效果。优先使用已配置的 Fish Audio 音色。需要更详细的标签、分句和发音指导时，遵循内置 fish-audio-tts Skill。'
        : '';
    tools.register(suiteTool({
        name: 'qq_voice_say',
        description: `将文本合成为语音。background=true 时把合成和发送交给后台，工具立即返回任务编号，适合耗时较长且主会话需要继续处理的任务。background=false 或省略时在当前会话回合内完成。生成独立语音内容时保持普通文字回复。用于直接以语音回答用户时设置 reply=true，text 填最终回复内容，语音成功发送后本轮无需再发重复文字。${fishGuidance}`,
        parameters: {
            type: 'object',
            properties: {
                text: { type: 'string', description: '需要朗读的文本。' },
                voice: { type: 'string', description: '音色或供应商音色 ID。' },
                speed: { type: 'number', description: '语速参数。' },
                send: { type: 'boolean', description: '是否发送到当前 QQ 会话。' },
                reply: { type: 'boolean', description: '是否将这条语音作为本轮对用户的直接回复。仅在语音成功发送时抑制重复文字回复。' },
                background: { type: 'boolean', description: '是否交给后台异步生成。设为 true 后主会话不等待，任务完成后发送到原 QQ 会话。省略或 false 时同步等待生成结果。' },
            },
            required: ['text'],
            additionalProperties: false,
        },
        output: {
            schema: {
                type: 'object',
                properties: { taskId: { type: 'string' }, path: { type: 'string' }, bytes: { type: 'integer' }, sent: { type: 'boolean' }, sendError: { type: 'string' } },
                required: ['sent'],
                additionalProperties: false,
            },
            render: renderText(result => {
                const value = result;
                if (value.taskId)
                    return value.sent ? `语音任务已提交到后台（${value.taskId}），完成后会发送到当前 QQ 会话。` : `语音任务已提交到后台（${value.taskId}）。`;
                return value.sent ? `语音已生成并发送到当前会话：${value.path ?? ''}`
                    : `语音已生成：${value.path ?? ''}${value.sendError ? `\n发送失败：${value.sendError}` : ''}`;
            }),
        },
        async execute(rawArgs, exec) {
            const args = rawArgs;
            const text = typeof args.text === 'string' ? args.text.trim() : '';
            if (!text)
                throw new Error('qq_voice_say: text 必填。');
            if (!ttsBase)
                throw new Error('请配置 TTS 服务地址或设置 DSH_VOICE_TTS_BASE。');
            if (!tasks || !mediaSender)
                throw new Error('语音后台任务服务尚未就绪。');
            const target = targetForAgent?.(exec.agent);
            if (!target)
                throw new Error('无法确定语音结果的 QQ 发送目标。');
            const extension = ttsProtocol === 'gptsovits' ? 'wav' : voice.ttsFormat.trim().toLowerCase();
            if (!TTS_FORMATS.has(extension))
                throw new Error('请选择支持的 TTS 音频格式。');
            const speaker = typeof args.voice === 'string' ? args.voice : voice.ttsVoice;
            const shouldSend = args.reply === true || (typeof args.send === 'boolean' ? args.send : voice.autoSend);
            const generateAndSend = async (signal, failOnSend) => {
                const bytes = ttsProtocol === 'aliyun-token-plan'
                    ? await aliyunTokenPlanTts(ttsBase, ttsKey, voice.ttsModel, text, speaker, extension, signal, MAX_AUDIO_BYTES)
                    : ttsProtocol === 'volcengine'
                        ? await volcTts(ttsBase, ttsKey, voice.ttsModel, text, speaker, extension, signal, MAX_AUDIO_BYTES, voice.ttsProvider === 'volc-plan')
                        : await (async () => {
                            const headers = { 'content-type': 'application/json' };
                            if (ttsKey)
                                headers.authorization = `Bearer ${ttsKey}`;
                            const openAiProtocol = ttsProtocol === 'openai';
                            const endpoint = openAiProtocol ? '/audio/speech' : '/tts';
                            const fish = ttsProtocol === 'fish-audio';
                            if (fish) {
                                if (!['wav', 'mp3', 'opus'].includes(extension))
                                    throw new Error('Fish Audio 支持 wav、mp3、opus。');
                                headers.model = voice.ttsModel || 's3-pro';
                            }
                            const body = fish ? { text, format: extension, ...(speaker ? { reference_id: speaker } : {}),
                                ...(typeof args.speed === 'number' ? { prosody: { speed: args.speed } } : {}) } : openAiProtocol
                                ? {
                                    model: voice.ttsModel || process.env.DSH_VOICE_TTS_MODEL || 'tts-1',
                                    voice: speaker,
                                    input: text,
                                    response_format: extension,
                                    ...(typeof args.speed === 'number' ? { speed: args.speed } : {}),
                                }
                                : { text, ref: voice.ttsVoice, ...(typeof args.speed === 'number' ? { speed: args.speed } : {}) };
                            const response = await mediaFetch(apiUrl(ttsBase, endpoint), {
                                method: 'POST', redirect: 'error', headers, body: JSON.stringify(body), signal,
                            });
                            if (!response.ok)
                                throw new Error(`语音合成失败（HTTP ${response.status}）。`);
                            const bytes = await readLimited(response, MAX_AUDIO_BYTES);
                            if (!bytes.length || /json|text\//i.test(response.headers.get('content-type') ?? ''))
                                throw new Error('TTS 服务没有返回音频。');
                            return bytes;
                        })();
                await mkdir(MEDIA_ROOT, { recursive: true });
                const path = join(MEDIA_ROOT, `voice-${Date.now()}-${randomUUID().slice(0, 8)}.${extension}`);
                await writeFile(path, bytes, { flag: 'wx' });
                let sent = false;
                let sendError;
                if (shouldSend) {
                    const sendResult = await sendMediaFile(mediaSender, target, path);
                    if (sendResult.outcome !== 'sent') {
                        sendError = sendResult.outcome === 'failed' ? sendResult.error : '语音文件不存在。';
                        if (failOnSend)
                            throw new Error(sendError);
                        logger.warn(`im-qqbot: 语音发送失败: ${sendError}`);
                    }
                    else {
                        sent = true;
                        logger.info(`im-qqbot: 语音已发送到 ${target.scope}:${target.targetId}`);
                    }
                }
                return { path, bytes: bytes.length, sent, ...(sendError ? { sendError } : {}) };
            };
            if (args.background === true) {
                const taskId = tasks.enqueue('语音合成', async (taskSignal) => {
                    await generateAndSend(abortSignal(timeoutMs, taskSignal), true);
                }, async (id, _label, error) => {
                    const message = error instanceof Error ? error.message : String(error);
                    await notifyFailure?.(target, `语音任务 ${id} 失败：${message}`);
                });
                return { taskId, sent: shouldSend };
            }
            const result = await generateAndSend(abortSignal(timeoutMs, exec.signal), false);
            return result;
        },
        timeoutMs: timeoutMs + 30_000,
    }));
    tools.register(suiteTool({
        name: 'qq_voice_stt',
        description: '使用配置的 ASR 服务将本地音频文件转写成文字。',
        parameters: {
            type: 'object',
            properties: {
                audio: { type: 'string', description: '本地音频文件绝对路径。' },
                language: { type: 'string', description: '语言提示，如 zh。' },
                prompt: { type: 'string', description: '转写提示。' },
                model: { type: 'string', description: 'ASR 模型名称。' },
            },
            required: ['audio'],
            additionalProperties: false,
        },
        output: {
            schema: {
                type: 'object',
                properties: { text: { type: 'string' }, model: { type: 'string' }, audio: { type: 'string' } },
                required: ['text', 'model', 'audio'],
                additionalProperties: false,
            },
            render: renderText(result => {
                const value = result;
                return `转写完成（${value.model}）：\n${value.text}`;
            }),
        },
        async execute(rawArgs, exec) {
            const args = rawArgs;
            const audio = typeof args.audio === 'string' ? args.audio.trim() : '';
            if (!audio)
                throw new Error('qq_voice_stt: audio 必填。');
            if (!asr.base)
                throw new Error('请先配置 ASR 服务地址。');
            const cwd = resolveAgentCwd(cwdConfig);
            const audioPath = resolve(cwd, audio);
            if (!isPathAllowed(audioPath, sendFileConfig, cwd))
                throw new Error(`音频文件不在允许的目录内：${audioPath}`);
            if (!AUDIO_EXTENSIONS.has(extname(audioPath).toLowerCase()))
                throw new Error('不支持此音频格式。');
            const info = await stat(audioPath);
            if (!info.isFile() || info.size > MAX_AUDIO_BYTES)
                throw new Error('音频文件无效或超过 25 MB。');
            const bytes = await readFile(audioPath);
            const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : asr.model;
            const text = await transcribe({ ...asr, model }, new Blob([bytes], { type: mimeFor(audioPath) }), basename(audioPath), abortSignal(timeoutMs, exec.signal), { language: typeof args.language === 'string' ? args.language : undefined,
                prompt: typeof args.prompt === 'string' ? args.prompt : undefined });
            return { text, model, audio: audioPath };
        },
        timeoutMs: timeoutMs + 30_000,
    }));
    tools.register(suiteTool({
        name: 'qq_voice_status',
        description: '查看 TTS、ASR 端点配置状态。',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        output: {
            schema: { type: 'object', properties: { ttsReady: { type: 'boolean' }, asrReady: { type: 'boolean' }, summary: { type: 'string' } }, required: ['ttsReady', 'asrReady', 'summary'], additionalProperties: false },
            render: renderText(result => result.summary),
        },
        async execute() {
            const summary = `TTS：${ttsBase ? `已配置（${ttsProtocol}）` : '未配置'}\nASR：${asr.base ? '已配置' : '未配置地址'}\n自动发送：${voice.autoSend ? '开启' : '关闭'}`;
            return { ttsReady: Boolean(ttsBase), asrReady: Boolean(asr.base), summary };
        },
    }));
    logger.info('im-qqbot: qq_voice_say / qq_voice_stt / qq_voice_status 已注册');
}
//# sourceMappingURL=voice-tools.js.map