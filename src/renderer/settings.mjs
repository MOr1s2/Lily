import { icon } from './icons.mjs';

const find = id => document.getElementById(id);
const form = find('configuration');
const input = find('api-key');
const reveal = find('reveal-key');
const test = find('test-key');
const save = find('save-key');
const forget = find('forget-key');
const feedback = find('feedback');
const update = find('check-update');
const updateFeedback = find('update-feedback');
let configured = false;
let busy = false;

function refreshControls() {
  const entered = Boolean(input.value.trim());
  input.placeholder = configured ? '已保存 · 填写可替换密钥' : '粘贴 DeepSeek API Key';
  input.readOnly = busy;
  reveal.disabled = busy || !entered;
  test.disabled = busy || (!entered && !configured);
  save.disabled = busy || !entered;
  forget.disabled = busy;
  forget.hidden = !configured;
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
reveal.addEventListener('click', () => showKey(input.type === 'password'));
find('get-key').addEventListener('click', () => void window.lily.openKeyPage().catch(() => {
  setFeedback('无法打开 DeepSeek 控制台。', 'error');
}));
test.addEventListener('click', () => void run('正在测试连接…', 'DeepSeek 连接正常', () => window.lily.testKey(input.value.trim())));
form.addEventListener('submit', event => {
  event.preventDefault();
  if (!input.value.trim()) return;
  void run('正在保存密钥…', '密钥已保存', async () => {
    await window.lily.saveKey(input.value);
    input.value = '';
    showKey(false);
  });
});
forget.addEventListener('click', () => void run('正在移除密钥…', '密钥已移除', async () => {
  await window.lily.forgetKey();
  input.value = '';
  showKey(false);
}));

update.addEventListener('click', async () => {
  update.disabled = true;
  updateFeedback.hidden = false;
  updateFeedback.dataset.state = '';
  updateFeedback.textContent = '正在检查更新…';
  try {
    const result = await window.lily.checkUpdate();
    updateFeedback.dataset.state = 'ok';
    if (result.kind === 'newer') updateFeedback.textContent = `发现 v${result.version}，已打开下载页。`;
    else if (result.kind === 'current') updateFeedback.textContent = '当前已是最新版本。';
    else updateFeedback.textContent = '已在浏览器打开 GitHub 发布页。';
  } catch {
    updateFeedback.dataset.state = 'error';
    updateFeedback.textContent = '暂时无法检查更新，请稍后再试。';
  } finally {
    update.disabled = false;
  }
});

icon(find('watch-icon'), 'eye');
icon(find('get-key-icon'), 'arrow-up-right');
icon(find('feedback-icon'), 'plug');
showKey(false);

function render(state) {
  find('app-version').textContent = `当前版本 v${state.version}`;
  if (configured !== state.configured) {
    configured = state.configured;
    if (!busy) setFeedback(configured ? '已保存密钥' : '尚未配置');
  }
  refreshControls();
}

window.lily.onState(render);
render(await window.lily.state());
