import { CAPTURE_INTERVAL_MS, PCM_RATE, SCREEN_HEIGHT, SCREEN_WIDTH, fitCapture } from '../shared/policy.mjs';

function stopTracks(stream) {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

export class Microphone {
  #run;
  #paused = false;

  constructor(onSpeech, onError, onSpeechStart) {
    this.onSpeech = onSpeech;
    this.onError = onError;
    this.onSpeechStart = onSpeechStart;
  }

  stop() {
    const run = this.#run;
    this.#run = null;
    if (!run) return;
    stopTracks(run.stream);
    if (run.node) {
      run.node.port.onmessage = null;
      run.node.disconnect();
    }
    if (run.context) void run.context.close().catch(() => {});
  }

  pause(paused) {
    if (this.#paused === paused) return;
    this.#paused = paused;
    this.#run?.node?.port.postMessage(paused ? 'pause' : 'resume');
  }

  async start(epoch) {
    this.stop();
    const run = { epoch };
    this.#run = run;
    const failed = reason => {
      if (this.#run !== run) return;
      this.stop();
      this.onError('mic', epoch, reason);
    };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false,
      } });
      if (this.#run !== run) return stopTracks(stream);
      run.stream = stream;
      for (const track of stream.getTracks()) track.addEventListener('ended', () => failed('ended'), { once: true });
      const context = new AudioContext({ sampleRate: 16000 });
      run.context = context;
      await context.audioWorklet.addModule(new URL('./listen-worklet.mjs', import.meta.url));
      if (this.#run !== run) return;
      const node = new AudioWorkletNode(context, 'lily-listen', { channelCount: 1 });
      run.node = node;
      node.port.postMessage(this.#paused ? 'pause' : 'resume');
      node.port.onmessage = ({ data }) => {
        if (this.#run !== run || this.#paused) return;
        if (data === 'speech-start') this.onSpeechStart?.(epoch);
        else this.onSpeech(epoch, data);
      };
      const silent = context.createGain();
      silent.gain.value = 0;
      context.createMediaStreamSource(stream).connect(node).connect(silent).connect(context.destination);
      await context.resume();
    } catch (error) {
      failed(error.name);
    }
  }
}

export class ScreenCapture {
  #run;
  #canvas = document.createElement('canvas');

  constructor(onFrame, onError) {
    this.onFrame = onFrame;
    this.onError = onError;
    this.#canvas.width = SCREEN_WIDTH;
    this.#canvas.height = SCREEN_HEIGHT;
  }

  stop() {
    const run = this.#run;
    this.#run = null;
    if (!run) return;
    clearInterval(run.timer);
    stopTracks(run.stream);
    if (run.video) {
      run.video.pause();
      run.video.srcObject = null;
    }
    this.#canvas.getContext('2d').clearRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
  }

  async start(epoch, sourceId) {
    this.stop();
    const run = { epoch, sending: false };
    this.#run = run;
    const failed = reason => {
      if (this.#run !== run) return;
      this.stop();
      this.onError('display', epoch, reason);
    };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: {
        chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxWidth: SCREEN_WIDTH,
        maxHeight: SCREEN_HEIGHT, maxFrameRate: 1,
      } } });
      if (this.#run !== run) return stopTracks(stream);
      run.stream = stream;
      for (const track of stream.getTracks()) track.addEventListener('ended', () => failed('ended'), { once: true });
      const video = document.createElement('video');
      run.video = video;
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      if (this.#run !== run) return;
      const capture = () => this.#capture(run).catch(error => failed(error.name));
      void capture();
      run.timer = setInterval(capture, CAPTURE_INTERVAL_MS);
    } catch (error) {
      failed(error.name);
    }
  }

  async #capture(run) {
    const video = run.video;
    if (this.#run !== run || run.sending || !video.videoWidth || video.readyState < 2) return;
    run.sending = true;
    try {
      const ctx = this.#canvas.getContext('2d');
      const { x, y, w, h } = fitCapture(video.videoWidth, video.videoHeight);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
      ctx.drawImage(video, x, y, w, h);
      const blob = await new Promise(resolve => this.#canvas.toBlob(resolve, 'image/jpeg', .72));
      if (!blob || this.#run !== run) return;
      const bytes = await blob.arrayBuffer();
      if (this.#run === run) await this.onFrame(run.epoch, bytes);
    } finally {
      run.sending = false;
    }
  }
}

export class SpeechPlayer {
  #context;
  #analyser;
  #wave;
  #spectrum;
  #speaker;
  #generation = 0;
  #pose = [0, 0, 0];

  #prepare() {
    if (this.#context) return;
    this.#context = new AudioContext();
    const analyser = this.#context.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = .35;
    analyser.connect(this.#context.destination);
    this.#analyser = analyser;
    this.#wave = new Float32Array(analyser.fftSize);
    this.#spectrum = new Float32Array(analyser.frequencyBinCount);
  }

  stop() {
    this.#generation++;
    this.#speaker?.stop();
    this.#speaker = null;
  }

  async play(bytes, before) {
    const generation = this.#generation;
    this.#prepare();
    const context = this.#context;
    await context.resume();
    if (context.state !== 'running') throw new Error('Audio device is not running');
    const pcm = new DataView(bytes);
    const buffer = context.createBuffer(1, bytes.byteLength / 2, PCM_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < channel.length; i++) channel[i] = pcm.getInt16(i * 2, true) / 32768;
    if (!(await before()) || generation !== this.#generation) return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#analyser);
    this.#speaker = source;
    await new Promise(resolve => {
      source.onended = resolve;
      source.start();
    });
    source.disconnect();
    if (this.#speaker === source) this.#speaker = null;
  }

  mouth() {
    let next = [0, 0, 0];
    if (this.#speaker) {
      this.#analyser.getFloatTimeDomainData(this.#wave);
      this.#analyser.getFloatFrequencyData(this.#spectrum);
      const rms = Math.sqrt(this.#wave.reduce((sum, sample) => sum + sample * sample, 0) / this.#wave.length);
      const open = Math.min(1, Math.max(0, (rms - .009) / .18)) ** .64;
      const step = this.#context.sampleRate / this.#analyser.fftSize;
      let rear = .00001;
      let front = .00001;
      for (let i = Math.ceil(800 / step); i < 2850 / step; i++) {
        const energy = 10 ** (this.#spectrum[i] / 10);
        if (i * step < 1470) rear += energy;
        else if (i * step >= 1870) front += energy;
      }
      const brightness = Math.log(front / rear);
      const bounded = value => Math.min(1, Math.max(0, value));
      const strength = bounded(open * 2);
      next = [open, bounded((.10 - brightness) / 2.75) * strength, bounded((brightness - .06) / 2.4) * strength];
    }
    this.#pose = this.#pose.map((old, axis) => old + (next[axis] - old) * (axis === 0 ? .56 : .32));
    if (!this.#speaker && this.#pose[0] < .035) this.#pose = [0, 0, 0];
    return this.#pose;
  }
}
