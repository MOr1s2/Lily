const SILENCE_MS = 680;
const SPEECH_MS = 120;
const PRE_ROLL_MS = 260;
const LIMIT_MS = 28_000;
const SPEECH_START_RMS = .018;
const SPEECH_START_PEAK = .025;

export function packWav(frames, rate) {
  const samples = frames.reduce((sum, frame) => sum + frame.length, 0);
  const bytes = new ArrayBuffer(44 + 2 * samples);
  const view = new DataView(bytes);
  const tag = (index, text) => [...text].forEach((c, i) => view.setUint8(index + i, c.charCodeAt(0)));
  tag(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, samples * 2, true);
  let offset = 44;
  for (const frame of frames) {
    for (const value of frame) {
      const clipped = Math.min(1, Math.max(-1, value));
      view.setInt16(offset, Math.round(clipped * (clipped < 0 ? 32768 : 32767)), true);
      offset += 2;
    }
  }
  return bytes;
}

export class VoiceActivity {
  constructor(rate, onSpeech, onSpeechStart = () => {}) {
    this.rate = rate;
    this.block = Math.round(rate / 50);
    this.onSpeech = onSpeech;
    this.onSpeechStart = onSpeechStart;
    this.noiseFloor = .003;
    this.reset();
  }

  reset() {
    this.frame = new Float32Array(this.block);
    this.used = 0;
    this.pre = [];
    this.frames = null;
    this.detected = 0;
    this.silent = 0;
  }

  push(samples) {
    for (let offset = 0; offset < samples.length;) {
      const length = Math.min(this.block - this.used, samples.length - offset);
      this.frame.set(samples.subarray(offset, offset + length), this.used);
      offset += length;
      this.used += length;
      if (this.used === this.block) {
        const frame = this.frame;
        this.frame = new Float32Array(this.block);
        this.used = 0;
        this.sample(frame);
      }
    }
  }

  sample(frame) {
    let power = 0;
    let peak = 0;
    for (const value of frame) {
      power += value * value;
      peak = Math.max(peak, Math.abs(value));
    }
    const rms = Math.sqrt(power / frame.length);
    const recording = this.frames !== null;
    const threshold = Math.max(recording ? .010 : SPEECH_START_RMS, Math.min(.055, this.noiseFloor * 3.2));
    const speech = rms > threshold && peak > (recording ? .016 : SPEECH_START_PEAK);
    if (!this.frames) {
      if (!speech) this.noiseFloor = this.noiseFloor * .97 + rms * .03;
      this.detected = speech ? this.detected + 20 : Math.max(0, this.detected - 40);
      this.pre.push(frame);
      if (this.pre.length > PRE_ROLL_MS / 20) this.pre.shift();
      if (this.detected >= SPEECH_MS) {
        this.frames = this.pre;
        this.pre = [];
        this.silent = 0;
        this.onSpeechStart();
      }
      return;
    }
    this.frames.push(frame);
    this.silent = speech ? 0 : this.silent + 20;
    if (this.silent >= SILENCE_MS || this.frames.length >= LIMIT_MS / 20) {
      const trim = Math.floor(Math.max(0, this.silent - 160) / 20);
      const cleaned = trim ? this.frames.slice(0, -trim) : this.frames;
      this.reset();
      this.onSpeech(packWav(cleaned, this.rate));
    }
  }
}
