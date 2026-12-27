// Plays what link-source.js has decoded from an endless stream, one piece after the other. The pieces come at the pace of
// the network and leave at the pace of the sound card, so some seconds lie here. Runs it dry, it fades out and collects a
// new supply before it goes on: one longer pause is better than ten short ones.
//
// Messages in:   { l, r, joint }  Float32Array at the context's rate. joint = it does not continue the one before
//                { t: 'clear' }    { t: 'last' } nothing comes after this
// Message out:   { queued, playing, over } about four times a second, frames
const FIRST = 1;                 // s collected before the first sound: stations send a few seconds at once
const AGAIN = 2.5;               // … and after running dry
const FADE = 0.012;              // s

registerProcessor('unison-link', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pieces = [];
    this.at = 0;                 // frames into the first piece
    this.queued = 0;
    this.playing = false;
    this.need = FIRST * sampleRate;
    this.last = false;
    this.gain = 0;
    this.step = 1 / (FADE * sampleRate);
    this.clearing = false;
    this.quanta = 0;
    this.every = Math.round(sampleRate / 4 / 128);
    this.port.onmessage = ({ data }) => {
      if (data.l) { this.pieces.push(data); this.queued += data.l.length; }
      else if (data.t === 'last') this.last = true;
      else if (data.t === 'clear') this.clearing = true;
    };
  }

  process(_, [[L, R]]) {
    const n = L.length;
    if (this.clearing && !(this.playing && this.gain > 0)) this.clear();
    if (!this.playing && this.queued && (this.queued >= this.need || this.last)) this.playing = true;
    if (this.playing) {
      const { step } = this;
      for (let i = 0; i < n && this.queued; i++) {
        const p = this.pieces[0];
        // Down before the supply ends, not when it has ended.
        const ends = this.queued * step < 1 || (this.pieces[1]?.joint && (p.l.length - this.at) * step < 1);
        const goal = this.clearing || ends ? 0 : 1;
        this.gain = goal ? Math.min(1, this.gain + step) : Math.max(0, this.gain - step);
        L[i] = p.l[this.at] * this.gain;
        R[i] = p.r[this.at] * this.gain;
        this.queued--;
        if (++this.at === p.l.length) { this.pieces.shift(); this.at = 0; }
      }
      if (!this.queued) { this.playing = false; this.gain = 0; this.need = AGAIN * sampleRate; }
    }
    if (++this.quanta % this.every === 0) {
      this.port.postMessage({ queued: this.queued, playing: this.playing, over: this.last && !this.queued });
    }
    return true;
  }

  clear() {
    this.pieces = [];
    this.at = this.queued = 0;
    this.playing = this.clearing = this.last = false;
    this.gain = 0;
    this.need = FIRST * sampleRate;
  }
});
