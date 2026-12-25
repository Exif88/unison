// Shows pictures a fixed time after they came in, on a canvas. Runs in the worker, or on the page where that is missing.
import { createRing, storedSize } from './ring.js';
import { now } from '../time.js';

const PACE = 1000 / 30; // a tab is captured with at most 30 pictures a second (js/audio/source.js)
const LOOK_EVERY = 500;
const REPORT_EVERY = 500;

export class DelayedPicture {
  #ring; #report; #raf = 0; #times = []; #last = 0; #cos = 0; #sin = 0; #phase = 0;
  #looked = 0; #reported = 0; #blackSince = 0; #size = [0, 0];
  #count = { came: 0, shown: 0, skipped: 0 };
  /** ms from the stamp of a picture to the moment it should be on the screen. */
  shift = 0;

  constructor(canvas, report) {
    this.#ring = createRing(canvas);
    this.#report = report;
    this.#raf = requestAnimationFrame(this.#tick);
  }

  /** While the page is hidden nothing is copied or drawn; the pictures are only taken and given back. */
  set resting(yes) {
    this.#resting = yes;
    if (yes) this.#ring.clear();
  }
  #resting = false;

  add(image, w, h, t) {
    if (this.#resting) return;
    this.#size = storedSize(w, h, Math.max(this.shift / PACE + 4, this.#ring.length), this.#ring.bytesPerPixel);
    this.#ring.push(image, ...this.#size, t);
    this.#count.came++;
    const at = performance.now();
    if (at - this.#looked < LOOK_EVERY) return;
    this.#looked = at;
    this.#blackSince = this.#ring.isBlack(w, h) ? this.#blackSince || at : 0;
  }

  #tick = ts => {
    this.#raf = requestAnimationFrame(this.#tick);
    if (this.#last) this.#times.push(ts - this.#last);
    this.#last = ts;
    if (this.#times.length > 9) this.#times.shift();
    const beat = [...this.#times].sort((a, b) => a - b)[this.#times.length >> 1] || 1000 / 60;
    // What is drawn now is on the screen one refresh after this frame's own time (measured: dev/lab/cinema-screen.mjs).
    const due = performance.timeOrigin + ts + beat - this.shift;
    const n = this.#ring.show(due + this.#slack(due, beat));
    if (n) { this.#count.shown++; this.#count.skipped += n - 1; }
    const at = performance.now();
    if (at - this.#reported < REPORT_EVERY) return;
    this.#reported = at;
    const [width, height] = this.#size;
    this.#report({ ...this.#count, width, height, held: this.#ring.length, bytes: this.#ring.bytes,
      blackMs: this.#blackSince ? at - this.#blackSince : 0 });
  };

  // A picture can only appear when the screen refreshes, so each one is shown at the refresh nearest to its time. The
  // pictures of a film come at a steady place between two refreshes; when that place happens to be right in the middle,
  // a hair decides, and the film would stutter. So the limit sits opposite to where pictures usually fall, and it only
  // changes sides when that is clearly better.
  #slack(due, beat) {
    const t = this.#ring.next; // not the newest: over a long delay the small error in `beat` would add up
    if (t !== null && t !== this.#seen) {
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
  #seen = null;

  close() {
    cancelAnimationFrame(this.#raf);
    this.#ring.close();
  }
}

// Chrome stamps the pictures of a captured tab with the time they are due on that tab's screen, but counted from a zero
// a page cannot know. The quickest arrival gives it away: a picture is here a fixed time after it was made, and never
// sooner. The result is host ms.
export class ArrivalClock {
  #zero = Infinity;
  at(stamp, arrival = now()) {
    const zero = arrival - stamp;
    // Another source with another zero: start over.
    if (Math.abs(zero - this.#zero) > 1000) this.#zero = zero;
    this.#zero = Math.min(this.#zero, zero);
    return stamp + this.#zero;
  }
}
