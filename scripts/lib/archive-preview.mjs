import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const launch = promisify(execFile);

export function previewUrl(id, port = '4321', base = '/flow-ledger') {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error('此归档没有可自动打开的标准地址');
  if (typeof port !== 'string' || !/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535) {
    throw new Error('--preview-port 需要 1 至 65535 之间的端口号');
  }
  if (!/^(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(base)) throw new Error('BASE_PATH 不是受支持的站点路径');
  const root = base.replace(/\/$/, '');
  return new URL(`http://127.0.0.1:${+port}${root}/archives/${id}/`).href;
}

export function browserCommand(url, platform = process.platform) {
  if (platform === 'win32') return ['rundll32.exe', ['url.dll,FileProtocolHandler', url]];
  if (platform === 'darwin') return ['open', [url]];
  if (platform === 'linux') return ['xdg-open', [url]];
}

const defaultDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The dev-only marker binds the link to the exact raw input of this archive.
export async function openArchivePreview(url, originalHash, {
  request = globalThis.fetch,
  open = launch,
  platform = process.platform,
  delay = defaultDelay,
} = {}) {
  const destination = new URL(url);
  if (destination.protocol !== 'http:' || destination.hostname !== '127.0.0.1' ||
    destination.username || destination.password || !/^sha256:[a-f0-9]{64}$/.test(originalHash)) return 'not-ready';
  const marker = `data-flow-ledger-archive-preview="${originalHash}"`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await request(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok && response.headers.get('content-type')?.includes('text/html') &&
        (await response.text()).includes(marker)) {
        const command = browserCommand(url, platform);
        if (!command) return 'unavailable';
        try {
          await open(command[0], command[1], { timeout: 2500, windowsHide: true });
          return 'opened';
        } catch {
          return 'unavailable';
        }
      }
      await response.body?.cancel().catch(() => {});
    } catch {
      // Content watcher may not have registered the new file yet, or no dev server is running.
    }
    if (attempt < 2) await delay(250);
  }
  return 'not-ready';
}
