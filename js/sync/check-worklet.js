// Records two sounds side by side, sample by sample: input 0 the microphone, input 1 the music as it was captured. Both
// come out of the same process() call, so whatever the browser does to its frame count, they stay together.
//
// Starts with the first sound from the microphone (browsers send zeros until it is open) and says ten times a second how
// far it is. With { t: 'done' } both recordings are handed over.
registerProcessor('unison-check', class extends AudioWorkletProcessor {
  constructor({ processorOptions: { frames, skip = 0 } }) {
    super();
    this.mic = new Float32Array(frames);
    this.ref = new Float32Array(frames);
    this.fill = 0;
    this.told = 0;
    this.skip = skip;    // frames to let pass once the microphone is open
    this.over = false;
    this.port.onmessage = () => { this.over = true; };
  }

  process([mic, ref]) {
    if (this.over) return false;
    const m = mic[0];
    if (!this.fill) {
      let open = false;
      if (m) for (let i = 0; i < m.length; i++) if (m[i] !== 0) { open = true; break; }
      if (!open) return true;
      if (this.skip > 0) { this.skip -= m.length; if (this.skip % 6400 < 128) this.port.postMessage({ t: 'at', frames: 0 }); return true; }
    }
    const size = m ? m.length : ref[0] ? ref[0].length : 128;
    const n = Math.min(size, this.mic.length - this.fill);
    for (let i = 0; i < n; i++) {
      this.mic[this.fill + i] = m ? m[i] : 0;
      let v = 0;
      for (let c = 0; c < ref.length; c++) v += ref[c][i];
      this.ref[this.fill + i] = ref.length ? v / ref.length : 0;
    }
    this.fill += n;
    if (this.fill === this.mic.length) {
      this.over = true;
      this.port.postMessage({ t: 'done', mic: this.mic, ref: this.ref }, [this.mic.buffer, this.ref.buffer]);
      return false;
    }
    if (this.fill - this.told > sampleRate / 10) { this.told = this.fill; this.port.postMessage({ t: 'at', frames: this.fill }); }
    return true;
  }
});
