import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DeepSeek, DeepSeekError, readReply, speechLines, userIssue } from '../src/main/deepseek.mjs';
import { Observations } from '../src/main/observations.mjs';
import { checkUpdate, downloadUpdate, UPDATE_MANIFEST_URL, UpdateCheckError } from '../src/main/updates.mjs';
import { fetchGitHubUpdate } from '../src/main/update-http.mjs';
import { macUpdateTarget, replaceMacBundle } from '../src/main/mac-update.mjs';
import { fitCapture, RETENTION_MS } from '../src/shared/policy.mjs';
import { VoiceActivity } from '../src/shared/vad.mjs';

test('capture fits portrait and ultrawide displays inside a 1080p frame', () => {
  assert.deepEqual(fitCapture(1080, 1920), { x: 656, y: 0, w: 608, h: 1080 });
  assert.deepEqual(fitCapture(3440, 1440), { x: 0, y: 138, w: 1920, h: 804 });
  assert.deepEqual(fitCapture(3840, 2160), { x: 0, y: 0, w: 1920, h: 1080 });
});

test('five-second batches contain at most five new frames and expire with their summaries', () => {
  const log = new Observations();
  const base = 1_000_000;
  const jpg = Buffer.from([0xff, 0xd8]);
  for (let second = 0; second < 5; second++) log.addFrame(jpg, base + second * 1000);
  const earlier = log.batch(0, base + 4999);
  assert.equal(earlier.length, 5);
  for (let second = 5; second < 10; second++) log.addFrame(jpg, base + second * 1000);
  log.addFrame(jpg, base + 9005);
  const later = log.batch(earlier.at(-1).at, base + 9999);
  assert.equal(later.length, 5);
  assert(later.every(frame => !earlier.includes(frame)));
  log.addSummary('第二批', later, base + 10_000);
  log.addSummary('第一批', earlier, base + 10_001);
  assert.deepEqual(log.context('现在', base + 10_001).summaries.map(item => item.text), ['第一批', '第二批']);
  assert.equal(log.context('现在', base + 10_001).expiresAt, earlier[0].at + RETENTION_MS);
  assert.deepEqual(log.context('现在', base + RETENTION_MS).summaries.map(item => item.text), ['第二批']);
  assert.deepEqual(log.context('现在', base + RETENTION_MS + 10_000), { summaries: [], expiresAt: null });
  assert.deepEqual(log.batch(0, base + RETENTION_MS + 10_000), []);
});

test('quiet background sound and transient clicks do not start speech; a pause produces one WAV', () => {
  const utterances = [];
  const activity = new VoiceActivity(16_000, wav => utterances.push(wav));
  const quiet = new Float32Array(320);
  const background = Float32Array.from(quiet, (_, i) => Math.sin(i / 8) * .022);
  const speech = Float32Array.from(quiet, (_, i) => Math.sin(i / 8) * .075);
  const push = (block, repeats) => { for (let i = 0; i < repeats; i++) activity.push(block); };
  push(quiet, 30);
  push(speech, 1);
  push(quiet, 40);
  push(background, 65);
  push(quiet, 40);
  assert.equal(utterances.length, 0);
  push(speech, 24);
  push(background, 34);
  assert.equal(utterances.length, 0);
  push(quiet, 33);
  assert.equal(utterances.length, 0);
  push(quiet, 1);
  assert.equal(utterances.length, 1);
  push(quiet, 40);
  assert.equal(utterances.length, 1);
  const wav = Buffer.from(utterances[0]);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 16_000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
});

test('the provider separates screen batches, speech, and search requests', async () => {
  const requests = [];
  const client = new DeepSeek('local-test-key', async (url, options) => {
    const path = new URL(url).pathname;
    const payload = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
    requests.push({ path, options, payload });
    if (path === '/models') return Response.json({ data: [{ id: 'deepseek-flash' }] });
    if (path.endsWith('/asr')) return Response.json({ text: '查一下最新说明。' });
    if (path.endsWith('/tts')) return new Response(new Uint8Array([0, 0, 1, 1]));
    return Response.json({ choices: [{ message: { content: '这是测试回复。' } }] });
  });
  await client.test();
  assert.equal(await client.transcribe(Buffer.alloc(48)), '查一下最新说明。');
  assert.equal(await client.observe([{ at: 1000, buffer: Buffer.from([0xff, 0xd8]) }]), '这是测试回复。');
  assert.equal((await client.answer('屏幕里是什么？', [], { summaries: [{ at: 1000, text: '一个窗口' }] })).text, '这是测试回复。');
  assert.equal((await client.speak('这是测试回复。')).byteLength, 4);
  assert(requests.every(call => call.options.headers.Authorization === 'Bearer local-test-key'));
  assert.equal(requests[1].payload.get('file').type, 'audio/wav');
  assert.match(requests[2].payload.messages.at(-1).content.at(-1).image_url.url, /^data:image\/jpeg;base64,/);
  assert.equal(requests[2].payload.tools, undefined);
  assert.deepEqual(requests[3].payload.tools, [{ type: 'deepseek_web_search' }]);
  assert.deepEqual(requests[3].payload.messages.at(-1).content.map(item => item.type), ['text']);
  assert.equal(requests[4].payload.voice_id, 'stella');
  assert.equal(requests[4].payload.format, 'pcm');
});

