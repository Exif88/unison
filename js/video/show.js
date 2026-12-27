// Puts pictures on the screen at their time.
//
// This runs on the page, not in the worker that prepares the pictures: what the page draws in an animation frame is on
// the screen exactly one refresh later, every time. What a worker draws on its canvas takes one refresh or two, decided
// by chance when it starts (measured: dev/lab/cinema-screen.mjs), and that would be 17 ms nobody can account for.
import { origin } from '../time.js';
export class PictureShow {
  #ctx; #raf = 0; #queue = []; #times = []; #last = 0; #cos = 0; #sin = 0; #phase = 0; #seen = null;
  el = document.createElement('canvas');
  shown = 0;
  skipped = 0;
  /** ms from the stamp of a picture to the moment it should be on the screen. */
  shift = 0;

  constructor() {
    this.#ctx = this.el.getContext('bitmaprenderer', { alpha: false });
    this.#raf = requestAnimationFrame(this.#tick);
  }

  /** The bitmap is ours from here on. */
  put(bitmap, t) { this.#queue.push({ bitmap, t }); }

  #tick = ts => {
    this.#raf = requestAnimationFrame(this.#tick);
    if (this.#last) this.#times.push(ts - this.#last);
    this.#last = ts;
    if (this.#times.length > 9) this.#times.shift();
    const beat = [...this.#times].sort((a, b) => a - b)[this.#times.length >> 1] || 1000 / 60;
    let due = origin + ts + beat - this.shift;
    due += this.#slack(due, beat);
    let n = 0;
    while (n < this.#queue.length && this.#queue[n].t <= due) n++;
    if (!n) return;
    const gone = this.#queue.splice(0, n);
    const { bitmap } = gone.pop();
    for (const p of gone) p.bitmap.close();
    this.skipped += n - 1;
    this.shown++;
    const { width, height } = bitmap;
    if (this.el.width !== width || this.el.height !== height) Object.assign(this.el, { width, height });
    this.#ctx.transferFromImageBitmap(bitmap);
  };

  // A picture can only appear when the screen refreshes, so each one is shown at the refresh nearest to its time. The
  // pictures of a film come at a steady place between two refreshes; when that place happens to be right in the middle,
  // a hair decides, and the film would stutter. So the limit sits opposite to where pictures usually fall, and it only
  // changes sides when that is clearly better.
  #slack(due, beat) {
    const t = this.#queue[0]?.t;
    if (t !== undefined && t !== this.#seen) {
      this.#seen = t;
      const a = 2 * Math.PI * (t - due) / beat;
      this.#cos += (Math.cos(a) - this.#cos) * 0.05;
      this.#sin += (Math.sin(a) - this.#sin) * 0.05;
    }
    if (Math.hypot(this.#cos, this.#sin) < 0.5) return beat / 2; // no steady place
    let phase = Math.atan2(this.#sin, this.#cos) / (2 * Math.PI); // -0.5..0.5 of a refresh
    phase += Math.round(this.#phase - phase);
    if (Math.abs(phase) > 0.65) phase -= Math.sign(phase);
    this.#phase = phase;
    return (phase + 0.5) * beat;
  }

  clear() { for (const p of this.#queue.splice(0)) p.bitmap.close(); }

  close() {
    cancelAnimationFrame(this.#raf);
    this.clear();
    this.#ctx.transferFromImageBitmap(null);
  }
}
