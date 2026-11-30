import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { packager } from '@electron/packager';
import archiver from 'archiver';
import { mergeMacBundles } from './mac-universal.mjs';
import { UPDATE_MANIFEST_NAME } from '../src/main/updates.mjs';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'dist');
const { devDependencies, scripts, ...manifest } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const macHost = process.platform === 'darwin';
const localZips = process.env.LILY_ELECTRON_ZIP_DIR;
const macSigner = process.env.LILY_MAC_CODESIGN;
const nsisCompiler = process.env.LILY_MAKENSIS || 'makensis';
const targets = {
  'win-x64': { platform: 'win32', arch: 'x64' },
  'mac-universal': { platform: 'darwin', arch: 'universal' },
  'mac-arm64': { platform: 'darwin', arch: 'arm64' },
  'mac-x64': { platform: 'darwin', arch: 'x64' },
};
const selected = process.argv.slice(2);
const defaultMacTargets = macHost || macSigner ? ['mac-universal'] : ['mac-arm64', 'mac-x64'];
const requested = selected.length ? [...new Set(selected)] : ['win-x64', ...defaultMacTargets];
for (const target of requested) {
  if (!Object.hasOwn(targets, target)) throw new Error(`Unknown target ${target}. Use ${Object.keys(targets).join(', ')}.`);
}
if (requested.includes('mac-universal') && !macHost && !macSigner) {
  throw new Error('Set LILY_MAC_CODESIGN to the rcodesign executable to build mac-universal outside macOS.');
}

async function writeZip(bundle, target) {
  const windows = targets[target].platform === 'win32';
  const destination = join(output, `Lily-${manifest.version}-${target}.zip`);
  const temporary = `${destination}.${process.pid}.tmp`;
  const archive = archiver('zip', { zlib: { level: 4 } });
  archive.on('warning', error => archive.destroy(error));
  try {
    const saved = pipeline(archive, createWriteStream(temporary));
    archive.directory(bundle, windows ? 'Lily' : false);
    archive.file(join(root, 'README.md'), { name: windows ? 'Lily/README.md' : 'README.md' });
    await Promise.all([saved, archive.finalize()]);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(destination);
  return destination;
}

async function writeDmg(bundle, target, work) {
  const contents = await mkdtemp(join(work, 'disk-image-'));
  await Promise.all([
    cp(join(bundle, 'Lily.app'), join(contents, 'Lily.app'), { recursive: true, verbatimSymlinks: true }),
    symlink('/Applications', join(contents, 'Applications')),
  ]);
  const name = `Lily-${manifest.version}-${target}`;
  const destination = join(output, `${name}.dmg`);
  const temporary = join(output, `${name}.${process.pid}.tmp.dmg`);
  try {
    await run('hdiutil', ['create', '-volname', 'Lily', '-fs', 'HFS+', '-format', 'UDZO', '-srcfolder', contents, temporary]);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(destination);
  return destination;
}

async function writeWindowsInstaller(bundle, target, icon) {
  const destination = join(output, `Lily-${manifest.version}-${target}-setup.exe`);
  const temporary = `${destination}.${process.pid}.tmp.exe`;
  const option = process.platform === 'win32' ? '/' : '-';
  try {
    await run(nsisCompiler, [
      `${option}DLILY_VERSION=${manifest.version}`,
      `${option}DLILY_BUNDLE=${bundle}`,
      `${option}DLILY_SETUP=${temporary}`,
      `${option}DLILY_ICON=${icon}`,
      join(root, 'scripts', 'windows-installer.nsi'),
    ]);
    await rename(temporary, destination);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Install NSIS or set LILY_MAKENSIS to the makensis executable.');
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(destination);
  return destination;
}

async function writeUpdateManifest(archives) {
  const assets = [];
  for (const archive of archives) {
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of createReadStream(archive)) {
      size += chunk.length;
      hash.update(chunk);
    }
    assets.push({ name: basename(archive), size, digest: `sha256:${hash.digest('hex')}` });
  }
  const destination = join(output, UPDATE_MANIFEST_NAME);
  const temporary = `${destination}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ tag_name: `v${manifest.version}`, assets }, null, 2) + '\n');
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(destination);
}

const work = await mkdtemp(join(tmpdir(), 'lily-package-'));
try {
  const staged = join(work, 'app');
  const icons = join(root, 'src', 'renderer', 'assets');
  await mkdir(output, { recursive: true });
  await mkdir(staged);
  await Promise.all([
    cp(join(root, 'src'), join(staged, 'src'), { recursive: true }),
    cp(join(root, 'THIRD_PARTY_NOTICES.txt'), join(staged, 'THIRD_PARTY_NOTICES.txt')),
    writeFile(join(staged, 'package.json'), JSON.stringify(manifest, null, 2) + '\n'),
  ]);

  const archives = [];
  for (const target of requested) {
    const { platform, arch } = targets[target];
    const mac = platform === 'darwin';
    const options = { dir: staged, out: join(work, 'bundles'), overwrite: true,
      name: 'Lily', appBundleId: 'com.lily.desktop', appVersion: manifest.version,
      platform, arch, electronVersion: devDependencies.electron, prune: false, asar: true,
      ...(localZips ? { electronZipDir: resolve(localZips) } : {}),
      icon: join(icons, mac ? 'lily.icns' : 'lily.ico'),
      ...(mac ? { appCategoryType: 'public.app-category.productivity',
        asarIntegrityDigest: macHost,
        usageDescription: {
          Microphone: 'Lily 使用麦克风听取你说的话。',
          ScreenCapture: 'Lily 使用屏幕录制来观察你开启共享的显示器。',
        },
      } : { win32metadata: { CompanyName: 'Lily', ProductName: 'Lily', FileDescription: 'Lily 桌面伴侣' } }),
    };
    let [bundle, armBundle] = await packager(arch === 'universal' && !macHost
      ? { ...options, arch: ['x64', 'arm64'] } : options);
    if (armBundle) {
      const merged = join(work, 'bundles', 'Lily-darwin-universal');
      await mergeMacBundles(bundle, armBundle, merged, macSigner);
      bundle = merged;
    }
    if (mac && macSigner) await run(macSigner, ['sign', join(bundle, 'Lily.app')], { maxBuffer: 4 * 1024 * 1024 });
    else if (mac && macHost) await run('codesign', ['--force', '--deep', '--sign', '-', join(bundle, 'Lily.app')]);
    archives.push(await writeZip(bundle, target));
    if (!mac) archives.push(await writeWindowsInstaller(bundle, target, options.icon));
    if (mac && macHost) archives.push(await writeDmg(bundle, target, work));
  }
  await writeUpdateManifest(archives);
} finally {
  await rm(work, { recursive: true, force: true });
}
