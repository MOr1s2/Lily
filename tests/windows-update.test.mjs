import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkUpdate } from '../src/main/updates.mjs';
import { windowsProfileDirectory } from '../src/main/local-state.mjs';
import { installWindowsUpdate, pruneWindowsVersions, windowsUpdateTarget } from '../src/main/windows-update.mjs';

test('a migrated Windows profile survives key removal and respects an existing new profile', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lily-profile-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previous = join(directory, '栗栗');
  const current = join(directory, 'Lily');
  await Promise.all([mkdir(previous), mkdir(current)]);
  const key = 'deepseek.key';
  const select = () => windowsProfileDirectory(current, previous, key);
  assert.equal(select(), current);
  await writeFile(join(previous, key), 'fixture');
  await writeFile(join(current, key), 'fixture');
  assert.equal(select(), current);
  await rm(join(current, key));
  assert.equal(select(), previous);
  await rm(join(previous, key));
  assert.equal(select(), previous);
  await rm(join(previous, '.lily-profile'));
  await writeFile(join(previous, 'appearance.json'), '{}');
  await writeFile(join(current, 'preferences.json'), '{}');
  assert.equal(select(), current);
  await rm(join(current, 'preferences.json'));
  assert.equal(select(), previous);
});

const setup = (version, data) => {
  const name = `Lily-${version}-win-x64-setup.exe`;
  return { name, url: `https://github.com/MOr1s2/Lily/releases/download/v${version}/${name}`,
    size: data.length, digest: `sha256:${createHash('sha256').update(data).digest('hex')}` };
};

async function installedVersion(root, version) {
  const directory = join(root, `app-${version}`);
  await mkdir(join(directory, 'resources'), { recursive: true });
  await Promise.all([
    writeFile(join(directory, '.lily-version'), version),
    writeFile(join(directory, 'Lily.exe'), 'exe'),
    writeFile(join(directory, 'resources', 'app.asar'), 'asar'),
  ]);
  return directory;
}

test('Windows prefers the EXE installer and requires a digest for automatic installation', async () => {
  const asset = setup('0.1.13', Buffer.from('installer'));
  const zip = { ...asset, name: 'Lily-0.1.13-win-x64.zip' };
  const fetcher = async () => Response.json({ tag_name: 'v0.1.13', assets: [zip, asset] });
  assert.deepEqual(await checkUpdate('0.1.12', fetcher, 'win32', 'x64'), { kind: 'newer', version: '0.1.13', asset });
  const local = join(tmpdir(), 'Lily Windows');
  assert.equal(windowsUpdateTarget(local, asset), join(local, 'Programs', 'Lily', 'app-0.1.13', 'Lily.exe'));
  assert.equal(windowsUpdateTarget(local, { ...asset, digest: undefined }), null);
  assert.equal(windowsUpdateTarget(local, zip), null);
  assert.equal(windowsUpdateTarget('outside the profile', asset), null);
});

test('Windows verifies setup before launching it and checks the installed version before restarting', async t => {
  const localAppData = await mkdtemp(join(tmpdir(), 'lily-install-windows-'));
  t.after(() => rm(localAppData, { recursive: true, force: true }));
  const bytes = Buffer.from('test setup bytes');
  const asset = setup('0.1.13', bytes);
  const target = windowsUpdateTarget(localAppData, asset);
  const progress = [];
  const options = { localAppData, asset, fetcher: async () => new Response(bytes) };
  let invocations = 0;
  const run = async (installer, args, spawnOptions) => {
    invocations++;
    assert.deepEqual(await readFile(installer), bytes);
    assert.deepEqual(args, ['/S']);
    assert.equal(spawnOptions.windowsHide, true);
    assert.equal(installer.endsWith(asset.name), true);
  };

  await assert.rejects(installWindowsUpdate({ ...options, fetcher: async () => new Response(Buffer.alloc(bytes.length)), run }), /校验失败/);
  const cancel = new AbortController();
  await assert.rejects(installWindowsUpdate({
    ...options, run, signal: cancel.signal, onProgress: value => { if (value === 100) cancel.abort(); },
  }), { name: 'AbortError' });
  assert.equal(invocations, 0);
  await assert.rejects(installWindowsUpdate({ ...options, run }), /无法找到已安装/);
  const result = await installWindowsUpdate({
    ...options, onProgress: value => progress.push(value),
    run: async (...args) => {
      await run(...args);
      await installedVersion(join(localAppData, 'Programs', 'Lily'), '0.1.13');
    },
  });
  assert.equal(result, target);
  assert.equal(progress.at(-1), 100);
});

test('Windows prunes older installed versions and preserves profiles and unrelated folders', async t => {
  const localAppData = await mkdtemp(join(tmpdir(), 'lily-install-prune-'));
  t.after(() => rm(localAppData, { recursive: true, force: true }));
  const root = join(localAppData, 'Programs', 'Lily');
  const old = await installedVersion(root, '0.1.8');
  const profileParent = await installedVersion(root, '0.1.9');
  const current = await installedVersion(root, '0.1.13');
  await installedVersion(root, '0.1.14');
  await mkdir(join(root, 'app-0.1.7'));
  const profile = join(profileParent, 'profile');
  await mkdir(profile);
  await writeFile(join(profile, 'preferences.json'), '{"proactive":false}');
  await writeFile(join(root, '.lily-install'), 'Lily');
  await pruneWindowsVersions({ executable: join(current, 'Lily.exe'), version: '0.1.13', localAppData, profile });
  await assert.rejects(readFile(join(old, '.lily-version')), { code: 'ENOENT' });
  assert.deepEqual((await readdir(root)).sort(), ['.lily-install', 'app-0.1.13', 'app-0.1.14', 'app-0.1.7', 'app-0.1.9']);
  assert.equal(await readFile(join(profile, 'preferences.json'), 'utf8'), '{"proactive":false}');
});
