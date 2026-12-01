import { icon } from './icons.mjs';

const find = id => document.getElementById(id);
const form = find('configuration');
const input = find('api-key');
const imageProvider = find('image-provider');
const imageCredentials = find('image-credentials');
const localOutfitNote = find('local-outfit-note');
const imageInput = find('image-key');
const imageKeyLabel = find('image-key-label');
const reveal = find('reveal-key');
const test = find('test-key');
const save = find('save-key');
const forget = find('forget-key');
const forgetImage = find('forget-image-key');
const feedback = find('feedback');
const update = find('check-update');
const download = find('download-update');
const progress = find('update-progress');
const updateFeedback = find('update-feedback');
const updateMessage = find('update-message');
const releasePage = find('release-page');
let configured = false;
let activeImageProvider = imageProvider.value;
let imageConfigured = {};
let busy = false;
let installAvailable = false;

function refreshControls() {
  const entered = Boolean(input.value.trim());
  const provider = imageProvider.value;
  const localOutfit = provider === 'deepseek';
  const hasImageKey = imageConfigured[provider];
  input.placeholder = configured ? '已保存 · 填写可替换密钥' : '粘贴 DeepSeek API Key';
  input.readOnly = busy;
  imageKeyLabel.textContent = provider === 'tokenhub' ? 'TokenHub API Key' : 'OpenAI 图像编辑 API Key';
  imageProvider.disabled = busy;
  imageCredentials.hidden = localOutfit;
  localOutfitNote.hidden = !localOutfit;
  imageInput.placeholder = hasImageKey ? '已保存 · 填写可替换密钥' : '选填 · 用于语音换装';
  imageInput.disabled = localOutfit || busy;
  reveal.disabled = busy || !entered;
  test.disabled = busy || (!entered && !configured);
  save.disabled = busy || (!entered && !imageInput.value.trim() && provider === activeImageProvider);
  forget.disabled = busy;
  forget.hidden = !configured;
  forgetImage.disabled = busy;
  forgetImage.hidden = !hasImageKey;
}

function setFeedback(message, tone = '') {
  feedback.textContent = message;
  feedback.parentElement.dataset.state = tone;
}

function showKey(visible) {
  input.type = visible ? 'text' : 'password';
  reveal.setAttribute('aria-pressed', String(visible));
  reveal.title = visible ? '隐藏密钥' : '显示密钥';
  reveal.setAttribute('aria-label', reveal.title);
  icon(reveal, visible ? 'eye-off' : 'eye');
}

async function run(message, success, action) {
  if (busy) return;
  busy = true;
  refreshControls();
  setFeedback(message);
  try {
    await action();
    setFeedback(success, 'ok');
  } catch (error) {
    const reason = error.message.split('Error: ').at(-1);
    setFeedback(reason || '操作未完成，请再试一次。', 'error');
  } finally {
    busy = false;
    refreshControls();
  }
}

input.addEventListener('input', () => {
  if (!input.value) showKey(false);
  setFeedback(configured ? '已保存密钥' : '尚未测试');
  refreshControls();
});
imageInput.addEventListener('input', refreshControls);
imageProvider.addEventListener('change', () => {
  imageInput.value = '';
  refreshControls();
});
reveal.addEventListener('click', () => showKey(input.type === 'password'));
find('get-key').addEventListener('click', () => void window.lily.openKeyPage().catch(() => {
  setFeedback('无法打开 DeepSeek 控制台。', 'error');
}));
find('get-image-key').addEventListener('click', () => void window.lily.openImageKeyPage(imageProvider.value).catch(() => {
  setFeedback('无法打开图像密钥页面。', 'error');
}));
test.addEventListener('click', () => void run('正在测试连接…', 'DeepSeek 连接正常', () => window.lily.testKey(input.value.trim())));
form.addEventListener('submit', event => {
  event.preventDefault();
  if (save.disabled) return;
  void run('正在保存设置…', '设置已保存', async () => {
    if (input.value.trim()) {
      await window.lily.saveKey(input.value);
      input.value = '';
      showKey(false);
    }
    if (imageInput.value.trim() || imageProvider.value !== activeImageProvider) {
      await window.lily.saveImageKey(imageProvider.value, imageInput.value.trim() || undefined);
      imageInput.value = '';
    }
  });
});
forget.addEventListener('click', () => void run('正在移除密钥…', '密钥已移除', async () => {
  await window.lily.forgetKey();
  input.value = '';
  showKey(false);
}));
forgetImage.addEventListener('click', () => void run('正在移除密钥…', '图像密钥已移除', async () => {
  await window.lily.saveImageKey(imageProvider.value, null);
  imageInput.value = '';
}));

function setUpdateFeedback(message, tone = '', showReleasePage = false) {
  updateMessage.textContent = message;
  releasePage.hidden = !showReleasePage;
  updateFeedback.dataset.state = tone;
  updateFeedback.hidden = false;
}

update.addEventListener('click', async () => {
  update.disabled = true;
  installAvailable = false;
  download.hidden = true;
  setUpdateFeedback('正在检查更新…');
  try {
    const result = await window.lily.checkUpdate().catch(() => ({ kind: 'error' }));
    if (result.kind === 'newer') {
      setUpdateFeedback(`发现新版本 v${result.version}。`, 'ok');
      installAvailable = result.installable;
      download.textContent = installAvailable ? '下载并安装' : '下载更新';
      download.hidden = false;
    } else if (result.kind === 'current') setUpdateFeedback('当前已是最新版本。', 'ok');
    else if (result.kind === 'error') setUpdateFeedback('检查更新失败。', 'error', true);
    else setUpdateFeedback(`发现 v${result.version}，适用于当前系统的安装包暂不可用。`);
  } finally {
    update.disabled = false;
  }
});

download.addEventListener('click', async () => {
  const install = installAvailable;
  download.disabled = true;
  update.disabled = true;
  progress.hidden = false;
  progress.value = 0;
  setUpdateFeedback('正在下载更新…');
  try {
    if (install) {
      await window.lily.installUpdate();
      setUpdateFeedback('正在重新打开 Lily…', 'ok');
    } else {
      const filename = await window.lily.downloadUpdate();
      setUpdateFeedback(`已保存 ${filename} 到「下载」文件夹。`, 'ok');
    }
    download.hidden = true;
  } catch {
    if (install) {
      installAvailable = false;
      download.textContent = '下载更新';
      setUpdateFeedback('自动安装失败，可下载安装包。', 'error');
    } else setUpdateFeedback('下载更新失败，请重试。', 'error');
  } finally {
    progress.hidden = true;
    download.disabled = false;
    update.disabled = false;
  }
});
window.lily.onUpdateProgress(value => {
  progress.value = value;
  if (value === 100 && download.disabled && installAvailable) setUpdateFeedback('正在安装更新，完成后会重新打开 Lily…');
});

icon(find('get-key-icon'), 'arrow-up-right');
icon(find('feedback-icon'), 'plug');
showKey(false);

function render(state) {
  find('app-version').textContent = `当前版本 v${state.version}`;
  if (configured !== state.configured) {
    configured = state.configured;
    if (!busy) setFeedback(configured ? '已保存密钥' : '尚未配置');
  }
  imageConfigured = state.imageConfigured;
  if (activeImageProvider !== state.imageProvider) {
    activeImageProvider = state.imageProvider;
    imageProvider.value = activeImageProvider;
  }
  refreshControls();
}

window.lily.onState(render);
render(await window.lily.state());
