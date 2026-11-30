import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { packager } from '@electron/packager';
import archiver from 'archiver';
import { mergeMacBundles } from './mac-universal.mjs';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'dist');
const { devDependencies, scripts, ...manifest } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const macHost = process.platform === 'darwin';
const localZips = process.env.LILI_ELECTRON_ZIP_DIR;
const macSigner = process.env.LILI_MAC_CODESIGN;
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
  throw new Error('Set LILI_MAC_CODESIGN to the rcodesign executable to build mac-universal outside macOS.');
}

async function writeZip(bundle, target) {
  const windows = targets[target].platform === 'win32';
  const destination = join(output, `Lili-${manifest.version}-${target}.zip`);
  const temporary = `${destination}.${process.pid}.tmp`;
  const archive = archiver('zip', { zlib: { level: 4 } });
  archive.on('warning', error => archive.destroy(error));
  try {
    const saved = pipeline(archive, createWriteStream(temporary));
    archive.directory(bundle, windows ? 'Lili' : false);
    archive.file(join(root, 'README.md'), { name: windows ? 'Lili/README.md' : 'README.md' });
    await Promise.all([saved, archive.finalize()]);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(destination);
}

const work = await mkdtemp(join(tmpdir(), 'lili-package-'));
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

  for (const target of requested) {
    const { platform, arch } = targets[target];
    const mac = platform === 'darwin';
    const options = { dir: staged, out: join(work, 'bundles'), overwrite: true,
      name: 'Lili', appBundleId: 'com.lili.desktop', appVersion: manifest.version,
      platform, arch, electronVersion: devDependencies.electron, prune: false, asar: true,
      ...(localZips ? { electronZipDir: resolve(localZips) } : {}),
      icon: join(icons, mac ? 'lili.icns' : 'lili.ico'),
      ...(mac ? { appCategoryType: 'public.app-category.productivity',
        asarIntegrityDigest: macHost,
        usageDescription: {
          Microphone: '栗栗使用麦克风听取你说的话。',
          ScreenCapture: '栗栗使用屏幕录制来观察你开启共享的显示器。',
        },
      } : { win32metadata: { CompanyName: '栗栗', ProductName: '栗栗', FileDescription: '栗栗桌面伴侣' } }),
    };
    let [bundle, armBundle] = await packager(arch === 'universal' && !macHost
      ? { ...options, arch: ['x64', 'arm64'] } : options);
    if (armBundle) {
      const merged = join(work, 'bundles', 'Lili-darwin-universal');
      await mergeMacBundles(bundle, armBundle, merged, macSigner);
      bundle = merged;
    }
    if (mac && macSigner) await run(macSigner, ['sign', join(bundle, 'Lili.app')], { maxBuffer: 4 * 1024 * 1024 });
    else if (mac && macHost) await run('codesign', ['--force', '--deep', '--sign', '-', join(bundle, 'Lili.app')]);
    await writeZip(bundle, target);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
