import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { extractAll, extractFile } from '@electron/asar';
import { packager } from '@electron/packager';

const run = promisify(execFile);
const fileExists = path => lstat(path).then(() => true, () => false);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check, message, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error(message);
}

// This runs inside the older packaged Electron fixture, using the production settings UI.
async function exerciseUpdate({ manifest, source, log }) {
  const { BrowserWindow, app, ipcMain, net, safeStorage } = await import('electron');
  const { appendFileSync, createReadStream } = await import('node:fs');
  const { appendFile, writeFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const { join } = await import('node:path');
  const { Readable } = await import('node:stream');
  const record = line => appendFile(log, line + '\n');
  const target = manifest.assets.find(asset => asset.name.endsWith('-setup.exe'));
  const release = 'https://github.com/MOr1s2/Lily/releases';
  net.fetch = async (url, options) => {
    if (url === release + '/latest/download/Lily-update.json') return Response.json(manifest);
    if (url === release + '/download/' + manifest.tag_name + '/' + target.name) {
      await record('Serving the verified setup archive to the previous app');
      return new Response(Readable.toWeb(createReadStream(source, { signal: options.signal })));
    }
    if (url === 'https://api.deepseek.com/models') return Response.json({ data: [{ id: 'deepseek-flash' }] });
    throw new Error('Unexpected test request ' + url);
  };
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, handler) => handle(channel, channel !== 'lily:install-update' ? handler : async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      await record(error.stack);
      throw error;
    }
  });
  const relaunch = app.relaunch.bind(app);
  app.relaunch = options => {
    appendFileSync(log, 'Relaunching from the installed executable\n');
    return relaunch(options);
  };

  async function retry(read) {
    for (let attempt = 0; attempt < 150; attempt++) {
      const value = await read().catch(() => null);
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('The packaged Lily window did not reach the expected state.');
  }

  async function startTest() {
    await record('The previous app reached Electron ready');
    if (!app.isPackaged) throw new Error('Expected a packaged Windows client.');
    const encrypted = await safeStorage.encryptStringAsync('lily-native-update-fixture');
    await writeFile(join(app.getPath('userData'), 'deepseek.key'), encrypted);
    await writeFile(join(app.getPath('userData'), 'fixture-key.sha256'), createHash('sha256').update(encrypted).digest('hex'));
    const findWindow = suffix => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith(suffix));
    const pet = await retry(async () => {
      const win = findWindow('/pet.html');
      return await win?.webContents.executeJavaScript('Boolean(document.querySelector("#avatar[data-ready]"))') ? win : null;
    });
    await pet.webContents.executeJavaScript('window.lily.settings()');
    const settings = await retry(async () => {
      const win = findWindow('/settings.html');
      return await win?.webContents.executeJavaScript('document.getElementById("app-version").textContent.includes("v0.0.1")') ? win : null;
    });
    await settings.webContents.executeJavaScript('document.getElementById("check-update").click()');
    await retry(() => settings.webContents.executeJavaScript(`(() => {
      const button = document.getElementById('download-update');
      return !button.hidden && button.textContent === '下载并安装';
    })()`));
    await record('Verified Windows update offered in settings');
    await settings.webContents.executeJavaScript('document.getElementById("download-update").click()');
  }

  async function failed(error) {
    await record(error.stack);
    app.exit(1);
  }
  try {
    await import('./index.mjs');
    // The app's ESM entry point must finish evaluating before Electron can become ready.
    void app.whenReady().then(startTest).catch(failed);
  } catch (error) {
    await failed(error);
  }
}

assert.equal(process.platform, 'win32', 'Run on a clean Windows build runner.');
const root = join(process.env.LOCALAPPDATA, 'Programs', 'Lily');
assert.equal(await fileExists(root), false, 'Use a runner without a Lily installation.');
const manifest = JSON.parse(await readFile('dist/Lily-update.json', 'utf8'));
const version = manifest.tag_name.slice(1);
const source = resolve('dist', `Lily-${version}-win-x64-setup.exe`);
const work = await mkdtemp(join(tmpdir(), 'Lily update test '));
const profile = join(work, 'profile with spaces');
const log = join(work, 'update.log');
const next = join(root, `app-${version}`);
const previous = join(root, 'app-0.0.1');
const nextExecutable = join(next, 'Lily.exe');
const previousExecutable = join(previous, 'Lily.exe').toLowerCase();
const nextExecutableKey = nextExecutable.toLowerCase();
const shortcut = join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Lily.lnk');
const preferences = JSON.stringify({ proactive: false, imageProvider: 'tokenhub' });
const options = { windowsHide: true, timeout: 180_000 };
let child;

