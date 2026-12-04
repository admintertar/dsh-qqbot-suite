import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { mediaSocketAgent } from "./system-proxy.js";
const RESPONSE_LIMIT = 2 * 1024 * 1024;
function frame(type, sequence, bytes) {
    const compressed = gzipSync(bytes);
    const header = Buffer.from([0x11, (type << 4) | (sequence < 0 ? 3 : 1), 0x11, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    header.writeInt32BE(sequence, 4);
    header.writeUInt32BE(compressed.length, 8);
    return Buffer.concat([header, compressed]);
}
export function parsePlanAsrReply(packet) {
    const flags = (packet[1] ?? 0) & 15;
    const type = (packet[1] ?? 0) >> 4;
    const header = ((packet[0] ?? 0) & 15) * 4;
    const offset = header + ((flags & 1) ? 4 : 0) + ((flags & 4) ? 4 : 0);
    if (header < 4 || packet.length < offset + 4)
        throw new Error('火山 ASR 响应头不完整。');
    if (type === 15)
        throw new Error(`火山 ASR 失败（状态 ${packet.readUInt32BE(offset)}）。`);
    const size = packet.readUInt32BE(offset);
    if (type !== 9 || size !== packet.length - offset - 4)
        throw new Error('火山 ASR 响应不完整。');
    const final = !!(flags & 2);
    if (!size)
        return { final };
    const data = packet.subarray(offset + 4);
    const json = (packet[2] & 15) === 1 ? gunzipSync(data, { maxOutputLength: RESPONSE_LIMIT }) : data;
    const reply = JSON.parse(json.toString());
    return { final, text: typeof reply.result?.text === 'string' ? reply.result.text : undefined };
}
export async function planAsr(base, key, resource, audio, signal) {
    if (!key || !resource)
        throw new Error('请填写方舟 Agent Plan 专属 API Key 和 ASR 资源 ID。');
    if (new URL(base).protocol !== 'wss:')
        throw new Error('方舟 Agent Plan ASR 使用 wss:// 地址。');
    const bytes = Buffer.from(await audio.arrayBuffer());
    // QQ supplies a WAV download when available. Only advertise the format of the bytes actually sent.
    if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE'
        || bytes.toString('ascii', 12, 16) !== 'fmt ' || bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1
        || bytes.readUInt32LE(24) !== 16000 || bytes.readUInt16LE(34) !== 16) {
        throw new Error('方舟 Agent Plan ASR 需要 16 kHz、16 位单声道 PCM WAV。');
    }
    signal.throwIfAborted();
    const address = `${base}/sauc/bigmodel_nostream`;
    const agent = await mediaSocketAgent(address);
    signal.throwIfAborted();
    const socket = new WebSocket(address, {
        agent,
        headers: { 'X-Api-Key': key, 'X-Api-Resource-Id': resource, 'X-Api-Connect-Id': randomUUID(), 'X-Api-Request-Id': randomUUID(), 'X-Api-Sequence': '-1' },
        maxPayload: RESPONSE_LIMIT, followRedirects: false, handshakeTimeout: 15_000,
    });
    const stop = new AbortController();
    let latest = '', started = false;
    const chunkSize = 6400; // 200 ms of 16 kHz mono PCM
    async function sendAudio() {
        for (let position = 0, seq = 2; position < bytes.length; position += chunkSize, seq++) {
            if (stop.signal.aborted)
                return;
            const end = Math.min(position + chunkSize, bytes.length);
            socket.send(frame(2, end === bytes.length ? -seq : seq, bytes.subarray(position, end)));
            if (end < bytes.length)
                await delay(200, undefined, { signal: stop.signal });
        }
    }
    try {
        return await new Promise((resolve, reject) => {
            const abort = () => reject(signal.reason);
            signal.addEventListener('abort', abort, { once: true });
            stop.signal.addEventListener('abort', () => signal.removeEventListener('abort', abort), { once: true });
            socket.on('error', reject);
            socket.once('close', () => reject(new Error('方舟 ASR 连接在最终结果前关闭。')));
            socket.once('open', () => {
                const config = { user: { uid: 'qqbot-suite' }, audio: { format: 'wav', codec: 'raw', rate: 16000, bits: 16, channel: 1 }, request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true } };
                socket.send(frame(1, 1, Buffer.from(JSON.stringify(config))));
            });
            socket.on('message', (data, binary) => {
                try {
                    if (!binary || !Buffer.isBuffer(data))
                        throw new Error('方舟 ASR 响应格式错误。');
                    const reply = parsePlanAsrReply(data);
                    if (reply.text)
                        latest = reply.text.trim();
                    if (reply.final) {
                        if (!latest)
                            throw new Error('方舟 ASR 没有返回识别结果。');
                        resolve(latest);
                    }
                    else if (!started) {
                        started = true;
                        void sendAudio().catch(reject);
                    }
                }
                catch (error) {
                    reject(error);
                }
            });
        });
    }
    finally {
        stop.abort();
        socket.terminate();
        agent?.destroy();
    }
}
//# sourceMappingURL=volc-plan-asr.js.map