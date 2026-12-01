import { app, BrowserWindow, Menu, Tray, desktopCapturer, ipcMain, nativeImage, net,
  powerMonitor, protocol, safeStorage, screen, session, shell, systemPreferences } from 'electron';
import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANALYSIS_INTERVAL_MS, CAPTURE_INTERVAL_MS, RETENTION_MS, SCREEN_HEIGHT, SCREEN_WIDTH } from '../shared/policy.mjs';
import { outfitSaveQuestion } from '../shared/wardrobe.mjs';
import { DEEPSEEK_SETTINGS, DeepSeek, DeepSeekError, safeLink, speechLines, userIssue } from './deepseek.mjs';
import { credentialFile, normalizeKey } from './credentials.mjs';
import { Observations } from './observations.mjs';
import { checkUpdate, downloadUpdate, LATEST_RELEASE_PAGE, UpdateCheckError } from './updates.mjs';
import { fetchGitHubUpdate } from './update-http.mjs';
import { installMacUpdate, macUpdateTarget } from './mac-update.mjs';
import { installWindowsUpdate, pruneWindowsVersions, windowsUpdateTarget } from './windows-update.mjs';
import { watchWindowsFullscreen } from './windows-fullscreen.mjs';
import { Appearance, AppearanceError, editOutfit } from './appearance.mjs';
import { editHyOutfit, outfitBackdrop } from './tokenhub.mjs';
import { readLocalState, writeLocalState } from './local-state.mjs';
import { Proactive } from './proactive.mjs';
import { knownHairColor, voiceCommand } from './voice-command.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, '..');
const origin = 'lily://app';
const petPage = `${origin}/renderer/pet.html`;
const settingsPage = `${origin}/renderer/settings.html`;
const credentialName = 'deepseek.key';
const imageServices = {
  tokenhub: {
    file: 'tokenhub.key',
    keyName: 'TokenHub',
    keyPage: 'https://cloud.tencent.com/document/product/1823/130090',
    edit: editHyOutfit,
  },
  openai: {
    file: 'image.key',
    keyName: 'OpenAI 图像编辑',
    keyPage: 'https://platform.openai.com/api-keys',
    edit: editOutfit,
  },
};
const localOutfitProvider = 'deepseek';
const validImageProvider = provider => provider === localOutfitProvider ||
  (typeof provider === 'string' && Object.hasOwn(imageServices, provider));
const imageVaults = new Map();
const imageKeys = new Map();
const unreadableImageKeys = new Set();
const observations = new Observations();
const proactive = new Proactive();
const analyses = new Set();
const observationUpdates = new EventEmitter();
const missingKey = { level: 'red', message: '请先在设置中保存 DeepSeek API Key。' };
const microphonePermission = { level: 'yellow', message: '请在系统设置中允许 Lily 访问麦克风。' };
const screenPermission = { level: 'yellow', message: '请在系统设置中允许 Lily 录制屏幕，再开启观察。' };
const state = {
  version: app.getVersion(), configured: false, hidden: false, micOn: false, micEpoch: 0, watchOn: false, watchEpoch: 0,
  sourceId: null, phase: 'idle', text: '', sources: [], issues: { key: missingKey },
  proactive: true, imageProvider: localOutfitProvider, imageConfigured: { tokenhub: false, openai: false },
  appearance: null, outfitPreview: null,
};
let pet, settings, tray, vault, client, apiKey, connectionCheck, turn, captureDisplay;
let appearance, background;
let appearanceRevision = 0;
let imageKeyChange = false;
let preferencesFile;
let localPreferences = {};
let preferencesWrite = Promise.resolve();
let proactiveEpoch = 0;
let voiceUntil = 0;
let lastVoiceAt = 0;
let fullscreen = false;
let openingMic = false;
let openingObservation = false;
let credentialChange = false;
let updateAsset, updateDownload;
let checkingUpdate = false;
let installingUpdate = false;
let quitAfterInstall = false;
let replyId = 0;
let watchTimer, windowTimer, pruneTimer, moveTimer, stopFullscreen;
let panelSignature, ignored, drag;
let regions = [];
let history = [];
let lastFrameSent = 0;
let lastObservationResult = 0;

protocol.registerSchemesAsPrivileged([{ scheme: 'lily', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
} }]);
app.setName('Lily');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.lily.desktop');
  if (!app.commandLine.hasSwitch('user-data-dir')) {
    // Chromium's Windows encryption key is stored in the existing profile.
    const previousProfile = join(app.getPath('appData'), '栗栗');
    if (existsSync(join(previousProfile, credentialName)) && !existsSync(join(app.getPath('userData'), credentialName))) {
      app.setPath('userData', previousProfile);
      app.setPath('sessionData', previousProfile);
    }
  }
}

