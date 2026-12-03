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
export const UPDATE_MANIFEST_NAME = 'Lily-update.json';
export const UPDATE_MANIFEST_URL = `${LATEST_RELEASE_PAGE}/download/${UPDATE_MANIFEST_NAME}`;
const DOWNLOAD_ROOT = `${RELEASES}/download`;
const UPDATE_CHECK_TIMEOUT_MS = 15_000;
const UPDATE_MANIFEST_TIMEOUT_MS = 8_000;
const SHA256_DIGEST = /^sha256:[a-f0-9]{64}$/i;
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

async function fetchRelease(fetcher, url, signal) {
  const api = url === RELEASE_API;
  try {
    const response = await fetcher(url, {
      headers: { Accept: api ? 'application/vnd.github+json' : 'application/json' },
      cache: 'no-store', credentials: 'omit', redirect: api ? 'error' : 'follow', signal,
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

function readManifest(manifest) {
  const tag = manifest?.tag_name;
  const assets = manifest?.assets;
  if (typeof tag !== 'string' || !/^v\d+\.\d+\.\d+$/.test(tag) || !Array.isArray(assets) || !assets.length) {
    throw new UpdateCheckError('无法读取 Lily 的发布清单。');
  }
  const prefix = `Lily-${tag.slice(1)}-`;
  if (!assets.every(asset => typeof asset?.name === 'string' && asset.name.startsWith(prefix) &&
      /^[a-z\d.-]+$/i.test(asset.name) && Number.isSafeInteger(asset.size) && asset.size > 0 &&
      typeof asset.digest === 'string' && SHA256_DIGEST.test(asset.digest))) {
    throw new UpdateCheckError('无法读取 Lily 的安装包校验信息。');
  }
  return { tag_name: tag, assets: assets.map(({ name, size, digest }) => ({
    name, size, digest, state: 'uploaded', browser_download_url: `${DOWNLOAD_ROOT}/${tag}/${name}`,
  })) };
}

function selectUpdate(current, release, platform, arch) {
  const installed = versionParts(current);
  const latest = versionParts(release?.tag_name);
  const difference = latest.map((part, index) => part - installed[index]).find(value => value !== 0) ?? 0;
  if (difference <= 0) return { kind: 'current' };

  const version = latest.join('.');
  const target = bundles[`${platform}-${arch}`];
  if (!target || !Array.isArray(release.assets)) return { kind: 'unavailable', version };
  const packages = platform === 'darwin'
    ? [`${target}.dmg`, `mac-${arch}.dmg`, `${target}.zip`, `mac-${arch}.zip`]
    : [`${target}-setup.exe`, `${target}.zip`];
  for (const suffix of packages) {
    const name = `Lily-${version}-${suffix}`;
    const url = `${DOWNLOAD_ROOT}/${release.tag_name}/${name}`;
    const match = release.assets.find(item =>
      item?.name === name && item.browser_download_url === url && item.state === 'uploaded' &&
      Number.isSafeInteger(item.size) && item.size > 0 && (!item.digest || (typeof item.digest === 'string' && SHA256_DIGEST.test(item.digest))));
    if (match) return { kind: 'newer', version, asset: { name, url, size: match.size, digest: match.digest } };
  }
  return { kind: 'unavailable', version };
}

export async function checkUpdate(current, fetcher, platform = process.platform, arch = process.arch) {
  const deadline = AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS);
  try {
    const manifestDeadline = AbortSignal.any([deadline, AbortSignal.timeout(UPDATE_MANIFEST_TIMEOUT_MS)]);
    const release = readManifest(await fetchRelease(fetcher, UPDATE_MANIFEST_URL, manifestDeadline));
    const result = selectUpdate(current, release, platform, arch);
    if (result.kind !== 'unavailable' || !bundles[`${platform}-${arch}`]) return result;
  } catch {
    // Older releases can omit the manifest. Split builds can omit a platform.
  }
  return selectUpdate(current, await fetchRelease(fetcher, RELEASE_API, deadline), platform, arch);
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
