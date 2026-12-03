import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeUpdateManifest } from '../scripts/update-manifest.mjs';

test('split builds produce a single manifest of the release files present', async t => {
  const output = await mkdtemp(join(tmpdir(), 'lily-release-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const version = '0.1.18';
  const windows = 'Lily-0.1.18-win-x64-setup.exe';
  const mac = 'Lily-0.1.18-mac-universal.dmg';
  for (const extra of ['Lily-0.1.17-mac-universal.dmg', 'Lily-0.1.18-mac-universal.42.tmp.dmg']) {
    await writeFile(join(output, extra), 'irrelevant');
  }
  await assert.rejects(writeUpdateManifest(output, version), /找不到/);
  await writeFile(join(output, windows), 'win');
  const path = await writeUpdateManifest(output, version);
  assert.deepEqual(JSON.parse(await readFile(path)).assets.map(asset => asset.name), [windows]);
  await writeFile(join(output, mac), 'mac');
  await Promise.all([writeUpdateManifest(output, version), writeUpdateManifest(output, version)]);
  const asset = (name, data) => ({ name, size: data.length, digest: 'sha256:' + createHash('sha256').update(data).digest('hex') });
  assert.deepEqual(JSON.parse(await readFile(path)), { tag_name: 'v' + version, assets: [asset(mac, 'mac'), asset(windows, 'win')] });
  await rm(join(output, windows));
  await writeUpdateManifest(output, version);
  assert.deepEqual(JSON.parse(await readFile(path)).assets, [asset(mac, 'mac')]);
});