function publish() {
  for (const win of [pet, settings]) {
    if (win && !win.isDestroyed()) win.webContents.send('lily:state-change', { ...state });
  }
  const signature = `${state.hidden}/${state.micOn}/${state.watchOn}/${state.proactive}`;
  if (tray && signature !== panelSignature) {
    panelSignature = signature;
    const actions = state.hidden ? [{ label: '显示 Lily', click: restorePet }] : [
      { label: state.micOn ? '关闭麦克风' : '开启麦克风', click: () => void toggleMic() },
      { label: state.watchOn ? '关闭屏幕观察' : '开启屏幕观察', click: () => void toggleObservation() },
      { label: '主动开口', type: 'checkbox', checked: state.proactive, click: item => setProactive(item.checked) },
      { label: '设置', click: showSettings },
      { label: '隐藏 Lily', click: hidePet },
    ];
    tray.setContextMenu(Menu.buildFromTemplate([
      ...actions,
      { type: 'separator' },
      { label: '退出 Lily', click: () => app.quit() },
    ]));
  }
}

function setProactive(enabled) {
  if (state.proactive === enabled) return;
  state.proactive = enabled;
  resetProactive();
  publish();
  void savePreferences({ proactive: enabled }).then(
    () => { if (setIssue('preferences', null)) publish(); },
    () => {
      if (setIssue('preferences', { level: 'yellow', message: '暂时无法保存主动开口设置。' })) publish();
    },
  );
}

function savePreferences(changes) {
  const save = preferencesWrite.then(async () => {
    const next = { ...localPreferences, ...changes };
    await writeLocalState(preferencesFile, next);
    localPreferences = next;
  });
  preferencesWrite = save.catch(() => {});
  return save;
}

function setIssue(area, issue) {
  const previous = state.issues[area];
  if (previous?.level === issue?.level && previous?.message === issue?.message) return false;
  if (issue) state.issues[area] = issue;
  else delete state.issues[area];
  return true;
}

function updateConnectionIssue(issue) {
  connectionCheck?.abort();
  connectionCheck = null;
  return setIssue('connection', issue);
}

async function checkConnection() {
  if (!client) return;
  const request = new AbortController();
  connectionCheck = request;
  let issue = null;
  try {
    await client.test(request.signal);
  } catch (error) {
    issue = userIssue(error);
  }
  if (connectionCheck !== request) return;
  connectionCheck = null;
  if (setIssue('connection', issue)) publish();
}

function refreshPermissions() {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return;
  const update = (type, issue) => {
    const access = systemPreferences.getMediaAccessStatus(type);
    const ungranted = ['not-determined', 'denied', 'restricted'].includes(access);
    const changed = setIssue(`${type}Permission`, ungranted ? issue : null);
    if (changed && access === 'granted' && state.issues[type] === issue) setIssue(type, null);
    return changed;
  };
  const micChanged = update('microphone', microphonePermission);
  const screenChanged = process.platform === 'darwin' && update('screen', screenPermission);
  if (micChanged || screenChanged) publish();
}

function requireKey() {
  if (client) return true;
  showSettings();
  return false;
}

function stopMic() {
  openingMic = false;
  state.micEpoch++;
  state.micOn = false;
  voiceUntil = 0;
  publish();
}

async function toggleMic() {
  if (state.hidden) return;
  if (state.micOn || openingMic) return stopMic();
  if (!requireKey()) return;
  openingMic = true;
  const epoch = ++state.micEpoch;
  try {
    const permitted = process.platform !== 'darwin' || await systemPreferences.askForMediaAccess('microphone');
    if (epoch !== state.micEpoch) return;
    state.micOn = permitted;
    setIssue('microphone', permitted ? null : microphonePermission);
    if (permitted && process.platform === 'darwin') setIssue('microphonePermission', null);
    publish();
  } catch {
    if (epoch === state.micEpoch && setIssue('microphone', { level: 'yellow', message: '麦克风权限无法打开，请检查系统设置。' })) publish();
  } finally {
    if (epoch === state.micEpoch) openingMic = false;
  }
}

function petDisplay() {
  const bounds = pet.getBounds();
  const [character] = regions;
  if (!character) return screen.getDisplayMatching(bounds);
  return screen.getDisplayNearestPoint({
    x: Math.round(bounds.x + character.x + character.width / 2),
    y: Math.round(bounds.y + character.y + character.height / 2),
  });
}

function stopObservation(issue = null) {
  openingObservation = false;
  state.watchEpoch++;
  state.watchOn = false;
  state.sourceId = null;
  setIssue('observation', issue);
  captureDisplay = undefined;
  clearInterval(watchTimer);
  for (const request of analyses) request.abort();
  analyses.clear();
  lastFrameSent = 0;
  lastObservationResult = 0;
  observations.clear();
  resetProactive();
  history = history.filter(exchange => exchange.screenUntil === null);
  observationUpdates.emit('updated');
  publish();
}

async function startObservation() {
  openingObservation = true;
  const epoch = ++state.watchEpoch;
  try {
    const display = petDisplay();
    const screens = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    if (epoch !== state.watchEpoch) return;
    const selected = screens.find(item => item.display_id === String(display.id))
      ?? (screens.length === 1 && screen.getAllDisplays().length === 1 ? screens[0] : null);
    if (!selected) {
      if (setIssue('screen', { level: 'yellow', message: '无法获取当前显示器，请检查屏幕录制权限。' })) publish();
      return;
    }
    captureDisplay = display.id;
    state.sourceId = selected.id;
    state.watchOn = true;
    watchTimer = setInterval(analyzeScreen, ANALYSIS_INTERVAL_MS);
    setIssue('screen', null);
    publish();
  } catch {
    if (epoch === state.watchEpoch && setIssue('screen', { level: 'yellow', message: '无法开始屏幕观察，请检查系统录屏权限。' })) publish();
  } finally {
    if (epoch === state.watchEpoch) openingObservation = false;
  }
}

