import { ANALYSIS_INTERVAL_MS, BATCH_SIZE, RETENTION_MS } from '../shared/policy.mjs';

const FRAME_BUDGET = 160 * 1024 * 1024;

export class Observations {
  #frames = [];
  #summaries = [];
  #frameBytes = 0;

  clear() {
    this.#frames.length = 0;
    this.#summaries.length = 0;
    this.#frameBytes = 0;
  }

  prune(now) {
    const cutoff = now - RETENTION_MS;
    while (this.#frames[0]?.at <= cutoff || this.#frameBytes > FRAME_BUDGET) {
      this.#frameBytes -= this.#frames.shift().buffer.length;
    }
    this.#summaries = this.#summaries.filter(item => item.at > cutoff);
  }

  addFrame(buffer, at = Date.now()) {
    // A late timer or a restarted renderer can deliver two samples together.
    if (this.#frames.at(-1)?.at > at - 850) return;
    this.#frames.push({ buffer, at });
    this.#frameBytes += buffer.length;
    this.prune(at);
  }

  batch(after = 0, now = Date.now()) {
    this.prune(now);
    return this.#frames.filter(frame => frame.at > after && frame.at >= now - ANALYSIS_INTERVAL_MS).slice(-BATCH_SIZE);
  }

  addSummary(text, batch, now = Date.now()) {
    const at = batch[0]?.at;
    if (text && at > now - RETENTION_MS) {
      this.#summaries.push({ text, at });
      this.#summaries.sort((a, b) => a.at - b.at);
    }
    this.prune(now);
  }

  context(question, now = Date.now()) {
    this.prune(now);
    const requestedMinutes = question.match(/(\d{1,2})\s*分(?:钟)?前/);
    const relevant = requestedMinutes
      ? this.#summaries.toSorted((a, b) => {
          const when = now - Number(requestedMinutes[1]) * 60_000;
          return Math.abs(a.at - when) - Math.abs(b.at - when);
        }).slice(0, 6).sort((a, b) => a.at - b.at)
      : this.#summaries.slice(-8);
    return {
      summaries: relevant,
      expiresAt: relevant.length ? relevant[0].at + RETENTION_MS : null,
    };
  }
}
