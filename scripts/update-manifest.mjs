import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import project from '../package.json' with { type: 'json' };
import { UPDATE_MANIFEST_NAME } from '../src/main/updates.mjs';

const archiveSuffix = /^(?:win-x64(?:-setup\.exe|\.zip)|mac-(?:universal|arm64|x64)\.(?:dmg|zip))$/;

async function archives(directory, version) {
  const prefix = `Lily-${version}-`;
  const entries = await readdir(directory, { withFileTypes: true });
  const names = entries.filter(entry => entry.isFile() && entry.name.startsWith(prefix) &&
    archiveSuffix.test(entry.name.slice(prefix.length))).map(entry => entry.name).sort();
  return Promise.all(names.map(async name => {
    const { size, ino, mtimeMs } = await stat(join(directory, name));
    return { name, size, ino, mtimeMs };
  }));
}

export async function writeUpdateManifest(directory, version) {
  const destination = join(directory, UPDATE_MANIFEST_NAME);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    let files = await archives(directory, version);
    for (;;) {
      if (!files.length) throw new Error(`找不到 v${version} 的发布安装包。`);
      const assets = [];
      for (const { name, size } of files) {
        if (!size) throw new Error(`安装包为空：${name}`);
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(join(directory, name))) hash.update(chunk);
        assets.push({ name, size, digest: `sha256:${hash.digest('hex')}` });
      }
      await writeFile(temporary, JSON.stringify({ tag_name: `v${version}`, assets }, null, 2) + '\n');
      await rename(temporary, destination);
      // A parallel package job can finish an archive while this one is hashing.
      const latest = await archives(directory, version);
      if (JSON.stringify(latest) === JSON.stringify(files)) return destination;
      files = latest;
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await writeUpdateManifest(resolve(process.argv[2] ?? 'dist'), project.version));
}
