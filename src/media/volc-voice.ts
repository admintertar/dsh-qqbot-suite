import { mediaFetch } from './system-proxy.ts';
import { randomUUID } from 'node:crypto';
import { readLimited } from './service-http.ts';

function headers(key: string, resource: string): Record<string, string> {
  if (!key || !resource) throw new Error('请填写豆包语音新版控制台的 API Key 和资源 ID。');
  return { 'Content-Type': 'application/json', 'X-Api-Key': key, 'X-Api-Resource-Id': resource, 'X-Api-Request-Id': randomUUID() };
}

export async function volcAsr(base: string, key: string, resource: string, audio: Blob, signal: AbortSignal): Promise<string> {
  const response = await mediaFetch(`${base}/auc/bigmodel/recognize/flash`, {
    method: 'POST', signal, redirect: 'error', headers: { ...headers(key, resource), 'X-Api-Sequence': '-1' },
    body: JSON.stringify({ user: { uid: 'qqbot-suite' }, audio: { data: Buffer.from(await audio.arrayBuffer()).toString('base64') }, request: { model_name: 'bigmodel' } }),
  });
  const status = response.headers.get('X-Api-Status-Code');
  if (!response.ok || status !== '20000000') throw new Error(`豆包语音识别失败（HTTP ${response.status}，状态 ${status ?? '未知'}）。`);
  const data = JSON.parse((await readLimited(response, 1024 * 1024)).toString());
  if (typeof data.result?.text !== 'string' || !data.result.text.trim()) throw new Error('豆包语音没有返回识别结果。');
  return data.result.text.trim();
}

export async function volcTts(base: string, key: string, resource: string, text: string, speaker: string, format: string, signal: AbortSignal, limit: number, plan = false): Promise<Buffer> {
  if (format !== 'mp3') throw new Error('豆包语音在 QQ Bot Suite 中使用 mp3 格式。');
  const response = await mediaFetch(`${base}/tts/unidirectional${plan ? '' : '/sse'}`, {
    method: 'POST', signal, redirect: 'error', headers: headers(key, resource),
    body: JSON.stringify({ user: { uid: 'qqbot-suite' }, req_params: { text, speaker, audio_params: { format, sample_rate: 24000 } } }),
  });
  if (!response.ok) throw new Error(`豆包语音合成失败（HTTP ${response.status}）。`);
  const stream = (await readLimited(response, limit * 2)).toString();
  const chunks: Buffer[] = [];
  let size = 0, finished = false;
  for (const line of stream.split(/\r?\n/)) {
    if (!line.trim() || (!plan && !line.startsWith('data:'))) continue;
    const event = JSON.parse(plan ? line : line.slice(5));
    if (event.code === 20000000) { finished = true; break; }
    if ((event.code ?? 0) !== 0) throw new Error(`豆包语音合成失败（状态 ${Number(event.code)}）。`);
    if (typeof event.data !== 'string') continue;
    const chunk = Buffer.from(event.data, 'base64');
    size += chunk.length;
    if (size > limit) throw new Error('语音合成结果超过大小限制。');
    chunks.push(chunk);
  }
  if (!finished || !size) throw new Error('豆包语音没有返回完整音频。');
  return Buffer.concat(chunks, size);
}
