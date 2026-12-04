import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ProxyAgent } from 'undici';
import { HttpsProxyAgent } from 'https-proxy-agent';
const run = promisify(execFile);
const script = '$ErrorActionPreference="Stop"; $u=[uri]$env:QQSUITE_PROXY_TARGET; $p=[Net.WebRequest]::GetSystemWebProxy(); if (!$p.IsBypassed($u)) { $p.GetProxy($u).AbsoluteUri }';
const scutil = '/usr/sbin/scutil';
const routes = new Map();
const dispatchers = new Map();
function proxySetting(settings, name) {
    const match = settings.match(new RegExp(`^\\s*${name}\\s*:\\s*(.*?)\\s*$`, 'm'));
    return match?.[1];
}
function matchesBypass(hostname, settings) {
    if (proxySetting(settings, 'ExcludeSimpleHostnames') === '1' && !hostname.includes('.'))
        return true;
    const list = settings.match(/^\s*ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)^\s*\}/m)?.[1];
    if (!list)
        return false;
    return [...list.matchAll(/^\s*\d+\s*:\s*(\S+)\s*$/gm)].some(([, entry]) => {
        const rule = entry.toLowerCase();
        const host = hostname.toLowerCase();
        if (rule === '<local>')
            return !host.includes('.');
        if (rule.startsWith('*.'))
            return host.endsWith(rule.slice(1)) || host === rule.slice(2);
        return host === rule;
    });
}
export function macSystemProxy(settings, address) {
    const url = new URL(address);
    const protocol = url.protocol === 'wss:' ? 'https:' : url.protocol;
    if (!['http:', 'https:'].includes(protocol) || matchesBypass(url.hostname, settings))
        return '';
    const preferred = protocol === 'https:' ? ['HTTPS', 'HTTP'] : ['HTTP', 'HTTPS'];
    for (const prefix of preferred) {
        if (proxySetting(settings, `${prefix}Enable`) !== '1')
            continue;
        const host = proxySetting(settings, `${prefix}Proxy`);
        const port = proxySetting(settings, `${prefix}Port`);
        if (!host || !port || !/^\d+$/.test(port))
            continue;
        return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;
    }
    return '';
}
async function proxyFor(address) {
    const url = new URL(address);
    if (url.protocol === 'wss:')
        url.protocol = 'https:';
    if (!['http:', 'https:'].includes(url.protocol))
        return '';
    if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
        return '';
    const cached = routes.get(url.origin);
    if (cached && cached.expires > Date.now())
        return cached.result;
    const result = querySystemProxy(url).catch((error) => {
        routes.delete(url.origin);
        throw error;
    });
    if (routes.size >= 64)
        routes.delete(routes.keys().next().value);
    routes.set(url.origin, { expires: Date.now() + 30_000, result });
    return result;
}
async function querySystemProxy(url) {
    try {
        if (process.platform === 'win32') {
            const systemRoot = process.env.SystemRoot || 'C:\\Windows';
            const executable = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
            const { stdout } = await run(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {
                windowsHide: true, timeout: 8000, maxBuffer: 4096, env: { ...process.env, QQSUITE_PROXY_TARGET: url.origin },
            });
            return stdout.trim();
        }
        if (process.platform === 'darwin') {
            const { stdout } = await run(scutil, ['--proxy'], { timeout: 8000, maxBuffer: 16_384 });
            return macSystemProxy(stdout, url.origin);
        }
        return '';
    }
    catch {
        throw new Error(`读取 ${process.platform === 'darwin' ? 'macOS' : 'Windows'} 系统代理失败，请检查系统网络设置。`);
    }
}
export async function mediaFetch(input, init = {}) {
    const address = input.toString();
    const proxy = await proxyFor(address);
    let dispatcher;
    if (proxy) {
        dispatcher = dispatchers.get(proxy);
        if (!dispatcher) {
            dispatcher = new ProxyAgent(proxy);
            dispatchers.set(proxy, dispatcher);
        }
    }
    try {
        // Node fetch accepts the public undici Dispatcher interface across its bundled versions.
        return await fetch(input, { ...init, ...(dispatcher ? { dispatcher: dispatcher } : {}) });
    }
    catch (error) {
        if (init.signal?.aborted)
            throw error;
        const code = error?.cause?.code;
        throw new Error(`无法连接 ${new URL(address).hostname}（${proxy ? '系统代理' : '直连'}${code && /^[A-Z0-9_]+$/.test(code) ? `，${code}` : ''}）。`);
    }
}
export async function mediaSocketAgent(address) {
    const proxy = await proxyFor(address);
    return proxy ? new HttpsProxyAgent(proxy) : undefined;
}
//# sourceMappingURL=system-proxy.js.map