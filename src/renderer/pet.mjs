import { startAvatar } from './avatar.mjs';
import { icon } from './icons.mjs';
import { Microphone, ScreenCapture, SpeechPlayer } from './media.mjs';
import { outfitSaveQuestion } from '../shared/wardrobe.mjs';

const find = id => document.getElementById(id);
const pet = find('pet');
const character = find('character');
const controls = find('controls');
const statusLight = find('status-light');
const statusDetails = find('status-details');
const bubble = find('bubble');
const badge = find('bubble-icon');
const content = find('bubble-content');
const text = find('message');
const sources = find('sources');
const outfitChoices = find('outfit-actions');
const micButton = find('mic');
const observeButton = find('observe');
const randomButton = find('random-outfit');
const moreButton = find('more');
const morePanel = find('more-panel');
const settingsButton = find('settings');
const hideButton = find('hide');
const player = new SpeechPlayer();
let state, hideTimer, activePointer;
let working = false;
let controlFailed = false;
const mediaError = (type, epoch, reason) => { void window.lily.mediaError(type, epoch, reason).catch(() => {}); };
const mic = new Microphone(handleSpeech, mediaError, epoch => { void window.lily.speechStarted(epoch).catch(() => {}); });
const capture = new ScreenCapture(window.lily.pushFrame, mediaError);

function hitRegions() {
  const elements = [character];
  if (!bubble.hidden) elements.push(bubble);
  if (controls.hasAttribute('data-visible') || controls.querySelector(':focus-visible')) {
    elements.push(controls);
    if (!morePanel.hidden) elements.push(morePanel);
  }
  window.lily.hitRegions(elements.map(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y: y - 4, width, height: height + 6 };
  }));
}

function showMore(visible) {
  morePanel.hidden = !visible;
  moreButton.setAttribute('aria-expanded', String(visible));
  hitRegions();
}

function showControls(visible) {
  if (visible && state?.hidden) return;
  clearTimeout(hideTimer);
  controls.toggleAttribute('data-visible', visible);
  if (visible) hitRegions();
  else showMore(false);
}

function queueHide(delay) {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => showControls(false), delay);
}

for (const element of [character, bubble, controls]) {
  element.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'touch') showControls(true);
  });
  element.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'touch' && activePointer === undefined) queueHide(1500);
  });
}
controls.addEventListener('pointerup', event => {
  if (event.pointerType === 'touch') queueHide(3000);
});
document.addEventListener('pointerdown', event => {
  if (!morePanel.hidden && !controls.contains(event.target)) showMore(false);
  if (event.pointerType === 'touch' && ![character, controls, bubble].some(element => element.contains(event.target))) showControls(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !morePanel.hidden) {
    showMore(false);
    moreButton.focus();
  }
});
document.addEventListener('focusin', hitRegions);
document.addEventListener('focusout', () => requestAnimationFrame(hitRegions));

character.addEventListener('pointerdown', event => {
  if (event.button !== 0 || event.pointerType === 'touch') return;
  character.setPointerCapture(event.pointerId);
  activePointer = event.pointerId;
  window.lily.drag(true);
});

function releaseDrag(event) {
  if (event.pointerType === 'touch' && event.type === 'pointerup') {
    showControls(true);
    queueHide(3000);
  }
  if (event.pointerId !== activePointer) return;
  activePointer = undefined;
  window.lily.drag(false);
  if (!character.matches(':hover')) queueHide(1500);
}

for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) character.addEventListener(name, releaseDrag);

function setToggle(button, active, name, onIcon, offIcon) {
  button.setAttribute('aria-pressed', String(active));
  button.title = `${active ? '关闭' : '开启'}${name}`;
  icon(button, active ? onIcon : offIcon);
}

function renderStatus() {
  const issues = Object.values(state?.issues ?? {});
  if (controlFailed) issues.push({ level: 'yellow', message: '操作未完成，请再试一次。' });
  const priority = { red: 0, yellow: 1, green: 2 };
  issues.sort((a, b) => priority[a.level] - priority[b.level]);
  const messages = new Set(issues.map(issue => issue.message));
  statusLight.dataset.level = issues[0]?.level ?? 'green';
  statusLight.setAttribute('aria-label', messages.size ? '桌宠状态' : '桌宠状态正常');
  statusDetails.hidden = messages.size === 0;
  statusDetails.replaceChildren(...Array.from(messages, message => {
    const item = document.createElement('li');
    item.textContent = message;
    return item;
  }));
  if (messages.size) statusLight.setAttribute('aria-describedby', statusDetails.id);
  else statusLight.removeAttribute('aria-describedby');
}