async function fixtureProcesses() {
  const query = `@(Get-CimInstance Win32_Process -Filter "Name = 'Lily.exe'" |
    Select-Object ProcessId,ExecutablePath,CommandLine) | ConvertTo-Json -Compress`;
  const encoded = Buffer.from(query, 'utf16le').toString('base64');
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-EncodedCommand', encoded], { windowsHide: true, timeout: 10_000 });
  const result = stdout.trim() ? [JSON.parse(stdout)].flat() : [];
  return result.filter(process => {
    const executable = process.ExecutablePath?.toLowerCase();
    return executable === nextExecutableKey || executable === previousExecutable;
  });
}

try {
  await mkdir(profile);
  await writeFile(join(profile, 'preferences.json'), preferences);
  await run(source, ['/S'], options);
  assert(await fileExists(shortcut));
  assert(await fileExists(join(root, 'Uninstall.exe')));
  assert.equal((await readFile(join(next, '.lily-version'), 'utf8')).trim(), version);
  const fixture = join(work, 'fixture');
  extractAll(join(next, 'resources', 'app.asar'), fixture);
  const metadata = JSON.parse(await readFile(join(fixture, 'package.json'), 'utf8'));
  metadata.version = '0.0.1';
  metadata.main = 'src/main/update-fixture.mjs';
  await writeFile(join(fixture, 'package.json'), JSON.stringify(metadata));
  const fixtureModule = [
    "import { appendFileSync } from 'node:fs';",
    `appendFileSync(${JSON.stringify(log)}, 'Launching the previous packaged version\\n');`,
    `await (${exerciseUpdate.toString()})(${JSON.stringify({ manifest, source, log })});`,
  ].join('\n');
  await writeFile(join(fixture, 'src', 'main', 'update-fixture.mjs'), fixtureModule);
  const project = JSON.parse(await readFile('package.json', 'utf8'));
  // Package the old fixture with its own ASAR integrity metadata.
  const [bundle] = await packager({
    dir: fixture, out: join(work, 'bundles'), name: 'Lily', platform: 'win32', arch: 'x64',
    electronVersion: project.devDependencies.electron, appVersion: metadata.version, asar: true, prune: false,
    win32metadata: { CompanyName: 'Lily', ProductName: 'Lily' },
  });
  await cp(bundle, previous, { recursive: true });
  await writeFile(join(previous, '.lily-version'), metadata.version);
  await rm(next, { recursive: true });

  let launchError;
  let output = '';
  child = spawn(join(previous, 'Lily.exe'), ['--user-data-dir=' + profile, '--disable-gpu', '--no-sandbox',
    '--enable-logging=stderr', '--proxy-server=http://127.0.0.1:9'],
    { cwd: previous, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.on('error', error => { launchError = error; });
  for (const pipe of [child.stdout, child.stderr]) pipe.on('data', chunk => { output = (output + chunk).slice(-8000); });
  const reopened = await waitFor(async () => {
    if (launchError) throw launchError;
    if (child.exitCode !== null && !await fileExists(nextExecutable)) {
      throw new Error(`The previous app exited with code ${child.exitCode}.\n${output}`);
    }
    return (await fixtureProcesses()).find(process =>
      process.ExecutablePath?.toLowerCase() === nextExecutableKey && !process.CommandLine?.includes(' --type='));
  }, 'The updated Lily did not reopen.', 150_000);
  assert(reopened.CommandLine?.includes(profile), 'The restarted app lost the original profile argument.');
  assert.match(await readFile(log, 'utf8'), /Verified Windows update offered in settings/);
  assert.equal(JSON.parse(extractFile(join(next, 'resources', 'app.asar'), 'package.json')).version, version);
  assert.equal(await readFile(join(profile, 'preferences.json'), 'utf8'), preferences);
  const digest = createHash('sha256').update(await readFile(join(profile, 'deepseek.key'))).digest('hex');
  assert.equal(digest, await readFile(join(profile, 'fixture-key.sha256'), 'utf8'));
  await waitFor(async () => !await fileExists(previous), 'The superseded installation was not cleaned up.');
  const { stdout } = await run('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Lily', '/v', 'DisplayVersion']);
  assert(stdout.trim().endsWith(version));
  console.log('Verified native Windows Setup, settings-driven update, automatic relaunch, and unchanged preferences and encrypted key.');
} catch (error) {
  console.error(error);
  console.error(await readFile(log, 'utf8').catch(() => 'No fixture trace was recorded.'));
  throw error;
} finally {
  child?.kill();
  for (const { ProcessId } of await fixtureProcesses().catch(() => [])) {
    await run('taskkill.exe', ['/PID', String(ProcessId), '/T', '/F'], { windowsHide: true, timeout: 15_000 }).catch(() => {});
  }
  const uninstaller = join(root, 'Uninstall.exe');
  if (await fileExists(uninstaller)) {
    await run(uninstaller, ['/S'], options);
    await waitFor(async () => !await fileExists(root), 'The Windows uninstaller did not remove the installation.');
    await waitFor(async () => !await fileExists(shortcut), 'The Windows uninstaller left a shortcut behind.');
    assert.equal(await readFile(join(profile, 'preferences.json'), 'utf8'), preferences);
  }
  await rm(work, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
}
