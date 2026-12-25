// Cuts what comes in into 10 ms stereo frames and hands each one to the page, together with its place on the context's
// own sample count. It reports every 10 ms even when nothing is connected: that steady beat is what the encoder reads
// the clock from, and what drives it while the page sits in a background tab.
//
// to the page:   { end, epoch, data, sum, peak }   end = sample count just after the frame; data = left, then right
// from the page: { epoch } a new input (0 = none)  |  ArrayBuffer, a frame it is done with
const FRAME = 480;

registerProcessor('unison-capture', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.epoch = 0;
    this.filled = 0;
    this.sum = 0;
    this.peak = 0;
    this.spare = [];
    this.frame = new Float32Array(FRAME * 2);
    this.port.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer) { this.spare.push(new Float32Array(data)); return; }
      this.epoch = data.epoch;
      this.filled = 0;
      this.sum = this.peak = 0;
    };
  }

  process([input]) {
    // Not connected, or connected to something that is resting right now: silence, and the timeline runs on.
    const left = input[0], right = input[1] || left;
    const size = left ? left.length : 128;
    for (let i = 0; i < size; i++) {
      const l = left ? left[i] : 0, r = right ? right[i] : 0;
      this.frame[this.filled] = l;
      this.frame[FRAME + this.filled] = r;
      this.sum += l * l + r * r;
      const p = Math.max(Math.abs(l), Math.abs(r));
      if (p > this.peak) this.peak = p;
      if (++this.filled === FRAME) this.hand(currentFrame + i + 1);
    }
    return true;
  }

  hand(end) {
    if (this.epoch) {
      const data = this.frame.buffer;
      this.port.postMessage({ end, epoch: this.epoch, data, sum: this.sum, peak: this.peak }, [data]);
      this.frame = this.spare.pop() || new Float32Array(FRAME * 2);
    } else {
      this.port.postMessage({ end, epoch: 0 });
    }
    this.filled = 0;
    this.sum = this.peak = 0;
  }
});
