// Run with Electron. The fixture supplies both display IDs, every frame and all API responses.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, desktopCapturer, net, safeStorage, screen } from 'electron';

const profile = mkdtempSync(join(tmpdir(), 'lily-desktop-test-'));
app.commandLine.appendSwitch('user-data-dir', profile);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
writeFileSync(join(profile, 'deepseek.key'), 'fixture');
safeStorage.decryptStringAsync = async () => ({ result: 'fixture', shouldReEncrypt: false });

const analyses = [];
net.fetch = async (url, { signal }) => {
  if (new URL(url).pathname === '/models') return Response.json({ data: [{ id: 'deepseek-flash' }] });
  assert.equal(new URL(url).pathname, '/chat/completions');
  analyses.push(signal);
  return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
};

async function until(read, message) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw new Error(message);
}

async function verifyLayers() {
  const { renderWardrobe } = await import('./wardrobe.mjs');
  const { readWardrobe } = await import('../shared/wardrobe.mjs');
  const load = async path => {
    const image = new Image();
    image.src = new URL(path, location.href).href;
    await image.decode();
    return image;
  };
  const [portrait, mask, atlas] = await Promise.all([
    load('assets/outfits/night-patrol.png'), load('assets/hair-mask.png'), load('assets/wardrobe.png'),
  ]);
  const original = document.createElement('canvas');
  original.width = portrait.naturalWidth;
  original.height = portrait.naturalHeight;
  original.getContext('2d').drawImage(portrait, 0, 0);
  const samePixels = (canvas, rect) => {
    const before = original.getContext('2d').getImageData(...rect).data;
    const after = canvas.getContext('2d').getImageData(...rect).data;
    return before.every((value, i) => value === after[i]);
  };
  const cases = [
    [{ shoes: { kind: 'sneakers' } }, [0, 0, 312, 880], [105, 905, 102, 30]],
    [{ top: { kind: 'jacket' } }, [0, 530, 312, 414], [110, 216, 85, 86]],
    [{ bottom: { kind: 'pleated_skirt' } }, [95, 185, 110, 125], [90, 400, 130, 150]],
  ];
  return cases.map(([change, untouched, edited]) => {
    const result = renderWardrobe(portrait, mask, atlas, readWardrobe(change), 'night-patrol');
    return samePixels(result, untouched) && !samePixels(result, edited);
  });
}

async function exercise() {
  let display = 1;
  screen.getDisplayMatching = screen.getDisplayNearestPoint = () => ({ id: display });
  const sources = [1, 2].map(id => ({ display_id: String(id), id: 'screen:' + id + ':0' }));
  let pendingLookup = Promise.withResolvers();
  let lookups = 0;
  desktopCapturer.getSources = async () => {
    lookups++;
    if (pendingLookup) await pendingLookup.promise;
    return sources;
  };

  const pet = await until(async () => {
    const win = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/pet.html'));
    return win && await win.webContents.executeJavaScript('Boolean(document.querySelector("#avatar[data-ready]"))') && win;
  }, 'The pet renderer did not start');
  const run = code => pet.webContents.executeJavaScript(code);
  const state = () => run('window.lily.state()');
  const toggle = () => run('window.lily.toggleObservation()');
  const openSettings = () => run('window.lily.settings()');
  const settingsWindow = () => BrowserWindow.getAllWindows().find(win => win !== pet);
  await run(`navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
    window.fixtureFrame = async epoch => {
      const canvas = document.createElement('canvas');
      canvas.width = 1920; canvas.height = 1080;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'));
      await window.lily.pushFrame(epoch, await blob.arrayBuffer());
    }; true`);
  assert.deepEqual(await run('(' + verifyLayers.toString() + ')()'), [true, true, true]);

  const enabling = toggle();
  await until(() => lookups === 1, 'Display enumeration did not start');
  display = 2;
  pet.emit('move');
  pendingLookup.resolve();
  pendingLookup = null;
  await enabling;
  const active = await state();
  assert.equal(active.sourceId, 'screen:2:0');
  await run('window.fixtureFrame(' + active.watchEpoch + ')');
  await until(() => analyses.length === 1, 'An enabled observation did not reach the provider');
  await run('window.fixtureFrame(' + active.watchEpoch + ')');
  await openSettings();
  const paused = await state();
  assert.equal(paused.watchOn, false);
  assert.equal(paused.watchPaused, true);
  assert.equal(analyses[0].aborted, true);
  await run('window.fixtureFrame(' + active.watchEpoch + ')');
  await run('window.fixtureFrame(' + paused.watchEpoch + ')');
  await delay(5200);
  assert.equal(analyses.length, 1);
  settingsWindow().close();
  await until(async () => (await state()).sourceId === 'screen:2:0', 'Closing settings did not resume observation');
  assert.ok((await state()).watchEpoch > paused.watchEpoch);
  await delay(5200);
  assert.equal(analyses.length, 1);

  await openSettings();
  await toggle();
  assert.equal((await state()).watchPaused, false);
  settingsWindow().close();
  assert.equal((await state()).watchOn, false);
  pendingLookup = Promise.withResolvers();
  const lastLookup = lookups;
  const pending = toggle();
  await until(() => lookups > lastLookup, 'Another enumeration did not start');
  await openSettings();
  pendingLookup.resolve();
  pendingLookup = null;
  await pending;
  assert.equal((await state()).sourceId, null);
  await run('window.lily.hidePet()');
  app.emit('second-instance');
  assert.equal((await state()).watchOn, false);
  await toggle();
  assert.equal((await state()).watchOn, true);
}

await import('../src/main/index.mjs');
void app.whenReady().then(exercise).then(() => {
  console.log('Verified settings privacy, display selection, cancellation and partial outfit pixels.');
  app.exit(0);
}, error => {
  console.error(error);
  app.exit(1);
});
app.once('quit', () => {
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* Some platforms keep the profile open until exit. */ }
});