test('the pet speaks one cleaned sentence at a time and links only web citations', () => {
  const annotations = ['https://example.com/a', 'https://example.com/a', 'file:///tmp/file', 'https://secret@host/']
    .map(url => ({ type: 'url_citation', url_citation: { url, title: '链接' } }));
  const answer = readReply({ content: '第一句。第二句见 [文档](https://example.com/a)。', annotations });
  assert.deepEqual(answer.sources, [{ url: 'https://example.com/a', title: '链接' }]);
  assert.deepEqual(speechLines(answer.text), ['第一句。', '第二句见 文档。']);
  const client = new DeepSeek('local-test-key', async () => new Response(null, { status: 401 }));
  return assert.rejects(client.test(), error => error instanceof DeepSeekError && error.status === 401);
});

test('spoken numbers and version strings survive Markdown list cleanup', () => {
  assert.deepEqual(speechLines('-5°C，注意保暖。'), ['-5°C，注意保暖。']);
  assert.deepEqual(speechLines('3.14 是圆周率的近似值。'), ['3.14 是圆周率的近似值。']);
  assert.deepEqual(speechLines('0.1.18 是当前版本。'), ['0.1.18 是当前版本。']);
  assert.deepEqual(speechLines('1. 先保存。\n- 再退出。'), ['先保存。', '再退出。']);
});

test('timeouts, rate limits and invalid synthesized audio have distinct status colors', async () => {
  const timedOut = new DeepSeek('local-test-key', async () => { throw new DOMException('Timeout', 'TimeoutError'); });
  await assert.rejects(timedOut.test(), error => {
    assert.deepEqual(userIssue(error), { level: 'red', message: 'DeepSeek 响应超时，稍后再试。' });
    return true;
  });

  const limited = new DeepSeek('local-test-key', async () => new Response(null, { status: 429 }));
  await assert.rejects(limited.test(), error => userIssue(error).level === 'yellow' && error.status === 429);

  const badAudio = new DeepSeek('local-test-key', async () => new Response(new Uint8Array([0])));
  await assert.rejects(badAudio.speak('测试'), error => {
    assert.deepEqual(userIssue(error), { level: 'green', message: 'DeepSeek 返回的语音无法播放。' });
    return true;
  });
});

test('the update check selects the Windows ZIP and prefers the Mac DMG', async () => {
  const root = 'https://github.com/MOr1s2/Lily/releases/download';
  const assets = ['win-x64.zip', 'mac-universal.zip', 'mac-universal.dmg'].map(target => {
    const name = `Lily-0.1.10-${target}`;
    return { name, state: 'uploaded', size: 15, browser_download_url: `${root}/v0.1.10/${name}` };
  });
  const published = (tag, files = assets) => async (url, options) => {
    assert.equal(options.credentials, 'omit');
    if (url === UPDATE_MANIFEST_URL) return new Response(null, { status: 404 });
    assert.equal(url, 'https://api.github.com/repos/MOr1s2/Lily/releases/latest');
    assert.equal(options.redirect, 'error');
    return Response.json({ tag_name: tag, assets: files });
  };
  const windows = await checkUpdate('0.1.2', published('v0.1.10'), 'win32', 'x64');
  assert.equal(windows.kind, 'newer');
  assert.equal(windows.asset.url, assets[0].browser_download_url);
  for (const arch of ['arm64', 'x64']) {
    const mac = await checkUpdate('0.1.2', published('v0.1.10'), 'darwin', arch);
    assert.equal(mac.asset.url, assets[2].browser_download_url);
  }
  const fallback = await checkUpdate('0.1.2', published('v0.1.10', assets.slice(0, 2)), 'darwin', 'arm64');
  assert.equal(fallback.asset.url, assets[1].browser_download_url);
  assert.deepEqual(await checkUpdate('0.1.2', published('v0.1.2')), { kind: 'current' });
  assert.deepEqual(await checkUpdate('0.1.2', published('v0.1.1')), { kind: 'current' });
  assert.deepEqual(await checkUpdate('0.1.2', published('v0.1.10'), 'win32', 'ia32'), { kind: 'unavailable', version: '0.1.10' });
  await assert.rejects(checkUpdate('0.1.2', async () => new Response(null, { status: 404 })), /无法获取/);
  await assert.rejects(checkUpdate('0.1.2', published('invalid')), /无法识别.*发布版本/);
});

