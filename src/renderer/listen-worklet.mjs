import { VoiceActivity } from '../shared/vad.mjs';

class LilyListen extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blocked = false;
    this.activity = new VoiceActivity(sampleRate, wav => this.port.postMessage(wav, [wav]),
      () => this.port.postMessage('speech-start'));
    this.port.onmessage = ({ data }) => {
      const blocked = data === 'pause';
      if (this.blocked !== blocked) this.activity.reset();
      this.blocked = blocked;
    };
  }

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (samples && !this.blocked) this.activity.push(samples);
    return true;
  }
}

registerProcessor('lily-listen', LilyListen);
