/**
 * Captures native-rate audio on the audio render thread, resamples to 16 kHz
 * mono PCM16 (nearest-neighbour decimation — plenty for speech recognition),
 * emits 100 ms frames plus an RMS level for the UI waveform.
 */
class PcmDownsampler extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.targetRate = opts.targetSampleRate || 16000;
    this.frameSamples = opts.frameSamples || 1600;
    this.ratio = sampleRate / this.targetRate;
    this.acc = 0;
    this.out = new Int16Array(this.frameSamples);
    this.outCount = 0;
    this.levelAcc = 0;
    this.levelCount = 0;
    this.alive = true;
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'stop') this.alive = false;
    };
  }

  process(inputs) {
    const input = inputs[0];
    const ch = input && input[0];
    if (ch && ch.length) {
      for (let i = 0; i < ch.length; i += 1) {
        this.acc += 1;
        if (this.acc >= this.ratio) {
          this.acc -= this.ratio;
          let s = ch[i];
          if (s > 1) s = 1;
          else if (s < -1) s = -1;
          this.levelAcc += s * s;
          this.levelCount += 1;
          this.out[this.outCount] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
          this.outCount += 1;
          if (this.outCount >= this.frameSamples) this._emit();
        }
      }
    }
    return this.alive;
  }

  _emit() {
    const pcm = this.out.slice(0, this.outCount);
    const level = this.levelCount ? Math.sqrt(this.levelAcc / this.levelCount) : 0;
    this.port.postMessage(
      { type: 'pcm', buffer: pcm.buffer, level: Math.min(1, level * 6) },
      [pcm.buffer],
    );
    this.out = new Int16Array(this.frameSamples);
    this.outCount = 0;
    this.levelAcc = 0;
    this.levelCount = 0;
  }
}

registerProcessor('pcm-downsampler', PcmDownsampler);
