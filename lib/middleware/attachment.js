import { classifyContentType, downloadMediaAttachments, downloadMediaBytes } from "../transport/attachment.js";
import { asrSettings, MAX_AUDIO_BYTES, transcribe } from "../media/asr.js";
export function attachmentProcessor(config, logger) {
    return async (ctx, next) => {
        const msg = ctx.message;
        try {
            await transcribeVoiceAttachments(msg.attachments, config, logger, ctx.signal);
            // 当前消息附件
            const downloaded = await downloadMediaAttachments(msg.attachments, config.media, logger);
            ctx.state.downloadedFiles = downloaded;
            // 引用消息附件：转成 RawAttachment 结构复用下载（voice 由 downloadMediaAttachments 自动跳过）
            const quoteAttachments = ctx.state.quote?.attachments;
            if (quoteAttachments && quoteAttachments.length > 0) {
                const rawQuote = quoteAttachments
                    .filter(a => a.url)
                    .map((a) => ({
                    content_type: a.contentType ?? '',
                    filename: a.filename ?? '',
                    size: 0,
                    url: a.url,
                }));
                const downloadedQuote = await downloadMediaAttachments(rawQuote, config.media, logger);
                ctx.state.downloadedQuoteFiles = downloadedQuote;
            }
        }
        catch (err) {
            logger.warn(`im-qqbot: attachment download failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        await next();
    };
}
async function transcribeVoiceAttachments(attachments, config, logger, parent) {
    if (!config.voice.enabled || !attachments?.length)
        return;
    const settings = asrSettings(config.voice);
    if (!settings.base || !config.media.enabled)
        return;
    for (const attachment of attachments) {
        if (classifyContentType(attachment.content_type) !== 'voice' || attachment.asr_refer_text?.trim())
            continue;
        const url = typeof attachment.voice_wav_url === 'string' && attachment.voice_wav_url
            ? attachment.voice_wav_url : attachment.url;
        if (!url)
            continue;
        try {
            const signal = AbortSignal.any([parent, AbortSignal.timeout(config.voice.timeoutMs)]);
            const limit = Math.min(MAX_AUDIO_BYTES, config.media.maxMB * 1024 * 1024);
            if (attachment.size > limit)
                continue;
            const audio = await downloadMediaBytes(url, limit, signal);
            const wav = url === attachment.voice_wav_url;
            const mime = wav ? 'audio/wav' : attachment.content_type;
            attachment.asr_refer_text = await transcribe(settings, new Blob([new Uint8Array(audio)], { type: mime }), wav ? 'qq-voice.wav' : attachment.filename || 'qq-voice.silk', signal);
        }
        catch (error) {
            logger.warn(`im-qqbot: QQ 语音转写失败: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}
//# sourceMappingURL=attachment.js.map