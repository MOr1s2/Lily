import { icon } from './icons.mjs';

const find = id => document.getElementById(id);
const form = find('configuration');
const input = find('api-key');
const reveal = find('reveal-key');
const test = find('test-key');
const save = find('save-key');
const forget = find('forget-key');
const feedback = find('feedback');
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
find('get-key').addEventListener('click', () => void window.lili.openKeyPage().catch(() => {
  setFeedback('无法打开 DeepSeek 控制台。', 'error');
}));
test.addEventListener('click', () => void run('正在测试连接…', 'DeepSeek 连接正常', () => window.lili.testKey(input.value.trim())));
form.addEventListener('submit', event => {
  event.preventDefault();
  if (!input.value.trim()) return;
  void run('正在保存密钥…', '密钥已保存', async () => {
    await window.lili.saveKey(input.value);
    input.value = '';
    showKey(false);
  });
});
forget.addEventListener('click', () => void run('正在移除密钥…', '密钥已移除', async () => {
  await window.lili.forgetKey();
  input.value = '';
  showKey(false);
}));

icon(find('watch-icon'), 'eye');
icon(find('get-key-icon'), 'arrow-up-right');
icon(find('feedback-icon'), 'plug');
showKey(false);

function render(state) {
  if (configured !== state.configured) {
    configured = state.configured;
    if (!busy) setFeedback(configured ? '已保存密钥' : '尚未配置');
  }
  refreshControls();
}

window.lili.onState(render);
render(await window.lili.state());
