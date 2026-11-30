import { RETENTION_MS } from '../shared/policy.mjs';

const LIFETIME = 30_000;
const FRESHNESS = 13_000;
const MIN_TASK_TIME = 30_000;
const INTERVAL = 10 * 60_000;

function clean(value, maximum) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\p{C}\s]+/gu, ' ').trim();
  return text.length <= maximum ? text : '';
}

function comparable(text) {
  return text.toLowerCase().replace(/[\p{P}\p{Z}]+/gu, '');
}

export function readObservation(content) {
  if (typeof content !== 'string') return { summary: '', task: null };
  const text = content.trim();
  let data;
  try {
    data = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  } catch {
    return { summary: text.startsWith('{') ? '' : text.slice(0, 500), task: null };
  }
  const summary = typeof data?.summary === 'string' ? data.summary.trim().slice(0, 500) : '';
  const item = data?.task;
  if (data?.quiet !== false || !item || !['running', 'done', 'failed'].includes(item.status)) return { summary, task: null };
  const key = comparable(clean(item.key, 100));
  const title = clean(item.title, 24);
  const evidence = clean(item.evidence, 100);
  if (!key || !title || !evidence || /密码|口令|信用卡|身份证|验证码|密钥/.test(title + evidence)) return { summary, task: null };
  return { summary, task: { key, title, status: item.status, action: clean(item.action, 16) } };
}

export class Proactive {
  #view;
  #candidate;
  #watch;
  #lastNotice = -Infinity;

  get task() { return this.#view?.key; }

  reset() {
    this.#view = null;
    this.#candidate = null;
    this.#watch = null;
  }

  watch(target, now = Date.now()) {
    this.#watch = { target: comparable(target), key: null, until: now + RETENTION_MS };
    if (this.#view?.status === 'running' && now - this.#view.at <= FRESHNESS) this.#bind(this.#view);
    return this.#watch.key ? this.#view.title : null;
  }

  #bind(task) {
    const watch = this.#watch;
    if (!watch || watch.key) return;
    const label = comparable(task.title);
    if (!watch.target || task.key.includes(watch.target) || label.includes(watch.target) || watch.target.includes(label)) watch.key = task.key;
  }

  observe(task, at) {
    if (this.#watch && at > this.#watch.until) this.#watch = null;
    if (!task) {
      this.discard();
      this.#view = null;
      return;
    }
    const previous = this.#view;
    const same = previous?.key === task.key && at - previous.at <= FRESHNESS;
    const running = task.status === 'running';
    const repeated = same && previous.status === task.status;
    if (this.#candidate && !repeated) this.discard();
    const view = {
      ...task, at, count: repeated ? previous.count + 1 : 1,
      started: running ? (repeated ? previous.started : at) : (same ? previous.started : null),
      changed: repeated ? previous.changed : at,
      announced: same && (!running || repeated) && previous.announced,
    };
    this.#view = view;
    if (running) this.#bind(view);
    if (running || view.count < 2 || view.announced || this.#candidate || at >= view.changed + LIFETIME) return;
    const requested = this.#watch?.key === view.key;
    if (!requested && (view.started === null || view.changed - view.started < MIN_TASK_TIME || at - this.#lastNotice < INTERVAL)) return;
    const title = (requested ? '你让我留意的' : '') + view.title;
    const text = view.status === 'done' ? `${title}完成了。` : view.action
      ? `${title}停住了，界面上有「${view.action}」。` : `${title}失败了，界面上显示了错误。`;
    this.#candidate = { key: view.key, requested, text, until: view.changed + LIFETIME };
  }

  pending(now = Date.now()) {
    if (this.#candidate && this.#candidate.until <= now) this.discard();
    if (this.#view && now - this.#view.at <= FRESHNESS && this.#candidate?.until > now) return this.#candidate;
    return null;
  }

  discard() {
    if (this.#view && this.#candidate) this.#view.announced = true;
    if (this.#candidate?.requested && this.#watch?.key === this.#candidate.key) this.#watch = null;
    this.#candidate = null;
  }

  spoken(now = Date.now()) {
    if (this.#candidate && !this.#candidate.requested) this.#lastNotice = now;
    this.discard();
  }
}
