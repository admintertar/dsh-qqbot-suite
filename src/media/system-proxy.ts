import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ProxyAgent } from 'undici';
import { HttpsProxyAgent } from 'https-proxy-agent';

const run = promisify(execFile);
const script = '$ErrorActionPreference="Stop"; $u=[uri]$env:QQSUITE_PROXY_TARGET; $p=[Net.WebRequest]::GetSystemWebProxy(); if (!$p.IsBypassed($u)) { $p.GetProxy($u).AbsoluteUri }';
const routes = new Map<string, { expires: number; result: Promise<string> }>();
const dispatchers = new Map<string, ProxyAgent>();

async function proxyFor(address: string): Promise<string> {
  if (process.platform !== 'win32') return '';
  const url = new URL(address);
  if (url.protocol === 'wss:') url.protocol = 'https:';
  if (!['http:', 'https:'].includes(url.protocol)) return '';
  if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return '';
  const cached = routes.get(url.origin);
  if (cached && cached.expires > Date.now()) return cached.result;
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const executable = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = run(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, timeout: 8000, maxBuffer: 4096, env: { ...process.env, QQSUITE_PROXY_TARGET: url.origin },
  }).then(({ stdout }) => stdout.trim(), () => { throw new Error('读取 Windows 系统代理失败，请检查系统网络设置。'); });
  if (routes.size >= 64) routes.delete(routes.keys().next().value!);
  routes.set(url.origin, { expires: Date.now() + 30_000, result });
  return result;
}

export async function mediaFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const address = input.toString();
  const proxy = await proxyFor(address);
  let dispatcher: ProxyAgent | undefined;
  if (proxy) {
    dispatcher = dispatchers.get(proxy);
    if (!dispatcher) {
      dispatcher = new ProxyAgent(proxy);
      dispatchers.set(proxy, dispatcher);
    }
  }
  try {
    // Node fetch accepts the public undici Dispatcher interface across its bundled versions.
    return await fetch(input, { ...init, ...(dispatcher ? { dispatcher: dispatcher as unknown as RequestInit['dispatcher'] } : {}) });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    const code = (error as { cause?: { code?: string } })?.cause?.code;
    throw new Error(`无法连接 ${new URL(address).hostname}（${proxy ? '系统代理' : '直连'}${code && /^[A-Z0-9_]+$/.test(code) ? `，${code}` : ''}）。`);
  }
}

export async function mediaSocketAgent(address: string) {
  const proxy = await proxyFor(address);
  return proxy ? new HttpsProxyAgent(proxy) : undefined;
}