async function toggleObservation() {
  if (state.hidden) return;
  if (state.watchOn || openingObservation) return stopObservation();
  if (requireKey()) await startObservation();
}

async function analyzeScreen() {
  if (!state.watchOn || !client) return;
  const batch = observations.batch(lastFrameSent);
  if (batch.length === 0) return;
  const at = batch.at(-1).at;
  lastFrameSent = at;
  const request = new AbortController();
  const tracking = state.proactive && !fullscreen;
  const epoch = proactiveEpoch;
  analyses.add(request);
  try {
    const result = await client.observe(batch, request.signal, tracking ? { task: proactive.task } : undefined);
    if (!analyses.has(request)) return;
    const summary = typeof result === 'string' ? result : result.summary;
    observations.addSummary(summary, batch);
    if (summary) observationUpdates.emit('updated');
    if (at >= lastObservationResult) {
      lastObservationResult = at;
      if (tracking && epoch === proactiveEpoch) proactive.observe(result.task ?? null, at);
      const observationCleared = setIssue('observation', null);
      if (updateConnectionIssue(null) || observationCleared) publish();
    }
  } catch (error) {
    if (!analyses.has(request) || at < lastObservationResult) return;
    lastObservationResult = at;
    if (tracking && epoch === proactiveEpoch) proactive.observe(null, at);
    const issue = userIssue(error);
    if ([401, 402, 403].includes(error?.status)) {
      stopObservation(issue);
    } else if (setIssue('observation', issue)) publish();
  } finally {
    analyses.delete(request);
  }
}

