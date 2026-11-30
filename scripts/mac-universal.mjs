import { execFile } from 'node:child_process';
import { chmod, copyFile, cp, open, readFile, readdir, readlink, stat } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const INTEL = 0x01000007;
const APPLE = 0x0100000c;

async function entries(root) {
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  return new Map(files.filter(entry => !entry.isDirectory()).map(entry => [
    relative(root, join(entry.parentPath, entry.name)), entry,
  ]));
}

async function architecture(path) {
  const handle = await open(path);
  try {
    const header = Buffer.alloc(8);
    await handle.read(header);
    return header.readUInt32LE() === 0xfeedfacf ? header.readUInt32LE(4) : null;
  } finally {
    await handle.close();
  }
}

// Electron ships a separate V8 snapshot for each architecture. All other
// resources and symlinks must match across both builds.
export async function mergeMacBundles(intel, apple, destination, rcodesign) {
  await cp(intel, destination, { recursive: true, verbatimSymlinks: true });
  const app = 'Lily.app';
  const intelApp = join(intel, app);
  const appleApp = join(apple, app);
  const left = await entries(intelApp);
  const right = await entries(appleApp);
  for (const [name, entry] of left) {
    const peer = right.get(name);
    if (!peer && basename(name) === 'v8_context_snapshot.x86_64.bin') continue;
    const first = join(intelApp, name);
    const second = join(appleApp, name);
    if (entry.isSymbolicLink() && peer?.isSymbolicLink()) {
      if (await readlink(first) === await readlink(second)) continue;
    } else if (entry.isFile() && peer?.isFile()) {
      const [intelType, appleType] = await Promise.all([architecture(first), architecture(second)]);
      if (intelType === INTEL && appleType === APPLE) {
        const merged = join(destination, app, name);
        await run(rcodesign, ['macho-universal-create', '--output', merged, first, second]);
        await chmod(merged, (await stat(first)).mode & 0o777);
        continue;
      }
      if (intelType === null && appleType === null && (await readFile(first)).equals(await readFile(second))) continue;
    }
    throw new Error(`Cannot merge mismatched files in the macOS packages: ${name}`);
  }
  for (const [name, entry] of right) {
    if (left.has(name)) continue;
    if (!entry.isFile() || basename(name) !== 'v8_context_snapshot.arm64.bin') {
      throw new Error(`Unexpected file in the Apple silicon package: ${name}`);
    }
    await copyFile(join(appleApp, name), join(destination, app, name));
  }
}