test('the public release manifest can check for updates while the GitHub API is rate limited', async () => {
  const tag = 'v0.1.10';
  const root = `https://github.com/MOr1s2/Lily/releases/download/${tag}`;
  const digest = `sha256:${'a'.repeat(64)}`;
  const assets = ['win-x64.zip', 'mac-universal.zip', 'mac-universal.dmg'].map(target => ({
    name: `Lily-0.1.10-${target}`, size: 15, digest, browser_download_url: 'https://example.com/installer',
  }));
  const requests = [];
  const published = async (url, options) => {
    requests.push(url);
    if (url !== UPDATE_MANIFEST_URL) return new Response(null, { status: 429 });
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'follow');
    return Response.json({ tag_name: tag, assets });
  };
  assert.equal(UPDATE_MANIFEST_URL, 'https://github.com/MOr1s2/Lily/releases/latest/download/Lily-update.json');
  for (const [platform, arch, index] of [['win32', 'x64', 0], ['darwin', 'x64', 2], ['darwin', 'arm64', 2]]) {
    const { name, size } = assets[index];
    assert.deepEqual(await checkUpdate('0.1.7', published, platform, arch), {
      kind: 'newer', version: '0.1.10', asset: { name, url: `${root}/${name}`, size, digest },
    });
  }
  assert.deepEqual(await checkUpdate('0.1.10', published), { kind: 'current' });
  assert.deepEqual(requests, Array(4).fill(UPDATE_MANIFEST_URL));
});

test('invalid release manifests fall back to the official GitHub API', async () => {
  const name = 'Lily-0.1.10-win-x64.zip';
  const url = `https://github.com/MOr1s2/Lily/releases/download/v0.1.10/${name}`;
  const asset = { name, size: 15, state: 'uploaded', browser_download_url: url };
  const api = 'https://api.github.com/repos/MOr1s2/Lily/releases/latest';
  for (const digest of [undefined, 'invalid', [`sha256:${'a'.repeat(64)}`]]) {
    const requests = [];
    const fetcher = async address => {
      requests.push(address);
      return Response.json({ tag_name: 'v0.1.10', assets: [address === api ? asset : { ...asset, digest }] });
    };
    assert.deepEqual(await checkUpdate('0.1.7', fetcher, 'win32', 'x64'), {
      kind: 'newer', version: '0.1.10', asset: { name, url, size: 15, digest: undefined },
    });
    assert.deepEqual(requests, [UPDATE_MANIFEST_URL, api]);
  }
});

test('single-architecture macOS updates only select a compatible build', async () => {
  const asset = { name: 'Lily-0.1.18-mac-arm64.dmg', size: 42, digest: 'sha256:' + '1'.repeat(64) };
  const published = async url => Response.json({ tag_name: 'v0.1.18', assets: url === UPDATE_MANIFEST_URL ? [asset] : [] });
  const update = await checkUpdate('0.1.17', published, 'darwin', 'arm64');
  assert.equal(update.asset.name, asset.name);
  assert.deepEqual(await checkUpdate('0.1.17', published, 'darwin', 'x64'), { kind: 'unavailable', version: '0.1.18' });
});

test('a valid partial manifest can find the other platform in the release', async () => {
  const tag = 'v0.1.18';
  const assets = ['mac-universal.dmg', 'win-x64-setup.exe'].map(suffix => {
    const name = 'Lily-0.1.18-' + suffix;
    return { name, size: 42, digest: 'sha256:' + '1'.repeat(64), state: 'uploaded',
      browser_download_url: `https://github.com/MOr1s2/Lily/releases/download/${tag}/${name}` };
  });
  for (const [platform, arch, index] of [['win32', 'x64', 1], ['darwin', 'arm64', 0]]) {
    const requests = [];
    const fetcher = async url => {
      requests.push(url);
      return Response.json({ tag_name: tag, assets: url === UPDATE_MANIFEST_URL ? [assets[1 - index]] : assets });
    };
    const update = await checkUpdate('0.1.17', fetcher, platform, arch);
    assert.equal(update.asset.name, assets[index].name);
    assert.deepEqual(requests, [UPDATE_MANIFEST_URL, 'https://api.github.com/repos/MOr1s2/Lily/releases/latest']);
  }
});