function asBuffer(value) {
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

function receiveFrame(epoch, value) {
  if (state.hidden || !state.watchOn || epoch !== state.watchEpoch) return;
  const buffer = asBuffer(value);
  if (!buffer || buffer.length > 2 * 1024 * 1024 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return;
  const size = nativeImage.createFromBuffer(buffer).getSize();
  if (size.width !== SCREEN_WIDTH || size.height !== SCREEN_HEIGHT) return;
  observations.addFrame(buffer);
}

function prune() {
  const now = Date.now();
  observations.prune(now);
  history = history.filter(exchange => exchange.until > now && (exchange.screenUntil === null || exchange.screenUntil > now));
}

function finishReply(job, issue = null) {
  if (!job || turn !== job) return;
  job.abort.abort();
  turn = null;
  lastVoiceAt = Date.now();
  state.phase = 'idle';
  state.text = '';
  state.sources = [];
  setIssue('voice', issue);
  publish();
}

function makeReply(api) {
  return { id: ++replyId, abort: new AbortController(), api, audio: new Map(), last: -1, sources: [] };
}

function cancelBackground() {
  if (!background) return;
  background.abort.abort();
  background = null;
}

function resetProactive() {
  proactiveEpoch++;
  proactive.reset();
  cancelBackground();
  if (turn?.kind === 'proactive') finishReply(turn);
}

function refreshAppearance() {
  const png = Boolean(appearance.png);
  const wardrobe = appearance.wardrobe;
  state.appearance = png || wardrobe ? { revision: ++appearanceRevision, png, wardrobe } : null;
  state.outfitPreview = appearance.previewId;
}

async function editAppearance(command, job) {
  const { api, abort: { signal } } = job;
  const provider = state.imageProvider;
  const service = imageServices[provider];
  const imageKey = imageKeys.get(provider);
  if (command.outfit && service && !imageKey) throw new AppearanceError(`换装需要在设置中保存 ${service.keyName} API Key。`);
  const hair = command.hair ? knownHairColor(command.hair) ?? await api.hairColor(command.hair, signal) : null;
  if (command.hair && !hair) throw new AppearanceError('没有识别出要更换的发色，请说出颜色名。');
  signal.throwIfAborted();
  if (command.outfit) {
    const backdrop = provider === 'tokenhub' ? outfitBackdrop(command.outfit) : null;
    const change = service
      ? { hair, backdrop, result: await service.edit(imageKey, appearance.editInput(backdrop), command.outfit, net.fetch, signal) }
      : { hair, wardrobe: await api.designOutfit(command.outfit, appearance.wardrobe, signal) };
    if (!await appearance.tryOn(job.id, change, signal)) {
      if (service) throw new AppearanceError('这次生成的穿搭和当前相同，请再换一次。');
      change.wardrobe = await api.designOutfit(`${command.outfit}。请生成一套和当前搭配不同的服装。`, appearance.wardrobe, signal);
      if (!await appearance.tryOn(job.id, change, signal)) {
        throw new AppearanceError('这次生成的穿搭和当前相同，请再换一次。');
      }
    }
    return outfitSaveQuestion;
  }
  const changed = await appearance.apply({ kind: command.kind, hair }, signal);
  if (command.kind === 'reset') return '已经恢复默认形象。';
  if (command.kind === 'undo') return changed ? '已经换回上一版。' : '还没有上一版形象。';
  return '换好了。';
}

async function resolveOutfit(id, keep) {
  if (state.hidden || !Number.isSafeInteger(id) || typeof keep !== 'boolean') return;
  try {
    if (!await appearance.resolvePreview(id, keep)) return;
    refreshAppearance();
    setIssue('appearance', null);
  } catch {
    setIssue('appearance', { level: 'yellow', message: '暂时无法保存穿搭，请再试一次。' });
  }
  publish();
}

async function randomOutfit() {
  if (state.hidden) return;
  if (turn?.kind === 'appearance') finishReply(turn);
  try {
    await appearance.randomOutfit();
    refreshAppearance();
    setIssue('appearance', null);
  } catch {
    setIssue('appearance', { level: 'yellow', message: '暂时无法切换穿搭，请再试一次。' });
  }
  publish();
}

async function appearanceReply(command, job, preview) {
  if (command.kind === 'save-outfit' || command.kind === 'discard-outfit') {
    await resolveOutfit(preview, command.kind === 'save-outfit');
    finishReply(job);
    return null;
  }
  job.kind = 'appearance';
  state.phase = 'thinking';
  publish();
  try {
    const text = await editAppearance(command, job);
    if (turn !== job) return null;
    refreshAppearance();
    setIssue('appearance', null);
    job.sentences = [text];
    publish();
    return { id: job.id, count: 1 };
  } catch (error) {
    if (turn === job) {
      const issue = error instanceof DeepSeekError ? userIssue(error) : {
        level: 'red', message: error instanceof AppearanceError ? error.message
          : error?.name === 'TimeoutError' ? '换装请求超时，请稍后再试。' : '暂时无法修改形象，请再试一次。',
      };
      setIssue('appearance', issue);
      finishReply(job);
    }
    return null;
  }
}

function refreshImageKeyIssue() {
  setIssue('imageKey', unreadableImageKeys.has(state.imageProvider) ? {
    level: 'red', message: '无法读取图像编辑密钥，请在设置中重新保存。',
  } : null);
}

async function updateImageSettings(provider, value) {
  if (!validImageProvider(provider) || (provider === localOutfitProvider && value !== undefined)) {
    throw new Error('请选择可用的换装服务。');
  }
  if (imageKeyChange) throw new Error('正在保存换装设置，请稍后再试。');
  imageKeyChange = true;
  try {
    if (value !== undefined) {
      const key = value === null ? null : normalizeKey(value, imageServices[provider].keyName);
      const store = imageVaults.get(provider);
      if (key) await store.save(key);
      else await store.remove();
      imageKeys.set(provider, key);
      state.imageConfigured[provider] = Boolean(key);
      unreadableImageKeys.delete(provider);
    }
    if (value !== null && provider !== state.imageProvider) {
      try {
        await savePreferences({ imageProvider: provider });
      } catch {
        throw new Error(value === undefined ? '暂时无法保存换装服务。' : '密钥已保存，暂时无法切换换装服务。');
      }
      state.imageProvider = provider;
    }
    if (provider === state.imageProvider) {
      if (turn?.kind === 'appearance') finishReply(turn);
      setIssue('appearance', null);
    }
  } finally {
    imageKeyChange = false;
    refreshImageKeyIssue();
    publish();
  }
}

function canSpeak(job, now) {
  if (!client || turn || state.outfitPreview !== null || state.hidden || fullscreen || !pet?.isVisible() || now < voiceUntil) return false;
  const idleState = powerMonitor.getSystemIdleState(60);
  if (idleState === 'locked') return false;
  if (!state.proactive || !state.watchOn || settings?.isVisible() || now - lastVoiceAt < 5000 || proactive.pending(now) !== job.notice) return false;
  const idle = powerMonitor.getSystemIdleTime();
  return idle >= 5 && idle < 60 && idleState !== 'idle';
}

function clearNotice(job) {
  if (proactive.pending() === job.notice) proactive.discard();
}

async function pollBackground() {
  const now = Date.now();
  if (background) {
    if (!canSpeak(background, now)) cancelBackground();
    else if (background.readyBy && background.readyBy <= now) {
      clearNotice(background);
      cancelBackground();
    }
    return;
  }
  const notice = proactive.pending(now);
  if (!notice || !canSpeak({ notice }, now)) return;
  const job = { ...makeReply(client), kind: 'proactive', notice, sentences: [notice.text] };
  background = job;
  try {
    const audio = await job.api.speak(notice.text, job.abort.signal);
    if (background !== job) return;
    if (!canSpeak(job, Date.now())) return cancelBackground();
    job.audio.set(0, audio);
    job.readyBy = Date.now() + 3000;
    pet.webContents.send('lily:background-reply', { id: job.id, count: 1 });
  } catch (error) {
    if (background === job) {
      clearNotice(job);
      cancelBackground();
      if (setIssue('voice', userIssue(error))) publish();
    }
  }
}

function voiceStarted(epoch) {
  if (!state.micOn || state.micEpoch !== epoch || state.hidden || turn) return;
  voiceUntil = Date.now() + 30_000;
  lastVoiceAt = Date.now();
  cancelBackground();
}

async function screenContext(question, epoch, signal) {
  const context = () => state.watchOn && state.watchEpoch === epoch
    ? observations.context(question)
    : { summaries: [], expiresAt: null };
  const recent = context();
  if (!state.watchOn || recent.summaries.length || !/屏幕|画面|桌面|窗口|你看(到|见)/.test(question)) return recent;
  // A screen question asked as capture starts can use the first scheduled batch.
  const wait = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  await once(observationUpdates, 'updated', { signal: wait }).catch(() => {});
  return context();
}

async function submitVoice(epoch, value) {
  if (state.hidden || !state.micOn || state.micEpoch !== epoch || !client || turn) return null;
  const wav = asBuffer(value);
  if (!wav || wav.length < 44 || wav.length > 8 * 1024 * 1024 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return null;
  voiceUntil = 0;
  lastVoiceAt = Date.now();
  cancelBackground();
  const job = makeReply(client);
  const preview = appearance.previewId;
  turn = job;
  state.phase = 'waiting';
  publish();
  try {
    const question = await job.api.transcribe(wav, job.abort.signal);
    if (turn !== job) return null;
    if (updateConnectionIssue(null)) publish();
    if (!question) {
      finishReply(job, { level: 'green', message: '没有听清，请再说一次。' });
      return null;
    }
    const command = voiceCommand(question, { pendingOutfit: preview !== null });
    if (command?.kind === 'watch') {
      let acknowledgement = '打开屏幕观察后，我就能帮你留意。';
      if (state.watchOn && !state.proactive) acknowledgement = '请先在 Lily 的托盘菜单里打开主动开口。';
      else if (state.watchOn) {
        proactive.discard();
        const title = proactive.watch(command.target);
        acknowledgement = title ? `好，我会留意${title}。` : '好，我会留意这个任务的进度。';
      }
      job.sentences = [acknowledgement];
      state.phase = 'thinking';
      publish();
      return { id: job.id, count: job.sentences.length };
    }
    if (command) return await appearanceReply(command, job, preview);
    const usedScreen = state.watchEpoch;
    const context = await screenContext(question, usedScreen, job.abort.signal);
    if (turn !== job) return null;
    prune();
    const messages = history.flatMap(item => item.messages);
    const expiry = [context.expiresAt, ...history.map(item => item.screenUntil)].filter(value => value !== null);
    const screenUntil = expiry.length ? Math.min(...expiry) : null;
    state.phase = 'thinking';
    publish();
    const response = await job.api.answer(question, messages, context, job.abort.signal);
    if (turn !== job) return null;
    const sentences = speechLines(response.text);
    if (!sentences.length) throw new DeepSeekError('DeepSeek 没有返回可播报的回复。', { level: 'green' });
    job.sentences = sentences;
    job.sources = response.sources;
    const now = Date.now();
    if (screenUntil === null || (screenUntil > now && usedScreen === state.watchEpoch && state.watchOn)) {
      history.push({ until: now + RETENTION_MS, screenUntil, messages: [
        { role: 'user', content: question }, { role: 'assistant', content: response.text },
      ] });
      history = history.slice(-6);
    }
    return { id: job.id, count: sentences.length };
  } catch (error) {
    if (turn === job) finishReply(job, userIssue(error));
    return null;
  }
}

async function replyAudio(id, index) {
  const job = turn?.id === id ? turn : background;
  if (!job || job.id !== id || !Number.isInteger(index) || index < 0 || index > job.last + 2 || !job.sentences?.[index]) return null;
  if (!job.audio.has(index)) job.audio.set(index, job.api.speak(job.sentences[index], job.abort.signal));
  try {
    return await job.audio.get(index);
  } catch (error) {
    if (turn === job) {
      job.audioError = userIssue(error);
      if (setIssue('voice', job.audioError)) publish();
    }
    return null;
  }
}

function replyPlaying(id, index) {
  if (background?.id === id && index === 0) {
    const job = background;
    const now = Date.now();
    if (!job.audio.has(0) || !canSpeak(job, now)) return false;
    background = null;
    turn = job;
    proactive.spoken(now);
  }
  if (turn?.id !== id || index !== turn.last + 1 || !turn.sentences?.[index]) return false;
  // Restoring visibility alone must not unmute a cancelled reply.
  if (pet.webContents.isAudioMuted()) pet.webContents.setAudioMuted(false);
  turn.last = index;
  turn.audio.delete(index - 1);
  if (!turn.audioError) setIssue('voice', null);
  state.phase = 'speaking';
  state.text = turn.sentences[index];
  state.sources = turn.sources;
  publish();
  return true;
}

function replyWaiting(id, index) {
  if (turn?.id !== id || turn.last !== index || state.phase !== 'speaking') return;
  state.phase = 'waiting';
  state.text = '';
  state.sources = [];
  publish();
}

function mediaError(type, epoch, reason) {
  if (type === 'mic' && state.micOn && epoch === state.micEpoch) {
    setIssue('microphone', reason === 'NotAllowedError' ? microphonePermission : { level: 'yellow', message: '麦克风已断开或不可用。' });
    stopMic();
  }
  if (type === 'display' && state.watchOn && epoch === state.watchEpoch) {
    const needsPermission = reason === 'NotAllowedError' ||
      (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted');
    setIssue('screen', needsPermission ? screenPermission : { level: 'yellow', message: '屏幕采集已停止，请重新开启观察。' });
    stopObservation();
  }
}

const contentTypes = { '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png' };

function configureProtocol() {
  protocol.handle('lily', async request => {
    const url = new URL(request.url);
    if (url.host === 'app' && request.method === 'GET' && url.pathname === '/appearance.png' &&
        appearance?.png && url.searchParams.get('revision') === String(state.appearance?.revision)) {
      return new Response(appearance.png, { headers: {
        'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      } });
    }
    const path = resolve(source, `.${url.pathname}`);
    const type = contentTypes[extname(path)];
    if (url.host !== 'app' || request.method !== 'GET' || !type ||
      !['renderer', 'shared'].some(dir => path.startsWith(join(source, dir) + sep))) return new Response('Not found', { status: 404 });
    try {
      const body = await readFile(path);
      return new Response(body, { headers: {
        'Content-Type': type,
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'Permissions-Policy': 'microphone=(self), camera=(), display-capture=(self)',
        'X-Content-Type-Options': 'nosniff',
      } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

const preferences = { preload: join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
  backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' };
const iconPath = join(source, 'renderer', 'assets', 'lily.png');

function prohibitNavigation(win, externalPage) {
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (externalPage && url === externalPage) void shell.openExternal(externalPage).catch(() => {});
    return { action: 'deny' };
  });
}

function revealPet() {
  if (pet && !pet.isDestroyed() && !fullscreen && !state.hidden) pet.showInactive();
}

function hidePet() {
  if (state.hidden || !pet || pet.isDestroyed()) return;
  if (installingUpdate) updateDownload?.abort();
  state.hidden = true;
  drag = null;
  pet.webContents.setAudioMuted(true);
  pet.hide();
  settings?.hide();
  finishReply(turn);
  stopMic();
  stopObservation();
}

function restorePet() {
  if (!state.hidden || !pet || pet.isDestroyed()) return;
  state.hidden = false;
  revealPet();
  publish();
}

function showSettings() {
  if (state.hidden) return;
  if (!settings || settings.isDestroyed()) {
    settings = new BrowserWindow({ width: 510, height: 560, minWidth: 340, minHeight: 490,
      title: 'Lily · 设置', icon: iconPath, show: false, webPreferences: preferences,
    });
    settings.setContentProtection(true);
    prohibitNavigation(settings, LATEST_RELEASE_PAGE);
    settings.once('ready-to-show', () => { if (!state.hidden) settings?.show(); });
    settings.on('closed', () => { settings = null; });
    void settings.loadURL(settingsPage);
  } else {
    settings.show();
    settings.focus();
  }
}

function createPet() {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(505, area.width);
  const height = Math.min(449, area.height);
  pet = new BrowserWindow({ x: area.x + area.width - width - 8, y: area.y + area.height - height - 7,
    width, height, show: false, frame: false, transparent: true, resizable: false, focusable: false,
    skipTaskbar: true, alwaysOnTop: true, fullscreenable: false, hasShadow: false, icon: iconPath,
    webPreferences: preferences,
  });
  pet.setAlwaysOnTop(true, 'floating');
  pet.setContentProtection(true);
  if (process.platform === 'darwin') pet.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  prohibitNavigation(pet);
  pet.once('ready-to-show', () => {
    revealPet();
    if (process.platform === 'win32' && app.isPackaged) {
      void pruneWindowsVersions({
        executable: process.execPath, version: state.version, localAppData: process.env.LOCALAPPDATA, profile: app.getPath('userData'),
      }).catch(() => {});
    }
  });
  pet.on('move', () => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      if (state.watchOn && petDisplay().id !== captureDisplay) {
        stopObservation();
        void startObservation();
      }
    }, 250);
  });
  pet.webContents.on('render-process-gone', () => {
    stopMic();
    stopObservation();
    finishReply(turn);
    if (pet && !pet.isDestroyed()) void pet.loadURL(petPage);
  });
  void pet.loadURL(petPage);
  windowTimer = setInterval(updateHitTest, 44);
  stopFullscreen = watchWindowsFullscreen(next => {
    if (fullscreen === next || !pet || pet.isDestroyed()) return;
    fullscreen = next;
    if (fullscreen) {
      drag = null;
      pet.hide();
      resetProactive();
      cancelBackground();
    } else revealPet();
  });
}

function updateHitTest() {
  if (!pet || pet.isDestroyed() || !pet.isVisible()) return;
  const cursor = screen.getCursorScreenPoint();
  const bounds = pet.getBounds();
  if (drag) {
    const x = cursor.x - drag.x;
    const y = cursor.y - drag.y;
    if (bounds.x !== x || bounds.y !== y) pet.setPosition(x, y, false);
  }
  const x = cursor.x - bounds.x;
  const y = cursor.y - bounds.y;
  const outside = !drag && !regions.some(rect => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height);
  if (ignored !== outside) {
    ignored = outside;
    if (process.platform === 'linux') pet.setIgnoreMouseEvents(outside);
    else pet.setIgnoreMouseEvents(outside, { forward: true });
  }
}

function isSender(event, win) {
  return win && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame && event.senderFrame.url.startsWith(`${origin}/`);
}

function updateFetch(url, options) {
  return fetchGitHubUpdate(url, options, net.fetch, address => session.defaultSession.resolveProxy(address));
}

function updateTarget(asset) {
  if (!app.isPackaged) return null;
  if (process.platform === 'win32') return windowsUpdateTarget(process.env.LOCALAPPDATA, asset);
  return process.platform === 'darwin' ? macUpdateTarget(process.execPath, asset) : null;
}

function wireIPC() {
  const handle = (channel, handler, role = 'pet') => ipcMain.handle(`lily:${channel}`, (event, ...args) => {
    if ((role !== 'settings' && isSender(event, pet)) || (role !== 'pet' && isSender(event, settings))) {
      return handler(...args);
    }
    throw new Error('此操作仅在 Lily 窗口中可用。');
  });
  handle('state', () => ({ ...state }), 'either');
  handle('mic', toggleMic);
  handle('observe', toggleObservation);
  handle('hide-pet', hidePet);
  handle('random-outfit', randomOutfit);
  handle('resolve-outfit', resolveOutfit);
  handle('media-error', mediaError);
  handle('frame', receiveFrame);
  handle('speech-start', voiceStarted);
  handle('voice', submitVoice);
  handle('reply-audio', replyAudio);
  handle('reply-playing', replyPlaying);
  handle('reply-waiting', replyWaiting);
  handle('reply-done', (id, failed) => {
    if (turn?.id === id) {
      const problem = failed ? { level: 'green', message: '语音设备无法播放，请检查输出设备。' } : turn.audioError;
      finishReply(turn, problem);
    } else if (background?.id === id) {
      if (failed) {
        clearNotice(background);
        setIssue('voice', { level: 'green', message: '语音设备无法播放，请检查输出设备。' });
        publish();
      }
      cancelBackground();
    }
  });
  handle('open-settings', showSettings);
  handle('test-key', async candidate => {
    let testedClient;
    try {
      const key = candidate ? normalizeKey(candidate) : apiKey;
      if (!key) throw new DeepSeekError('请先输入 DeepSeek API Key。');
      testedClient = key === apiKey ? client : null;
      await (testedClient ?? new DeepSeek(key, net.fetch)).test();
      if (testedClient && testedClient === client && updateConnectionIssue(null)) publish();
    } catch (error) {
      const issue = userIssue(error);
      if (testedClient && testedClient === client && updateConnectionIssue(issue)) publish();
      throw new Error(issue.message);
    }
  }, 'settings');
  const updateKey = async value => {
    if (credentialChange) throw new Error('正在更新密钥，请稍后再试。');
    credentialChange = true;
    try {
      const key = value === null ? null : normalizeKey(value);
      if (key) await vault.save(key);
      else await vault.remove();
      updateConnectionIssue(null);
      stopMic();
      stopObservation();
      finishReply(turn);
      history = [];
      apiKey = key;
      client = key ? new DeepSeek(key, net.fetch) : null;
      state.configured = Boolean(client);
      setIssue('key', client ? null : missingKey);
      setIssue('voice', null);
      publish();
      void checkConnection();
    } finally {
      credentialChange = false;
    }
  };
  handle('save-key', updateKey, 'settings');
  handle('forget-key', () => updateKey(null), 'settings');
  handle('image-key', updateImageSettings, 'settings');
  handle('image-key-page', provider => {
    if (typeof provider === 'string' && Object.hasOwn(imageServices, provider)) return shell.openExternal(imageServices[provider].keyPage);
  }, 'settings');
  handle('key-page', () => shell.openExternal(DEEPSEEK_SETTINGS), 'settings');
  handle('check-update', async () => {
    if (checkingUpdate || updateDownload) return { kind: 'error' };
    checkingUpdate = true;
    updateAsset = null;
    try {
      const { asset, ...result } = await checkUpdate(state.version, updateFetch);
      if (asset) {
        const installable = Boolean(await updateTarget(asset));
        updateAsset = { ...asset, version: result.version };
        return { ...result, installable };
      }
      return result;
    } catch (error) {
      if (error instanceof UpdateCheckError) return { kind: 'error' };
      throw error;
    } finally {
      checkingUpdate = false;
    }
  }, 'settings');
  const performUpdate = async install => {
    if (!updateAsset || updateDownload || checkingUpdate) throw new Error('更新正在下载或暂不可用。');
    const asset = updateAsset;
    const controller = new AbortController();
    const window = settings;
    let restart;
    updateDownload = controller;
    installingUpdate = install;
    const onProgress = progress => {
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send('lily:update-progress', progress);
      }
    };
    try {
      if (!install) return await downloadUpdate(asset, app.getPath('downloads'), updateFetch, controller.signal, onProgress);
      const target = await updateTarget(asset);
      if (!target) throw new Error('当前位置暂不支持直接安装。');
      const options = { asset, fetcher: updateFetch, signal: controller.signal, onProgress };
      if (process.platform === 'win32') {
        const execPath = await installWindowsUpdate({ localAppData: process.env.LOCALAPPDATA, ...options });
        // Electron drops the original arguments when a different executable is specified.
        restart = { execPath, args: process.argv.slice(1) };
      } else {
        await installMacUpdate({ target, version: asset.version, ...options });
        restart = {};
      }
    } finally {
      installingUpdate = false;
      updateDownload = null;
      const shouldQuit = restart || quitAfterInstall;
      quitAfterInstall = false;
      if (restart?.execPath) process.chdir(dirname(restart.execPath));
      if (restart) app.relaunch(restart);
      if (shouldQuit) app.quit();
    }
  };
  handle('download-update', () => performUpdate(false), 'settings');
  handle('install-update', () => performUpdate(true), 'settings');
  handle('citation', url => {
    const link = safeLink(url);
    if (link && state.sources.some(source => source.url === link)) return shell.openExternal(link);
  });
  ipcMain.on('lily:regions', (event, value) => {
    if (!isSender(event, pet) || !Array.isArray(value)) return;
    regions = value.slice(0, 4).filter(rect => rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite));
    updateHitTest();
  });
  ipcMain.on('lily:drag', (event, start) => {
    if (state.hidden || !isSender(event, pet)) return;
    if (start === true) {
      const cursor = screen.getCursorScreenPoint();
      const bounds = pet.getBounds();
      drag = { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
    } else drag = null;
  });
}

function configurePermissions() {
  function allowed(contents, permission, types) {
    if (state.hidden || contents !== pet?.webContents) return false;
    if (permission === 'display-capture') return state.watchOn && !types?.includes('audio');
    return permission === 'media' && state.micOn && (!types?.length || types.every(type => type === 'audio'));
  }
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowed(contents, permission, details?.mediaTypes)));
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => callbackPermission(contents, permission, details));
  function callbackPermission(contents, permission, details) {
    return allowed(contents, permission, details?.mediaType ? [details.mediaType] : undefined);
  }
}

async function start() {
  configureProtocol();
  const profile = app.getPath('userData');
  vault = credentialFile(join(profile, credentialName), safeStorage);
  const providers = Object.keys(imageServices);
  for (const provider of providers) {
    const { file, keyName } = imageServices[provider];
    imageVaults.set(provider, credentialFile(join(profile, file), safeStorage, keyName));
  }
  preferencesFile = join(profile, 'preferences.json');
  appearance = new Appearance(nativeImage, join(profile, 'appearance.json'));
  const [chat, preferences, portrait, ...images] = await Promise.allSettled([
    vault.load(), readLocalState(preferencesFile), appearance.load(join(source, 'renderer', 'assets')),
    ...providers.map(provider => imageVaults.get(provider).load()),
  ]);
  if (chat.status === 'rejected') {
    setIssue('key', { level: 'red', message: '无法读取系统密钥，请在设置中重新保存。' });
  } else if (chat.value) {
    apiKey = chat.value;
    client = new DeepSeek(apiKey, net.fetch);
    setIssue('key', null);
  }
  for (const [index, provider] of providers.entries()) {
    const loaded = images[index];
    if (loaded.status === 'fulfilled') {
      imageKeys.set(provider, loaded.value);
      state.imageConfigured[provider] = Boolean(loaded.value);
    } else unreadableImageKeys.add(provider);
  }
  if (preferences.value && typeof preferences.value === 'object' && !Array.isArray(preferences.value)) localPreferences = preferences.value;
  if (validImageProvider(localPreferences.imageProvider)) state.imageProvider = localPreferences.imageProvider;
  else if (state.imageConfigured.openai || unreadableImageKeys.has('openai')) state.imageProvider = 'openai';
  else if (state.imageConfigured.tokenhub || unreadableImageKeys.has('tokenhub')) state.imageProvider = 'tokenhub';
  refreshImageKeyIssue();
  state.proactive = localPreferences.proactive !== false;
  refreshAppearance();
  if (portrait.status === 'rejected') setIssue('appearance', { level: 'yellow', message: '无法读取上次保存的形象。' });
  state.configured = Boolean(client);
  wireIPC();
  createPet();
  configurePermissions();
  const trayIcon = process.platform === 'darwin'
    ? nativeImage.createFromPath(join(source, 'renderer', 'assets', 'lilyTrayTemplate.png'))
    : nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 });
  if (process.platform === 'darwin') trayIcon.setTemplateImage(true);
  tray = new Tray(trayIcon);
  tray.setToolTip('Lily');
  tray.on('click', () => {
    if (state.hidden) restorePet();
    else showSettings();
  });
  powerMonitor.on('lock-screen', resetProactive);
  powerMonitor.on('suspend', resetProactive);
  refreshPermissions();
  pruneTimer = setInterval(() => {
    prune();
    refreshPermissions();
    void pollBackground();
  }, CAPTURE_INTERVAL_MS);
  publish();
  void checkConnection();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (state.hidden) restorePet();
    else if (app.isReady()) showSettings();
  });
  app.on('activate', revealPet);
  app.on('window-all-closed', () => {});
  app.on('before-quit', event => {
    if (installingUpdate) {
      event.preventDefault();
      quitAfterInstall = true;
      updateDownload?.abort();
      return;
    }
    for (const id of [watchTimer, windowTimer, pruneTimer, moveTimer]) clearTimeout(id);
    stopFullscreen?.();
    updateConnectionIssue(null);
    updateDownload?.abort();
    cancelBackground();
    for (const request of analyses) request.abort();
    turn?.abort.abort();
    observations.clear();
  });
  void app.whenReady().then(start).catch(error => {
    console.error('Lily 无法启动。', error);
    app.exit(1);
  });
}
