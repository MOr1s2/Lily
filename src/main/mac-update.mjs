import { execFile } from 'node:child_process';
import { constants, existsSync, renameSync } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { downloadUpdate } from './updates.mjs';

const run = promisify(execFile);
const diskUtility = '/usr/bin/hdiutil';
const bundleId = 'com.lily.desktop';
const sha256 = /^sha256:[a-f0-9]{64}$/i;

function verifiedDiskImage(asset) {
  return typeof asset?.name === 'string' && asset.name.endsWith('.dmg') &&
    typeof asset.digest === 'string' && sha256.test(asset.digest);
}

export async function macUpdateTarget(executable, asset) {
  if (!verifiedDiskImage(asset)) return null;
  const bin = dirname(executable);
  const contents = dirname(bin);
  const bundle = dirname(contents);
  if (basename(executable) !== 'Lily' || basename(bin) !== 'MacOS' || basename(contents) !== 'Contents' || !bundle.endsWith('.app')) return null;
  try {
    if (!(await lstat(bundle)).isDirectory()) return null;
    await access(dirname(bundle), constants.W_OK);
    return bundle;
  } catch {
    return null;
  }
}

async function verifyBundle(bundle, version, signal) {
  const plist = join(bundle, 'Contents', 'Info.plist');
  const options = { signal, timeout: 30_000 };
  const field = async name => {
    const { stdout } = await run('/usr/bin/plutil', ['-extract', name, 'raw', '-o', '-', plist], options);
    return stdout.trim();
  };
  const [id, foundVersion, executable] = await Promise.all([
    field('CFBundleIdentifier'), field('CFBundleShortVersionString'), field('CFBundleExecutable'),
  ]);
  if (id !== bundleId || foundVersion !== version || executable !== 'Lily') throw new Error('安装包与 Lily 版本不匹配。');
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], options);
}

export function replaceMacBundle(current, replacement, backup) {
  renameSync(current, backup);
  try {
    renameSync(replacement, current);
  } catch (error) {
    renameSync(backup, current);
    throw error;
  }
}

export async function installMacUpdate({ target, asset, version, fetcher, signal, onProgress }) {
  if (!verifiedDiskImage(asset)) throw new Error('安装包缺少有效的校验信息。');
  const original = await lstat(target);
  if (!original.isDirectory()) throw new Error('找不到可替换的 Lily。');
  const work = await mkdtemp(join(dirname(target), '.lily-update-'));
  const mount = join(work, 'volume');
  const replacement = join(work, 'Lily.app');
  const backup = join(work, 'previous.app');
  let mounted = false;
  let replaced = false;
  try {
    const archive = await downloadUpdate(asset, work, fetcher, signal, onProgress);
    signal?.throwIfAborted();
    await mkdir(mount);
    const originalDevice = (await stat(mount)).dev;
    try {
      await run(diskUtility, ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, join(work, archive)], { timeout: 90_000 });
      mounted = true;
      signal?.throwIfAborted();
      const source = join(mount, 'Lily.app');
      if (!(await lstat(source)).isDirectory()) throw new Error('安装包里找不到 Lily。');
      await run('/usr/bin/ditto', [source, replacement], { signal, timeout: 120_000 });
    } finally {
      const currentDevice = await stat(mount).then(info => info.dev, () => originalDevice);
      mounted ||= currentDevice !== originalDevice;
      if (mounted) {
        await run(diskUtility, ['detach', mount, '-quiet'], { timeout: 20_000 }).catch(() =>
          run(diskUtility, ['detach', mount, '-quiet', '-force'], { timeout: 20_000 }));
        mounted = false;
      }
    }
    await verifyBundle(replacement, version, signal);
    const current = await lstat(target);
    if (current.ino !== original.ino || current.dev !== original.dev) throw new Error('Lily 的安装位置已变化，请重新检查更新。');
    signal?.throwIfAborted();
    replaceMacBundle(target, replacement, backup);
    replaced = true;
  } finally {
    if (!mounted && (replaced || !existsSync(backup))) await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
