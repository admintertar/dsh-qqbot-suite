import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { PLUGIN_HOME } from "../shared/dirs.js";
/** Open the account's Markdown portraits with the operating system file manager. */
export async function openMemoryFolder(appId) {
    const account = createHash('sha256').update(appId).digest('hex');
    const directory = join(PLUGIN_HOME, 'group-memory', account);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const command = process.platform === 'win32' ? 'explorer.exe'
        : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const target = process.platform === 'win32' ? pathToFileURL(directory).href
        .replace(/(?:%[89A-F][0-9A-F])+/gi, escaped => decodeURIComponent(escaped))
        .replaceAll(',', '%2C').replaceAll('=', '%3D') : directory;
    await new Promise((resolve, reject) => {
        // Explorer must be visible. SW_HIDE also hides the folder window it creates.
        const child = spawn(command, [target], { stdio: 'ignore', windowsHide: process.platform !== 'win32' });
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error('系统文件管理器响应超时，请重试。'));
        }, 8000);
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('exit', code => {
            clearTimeout(timer);
            // Explorer returns 1 when it hands the request to the existing desktop shell.
            if (code === 0 || (process.platform === 'win32' && code === 1))
                resolve();
            else
                reject(new Error(`系统文件管理器退出，代码 ${String(code)}`));
        });
    });
}
//# sourceMappingURL=memory-folder.js.map