function render(next) {
  const last = state;
  state = next;
  if (next.appearance?.revision !== last?.appearance?.revision) showAppearance(next.appearance);
  const micOn = !next.hidden && next.micOn;
  const watchOn = !next.hidden && next.watchOn;
  setToggle(micButton, micOn, '麦克风', 'mic', 'mic-off');
  setToggle(observeButton, watchOn || next.watchPaused, '屏幕观察', 'eye', 'eye-off');
  if (next.watchPaused) observeButton.title = '屏幕观察已暂停，关闭设置后恢复。点击可关闭观察。';
  renderStatus();
  const thinking = !next.hidden && next.phase === 'thinking';
  const speaking = !next.hidden && next.phase === 'speaking';
  const deciding = !next.hidden && next.phase === 'idle' && Number.isSafeInteger(next.outfitPreview);
  bubble.hidden = !thinking && !speaking && !deciding;
  bubble.dataset.phase = deciding ? 'outfit' : next.phase;
  if (thinking) bubble.setAttribute('aria-label', '思考中');
  else bubble.removeAttribute('aria-label');
  if (!bubble.hidden) icon(badge, thinking ? 'ellipsis' : deciding ? 'shirt' : 'volume-2');
  content.hidden = !speaking && !deciding;
  text.textContent = deciding ? outfitSaveQuestion : speaking ? next.text : '';
  outfitChoices.hidden = !deciding;

  sources.replaceChildren();
  for (const item of speaking ? next.sources : []) {
    const link = document.createElement('button');
    const label = document.createElement('span');
    const marker = document.createElement('span');
    link.type = 'button';
    link.title = item.title;
    label.textContent = item.title;
    icon(marker, 'arrow-up-right');
    link.append(label, marker);
    link.addEventListener('click', () => void window.lily.openCitation(item.url).catch(() => {}));
    sources.append(link);
  }
  sources.hidden = sources.childElementCount === 0;

  if (next.hidden || (last?.phase === 'speaking' && next.phase === 'idle')) player.stop();
  mic.pause(next.hidden || working || next.phase !== 'idle');
  if (!micOn) mic.stop();
  else if (!last?.micOn || next.micEpoch !== last.micEpoch) void mic.start(next.micEpoch);
  if (!watchOn) capture.stop();
  else if (!last?.watchOn || next.watchEpoch !== last.watchEpoch) void capture.start(next.watchEpoch, next.sourceId);
  if (next.hidden) {
    activePointer = undefined;
    showControls(false);
  } else hitRegions();
}

async function handleSpeech(epoch, wav) {
  if (working || !state?.micOn || state.hidden || state.phase !== 'idle') return;
  working = true;
  mic.pause(true);
  try {
    const reply = await window.lily.submitVoice(epoch, wav);
    if (reply) await playReply(reply);
  } catch {
    // The main process publishes errors and releases the conversation on failure.
  } finally {
    working = false;
    mic.pause(state?.hidden || state?.phase !== 'idle');
  }
}

async function playReply(reply) {
  let failed = false;
  try {
    const request = index => {
      const audio = { ready: false };
      audio.result = window.lily.replyAudio(reply.id, index).catch(() => null).then(bytes => {
        audio.ready = true;
        return bytes;
      });
      return audio;
    };
    let audio = request(0);
    for (let index = 0; index < reply.count; index++) {
      const bytes = await audio.result;
      if (!bytes || state.hidden) break;
      audio = index + 1 < reply.count ? request(index + 1) : null;
      await player.play(bytes, () => window.lily.replyPlaying(reply.id, index));
      if (audio && !audio.ready) await window.lily.replyWaiting(reply.id, index);
    }
  } catch {
    failed = true;
  } finally {
    await window.lily.replyDone(reply.id, failed).catch(() => {});
  }
}

function connect(button, call) {
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await call();
      controlFailed = false;
    } catch {
      controlFailed = true;
      showControls(true);
    } finally {
      renderStatus();
      button.disabled = false;
    }
  });
}

connect(micButton, window.lily.toggleMic);
connect(observeButton, window.lily.toggleObservation);
connect(randomButton, () => {
  showMore(false);
  return window.lily.randomOutfit();
});
moreButton.addEventListener('click', () => showMore(morePanel.hidden));
connect(settingsButton, () => {
  showControls(false);
  return window.lily.settings();
});
connect(hideButton, window.lily.hidePet);
connect(find('save-outfit'), () => window.lily.resolveOutfit(state.outfitPreview, true));
connect(find('discard-outfit'), () => window.lily.resolveOutfit(state.outfitPreview, false));
icon(randomButton, 'shirt');
icon(moreButton, 'ellipsis');
icon(settingsButton.firstElementChild, 'settings');
icon(hideButton.firstElementChild, 'minus');
const observer = new ResizeObserver(hitRegions);
observer.observe(pet);
observer.observe(bubble);
const showAppearance = startAvatar(find('avatar'), () => player.mouth());
window.lily.onBackgroundReply(reply => {
  if (working || state?.hidden) void window.lily.replyDone(reply.id, false).catch(() => {});
  else void playReply(reply);
});
window.lily.onState(render);
render(await window.lily.state());
