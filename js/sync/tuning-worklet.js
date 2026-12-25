// Hands the microphone's samples to the page in blocks, each with the context frame at which it ended.
//
// Chrome puts one or more quanta of pure zeros into the stream when the microphone is a moment late, and delivers the
// late samples afterwards: from then on everything arrives later than before. Left in, such a gap would move every
// device heard after it by 2.7 ms or more. A real microphone never gives exact zeros, so a short run of them that cuts
// straight into the sound is not part of the recording and is left out; the samples before and after belong together.
const BLOCK = 1024;
const GAP = 16; // quanta (43 ms); a longer run is real silence

registerProcessor('unison-mic', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.free = [new Float32Array(BLOCK), new Float32Array(BLOCK), new Float32Array(BLOCK)];
    this.block = this.free.pop();
    this.fill = 0;
    this.zeros = 0;
    this.last = 0;       // the newest sample kept; 0 until the microphone gives its first sound
    this.begun = false;
    this.over = false;
    this.port.onmessage = ({ data }) => { if (data) this.free.push(data); else this.over = true; };
  }

  put(v) {
    this.block[this.fill++] = v;
    if (this.fill < BLOCK) return;
    this.port.postMessage({ frame: currentFrame, samples: this.block }, [this.block.buffer]);
    this.block = this.free.pop() || new Float32Array(BLOCK);
    this.fill = 0;
  }

  process([input]) {
    if (this.over) return false;
    const x = input[0];
    let quiet = true;
    if (x) for (let i = 0; i < x.length; i++) if (x[i] !== 0) { quiet = false; break; }
    if (quiet) {
      if (this.begun) this.zeros++;
      // Real silence after all: write it down, and from now on as it comes.
      if (this.zeros > GAP) while (this.zeros > 0) { this.zeros--; for (let i = 0; i < 128; i++) this.put(0); this.last = 0; }
      return true;
    }
    if (this.zeros > 0) {
      if (this.last === 0 || x[0] === 0) for (let i = 0; i < this.zeros * 128; i++) this.put(0);
      this.zeros = 0;
    }
    this.begun = true;
    for (let i = 0; i < x.length; i++) this.put(x[i]);
    this.last = x[x.length - 1];
    return true;
  }
});
