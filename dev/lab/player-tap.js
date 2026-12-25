// Sits behind a player and hands everything it hears to the page, with the context frame it was heard at.
const SIZE = 4096;
registerProcessor('tap', class extends AudioWorkletProcessor {
  constructor() { super(); this.next = 0; this.at = -1; this.fresh(0); }

  fresh(at) { this.at = at; this.l = new Float32Array(SIZE); this.r = new Float32Array(SIZE); this.holes = []; }

  process([input]) {
    // Chrome repeats a frame number now and then (see player-holes.html), and leaves some out when a context starts.
    const frame = Math.max(currentFrame, this.next);
    if (this.next && frame !== this.next) this.holes.push(frame);
    this.next = frame + 128;
    const block = Math.floor(frame / SIZE) * SIZE, n = frame - block;
    if (block !== this.at) {
      this.port.postMessage({ at: this.at, l: this.l, r: this.r, holes: this.holes }, [this.l.buffer, this.r.buffer]);
      this.fresh(block);
    }
    if (input[0]) { this.l.set(input[0], n); this.r.set(input[1] || input[0], n); }
    return true;
  }
});
