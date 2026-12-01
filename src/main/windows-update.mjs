import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { downloadUpdate } from './updates.mjs';

const runInstaller = promisify(execFile);
// Electron presents an ASAR as a directory through its usual fs API.
const archiveLstat = process.versions.electron ? createRequire(import.meta.url)('original-fs').promises.lstat : lstat;
const setupName = /^Lily-(\d+\.\d+\.\d+)-win-x64-setup\.exe$/;
const versionDirectory = /^app-(\d+\.\d+\.\d+)$/;
const digest = /^sha256:[0-9a-f]{64}$/i;

function installRoot(localAppData) {
  return typeof localAppData === 'string' && isAbsolute(localAppData) ? join(localAppData, 'Programs', 'Lily') : null;
}

export function windowsUpdateTarget(localAppData, asset) {
  const version = typeof asset?.name === 'string' ? setupName.exec(asset.name)?.[1] : null;
  if (!version || typeof asset.digest !== 'string' || !digest.test(asset.digest)) return null;
  const root = installRoot(localAppData);
  return root ? join(root, 'app-' + version, 'Lily.exe') : null;
}

async function installedVersion(directory, version) {
  const [folder, stamp, executable, asar] = await Promise.all([
    lstat(directory), lstat(join(directory, '.lily-version')),
    lstat(join(directory, 'Lily.exe')), archiveLstat(join(directory, 'resources', 'app.asar')),
  ]);
  return folder.isDirectory() && stamp.isFile() && executable.isFile() && asar.isFile() &&
    (await readFile(join(directory, '.lily-version'), 'utf8')).trim() === version;
}

export async function installWindowsUpdate({ localAppData, asset, fetcher, signal, onProgress, run = runInstaller }) {
  const executable = windowsUpdateTarget(localAppData, asset);
  if (!executable) throw new Error('安装包缺少有效的校验信息。');
  const version = setupName.exec(asset.name)[1];
  const work = await mkdtemp(join(tmpdir(), 'lily-setup-'));
  try {
    const filename = await downloadUpdate(asset, work, fetcher, signal, onProgress);
    signal?.throwIfAborted();
    // Installation can finish safely while the current version is still running.
    await run(join(work, filename), ['/S'], { windowsHide: true, timeout: 300_000 });
    if (!await installedVersion(dirname(executable), version).catch(() => false)) {
      throw new Error('无法找到已安装的 Lily 新版本。');
    }
    return executable;
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

export async function pruneWindowsVersions({ executable, version, localAppData, profile }) {
  const root = installRoot(localAppData);
  const directory = dirname(executable);
  if (!root || resolve(directory).toLowerCase() !== join(root, 'app-' + version).toLowerCase()) return;
  if (!(await lstat(root)).isDirectory() || !(await lstat(join(root, '.lily-install'))).isFile() ||
    !await installedVersion(directory, version)) return;

  const compare = new Intl.Collator('en', { numeric: true });
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const older = versionDirectory.exec(entry.name)?.[1];
    if (!older || !entry.isDirectory() || compare.compare(older, version) >= 0) continue;
    const previous = join(root, entry.name);
    const profilePath = relative(previous, profile);
    if (!profilePath || (!isAbsolute(profilePath) && profilePath !== '..' && !profilePath.startsWith('..' + sep))) continue;
    if (!await installedVersion(previous, older).catch(() => false)) continue;
    const retired = join(root, '.retired-' + randomUUID());
    try {
      await rename(previous, retired);
    } catch {
      continue;
    }
    await rm(retired, { recursive: true, maxRetries: 4, retryDelay: 250 }).catch(() => {});
  }
}
