import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export function windowsProfileDirectory(current, previous, keyFile) {
  const marker = join(previous, '.lily-profile');
  if (existsSync(marker)) return previous;
  if (existsSync(join(current, keyFile))) return current;
  const hasSettings = directory => ['preferences.json', 'appearance.json'].some(name => existsSync(join(directory, name)));
  if (!existsSync(join(previous, keyFile)) && (hasSettings(current) || !hasSettings(previous))) return current;
  // Keep Chromium's encryption state with the profile, even after the last key is removed.
  try {
    writeFileSync(marker, '', { flag: 'a' });
  } catch (error) {
    console.warn('无法记录旧版配置目录。', error.code);
  }
  return previous;
}

export async function readLocalState(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function writeLocalState(path, value, signal) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, signal });
    signal?.throwIfAborted();
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