test('the update check distinguishes network failures and GitHub limits', async () => {
  const fail = error => async () => { throw error; };
  for (const [fetcher, message] of [
    [fail(new DOMException('deadline', 'TimeoutError')), /连接 GitHub 超时/],
    [fail(new Error('net::ERR_CERT_AUTHORITY_INVALID')), /无法验证 GitHub 的 HTTPS 证书/],
    [fail(new Error('net::ERR_PROXY_CONNECTION_FAILED')), /无法通过当前代理/],
    [fail(new Error('net::ERR_NAME_NOT_RESOLVED')), /无法连接 GitHub/],
    [async () => new Response(null, { status: 403, headers: { 'X-RateLimit-Remaining': '0' } }), /限制了检查更新的频率/],
    [async () => new Response(null, { status: 429 }), /限制了检查更新的频率/],
    [async () => new Response(null, { status: 503 }), /HTTP 503/],
    [async () => new Response('<html>'), /发布信息无法读取/],
  ]) {
    await assert.rejects(checkUpdate('0.1.4', fetcher), { constructor: UpdateCheckError, message });
  }
});

test('the trusted-system retry stays on GitHub HTTPS and preserves hostname failures', async () => {
  const primary = new Response('test');
  const url = 'https://api.github.com/repos/MOr1s2/Lily/releases/latest';
  let proxyLookups = 0;
  const resolveProxy = async () => { proxyLookups++; return 'SOCKS 127.0.0.1:1080'; };
  assert.equal(await fetchGitHubUpdate(url, {}, async () => primary, resolveProxy), primary);
  for (const [address, message] of [
    [url, 'net::ERR_CERT_COMMON_NAME_INVALID'],
    [url, 'net::ERR_CERT_DATE_INVALID'],
    [url.replace('https:', 'http:'), 'net::ERR_CERT_AUTHORITY_INVALID'],
    ['https://example.com', 'net::ERR_CERT_AUTHORITY_INVALID'],
  ]) {
    const error = new Error(message);
    await assert.rejects(fetchGitHubUpdate(address, {}, async () => { throw error; }, resolveProxy), value => value === error);
  }
  assert.equal(proxyLookups, 0);
});

test('an update download verifies the file and preserves existing downloads and the DMG extension', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lily-update-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const payload = Buffer.from('test archive');
  const asset = {
    name: 'Lily-0.1.10-mac-universal.dmg', url: 'https://github.com/MOr1s2/Lily/releases/download/v0.1.10/Lily-0.1.10-mac-universal.dmg',
    size: payload.length, digest: `sha256:${createHash('sha256').update(payload).digest('hex')}`,
  };
  await writeFile(join(directory, asset.name), 'existing download');
  const progress = [];
  const filename = await downloadUpdate(asset, directory, async () => new Response(payload), undefined, value => progress.push(value));
  assert.equal(filename, 'Lily-0.1.10-mac-universal (1).dmg');
  assert.equal(await readFile(join(directory, asset.name), 'utf8'), 'existing download');
  assert.deepEqual(await readFile(join(directory, filename)), payload);
  assert.equal(progress.at(-1), 100);
  await assert.rejects(downloadUpdate(asset, directory, async () => new Response(Buffer.alloc(payload.length))), /校验失败/);
  assert.deepEqual((await readdir(directory)).sort(), [filename, asset.name].sort());
});

test('macOS installation requires a verified DMG and a regular application bundle', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lily-install-target-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bundle = join(directory, 'Lily.app');
  const executable = join(bundle, 'Contents', 'MacOS', 'Lily');
  await mkdir(join(bundle, 'Contents', 'MacOS'), { recursive: true });
  await writeFile(executable, 'test executable');
  const image = { name: 'Lily-1.0.0-mac-universal.dmg', digest: `sha256:${'a'.repeat(64)}` };
  assert.equal(await macUpdateTarget(executable, image), bundle);
  assert.equal(await macUpdateTarget(executable, { ...image, name: 'lily.zip' }), null);
  assert.equal(await macUpdateTarget(executable, { name: image.name }), null);
  assert.equal(await macUpdateTarget(process.execPath, image), null);
  if (process.platform !== 'win32') {
    const alias = join(directory, 'Alias.app');
    await symlink(bundle, alias, 'dir');
    assert.equal(await macUpdateTarget(join(alias, 'Contents', 'MacOS', 'Lily'), image), null);
  }
});

test('macOS bundle replacement restores the original when moving the verified update fails', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lily-install-replace-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const current = join(directory, 'Lily.app');
  const replacement = join(directory, 'Ready.app');
  const backup = join(directory, 'Previous.app');
  await mkdir(current);
  await writeFile(join(current, 'version'), 'old');
  assert.throws(() => replaceMacBundle(current, replacement, backup), { code: 'ENOENT' });
  assert.equal(await readFile(join(current, 'version'), 'utf8'), 'old');
  assert.deepEqual(await readdir(directory), ['Lily.app']);

  await mkdir(replacement);
  await writeFile(join(replacement, 'version'), 'new');
  replaceMacBundle(current, replacement, backup);
  assert.equal(await readFile(join(current, 'version'), 'utf8'), 'new');
  assert.equal(await readFile(join(backup, 'version'), 'utf8'), 'old');
});
