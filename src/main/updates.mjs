import { createHash } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const RELEASE_API = 'https://api.github.com/repos/MOr1s2/Lily/releases/latest';
const RELEASES = 'https://github.com/MOr1s2/Lily/releases';
export const LATEST_RELEASE_PAGE = `${RELEASES}/latest`;
const DOWNLOAD_ROOT = `${RELEASES}/download`;
const UPDATE_CHECK_TIMEOUT_MS = 15_000;
const bundles = {
  'darwin-arm64': 'mac-universal',
  'darwin-x64': 'mac-universal',
  'win32-x64': 'win-x64',
};

export class UpdateCheckError extends Error {}

function versionParts(tag) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (!match) throw new UpdateCheckError('无法识别 GitHub 返回的发布版本。');
  return match.slice(1).map(Number);
}

async function fetchRelease(fetcher) {
  const signal = AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS);
  try {
    const response = await fetcher(RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
    });
    const { status, headers } = response;
    if (status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))) {
      throw new UpdateCheckError('GitHub 暂时限制了检查更新的频率，请稍后再试。');
    }
    if (!response.ok) throw new UpdateCheckError(`无法获取 GitHub 最新发布（HTTP ${status}）。`);
    return await response.json();
  } catch (error) {
    if (error instanceof UpdateCheckError) throw error;
    const code = error?.message ?? '';
    let message = '无法连接 GitHub，请检查网络后再试。';
    if (signal.aborted || error?.name === 'TimeoutError' || /\bERR_(?:CONNECTION_)?TIMED_OUT\b/.test(code)) {
      message = '连接 GitHub 超时，请稍后再试。';
    } else if (/\bERR_CERT_/.test(code)) {
      message = '无法验证 GitHub 的 HTTPS 证书，请检查系统时间或网络代理。';
    } else if (/\bERR_(?:PROXY_|TUNNEL_)/.test(code)) {
      message = '无法通过当前代理连接 GitHub，请检查代理设置。';
    } else if (error instanceof SyntaxError) {
      message = 'GitHub 返回的发布信息无法读取，请稍后再试。';
    }
    throw new UpdateCheckError(message, { cause: error });
  }
}

export async function checkUpdate(current, fetcher, platform = process.platform, arch = process.arch) {
  const release = await fetchRelease(fetcher);
  const installed = versionParts(current);
  const latest = versionParts(release?.tag_name);
  const difference = latest.map((part, index) => part - installed[index]).find(value => value !== 0) ?? 0;
  if (difference <= 0) return { kind: 'current' };

  const version = latest.join('.');
  const target = bundles[`${platform}-${arch}`];
  if (!target || !Array.isArray(release.assets)) return { kind: 'unavailable', version };
  const formats = platform === 'darwin' ? ['dmg', 'zip'] : ['zip'];
  for (const format of formats) {
    const name = `Lily-${version}-${target}.${format}`;
    const url = `${DOWNLOAD_ROOT}/${release.tag_name}/${name}`;
    const match = release.assets.find(item =>
      item?.name === name && item.browser_download_url === url && item.state === 'uploaded' &&
      Number.isSafeInteger(item.size) && item.size > 0 && (!item.digest || /^sha256:[a-f0-9]{64}$/i.test(item.digest)));
    if (match) return { kind: 'newer', version, asset: { name, url, size: match.size, digest: match.digest } };
  }
  return { kind: 'unavailable', version };
}

async function saveArchive(path, directory, archive) {
  await mkdir(directory, { recursive: true });
  const extension = extname(archive);
  const stem = basename(archive, extension);
  for (let index = 0; ; index++) {
    const filename = index ? `${stem} (${index})${extension}` : archive;
    try {
      await copyFile(path, join(directory, filename), constants.COPYFILE_EXCL);
      return filename;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

export async function downloadUpdate(asset, directory, fetcher, signal, onProgress) {
  const work = await mkdtemp(join(tmpdir(), 'lily-update-'));
  const path = join(work, 'download.part');
  const stalled = new AbortController();
  const timer = setTimeout(() => stalled.abort(new Error('下载超时，请重试。')), 60_000);
  const activeSignal = signal ? AbortSignal.any([signal, stalled.signal]) : stalled.signal;
  let bytes = 0;
  let progress = 0;
  const hash = createHash('sha256');
  try {
    const response = await fetcher(asset.url, { credentials: 'omit', redirect: 'follow', signal: activeSignal });
    if (!response.ok || !response.body) throw new Error('下载更新失败，请重试。');
    const meter = new Transform({ transform(chunk, _encoding, done) {
      timer.refresh();
      bytes += chunk.length;
      if (bytes > asset.size) return done(new Error('下载文件大小与发布记录不符。'));
      hash.update(chunk);
      const percent = Math.min(99, Math.floor(bytes * 100 / asset.size));
      if (percent > progress) {
        progress = percent;
        onProgress?.(progress);
      }
      done(null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(path), { signal: activeSignal });
    clearTimeout(timer);
    if (bytes !== asset.size) throw new Error('下载不完整，请重试。');
    if (asset.digest && `sha256:${hash.digest('hex')}` !== asset.digest.toLowerCase()) {
      throw new Error('下载文件校验失败，请重试。');
    }
    activeSignal.throwIfAborted();
    const filename = await saveArchive(path, directory, asset.name);
    onProgress?.(100);
    return filename;
  } finally {
    clearTimeout(timer);
    await rm(work, { recursive: true, force: true });
  }
}
