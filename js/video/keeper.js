// Holds the captured pictures back and hands each one out shortly before its time. All the work with whole pictures is
// here, so that it can run in a worker; the page only shows what it is given (show.js).
import { createRing, storedSize } from './ring.js';
import { now } from '../time.js';

const AHEAD = 60;       // ms before its time a picture is handed over: a few refreshes, whatever the page is doing
const PACE = 1000 / 30; // a tab is captured with at most 30 pictures a second (js/audio/source.js)
const LOOK_EVERY = 500;
const REPORT_EVERY = 500;

export class PictureKeeper {
  #ring; #hand; #timer = 0; #reports = 0; #came = 0; #looked = -LOOK_EVERY; #blackSince = 0; #resting = false;
  /** ms from the stamp of a picture to the moment it should be on the screen. */
  shift = 0;

  /** hand(bitmap, t) gets each picture, report({ came, held, bytes, blackMs }) comes twice a second. */
  constructor(hand, report) {
    this.#ring = createRing(new OffscreenCanvas(16, 16));
    this.#hand = hand;
    this.#reports = setInterval(() => report({ came: this.#came, held: this.#ring.length, bytes: this.#ring.bytes,
      blackMs: this.#blackSince ? performance.now() - this.#blackSince : 0 }), REPORT_EVERY);
  }

  /** While the page is hidden nothing is copied; the pictures are only taken and given back. */
  set resting(yes) {
    this.#resting = yes;
    if (yes) this.#ring.clear();
  }

  /** Copies the picture, so it can be given back right after. t = its stamp, host ms. */
  add(image, w, h, t) {
    if (this.#resting) return;
    const pictures = Math.max(this.shift / PACE + 4, this.#ring.length);
    this.#ring.push(image, ...storedSize(w, h, pictures, this.#ring.bytesPerPixel), t);
    this.#came++;
    const at = performance.now();
    if (at - this.#looked >= LOOK_EVERY) {
      this.#looked = at;
      this.#blackSince = this.#ring.isBlack(w, h) ? this.#blackSince || at : 0;
    }
    this.#handOver();
  }

  #handOver = () => {
    clearTimeout(this.#timer);
    const due = now() - this.shift;
    this.#ring.take(due + AHEAD, due - 2 * PACE, this.#hand);
    const { next } = this.#ring;
    // Pictures drive this by coming in. When a film is paused none come, and the last ones still have to go out.
    if (next !== null) this.#timer = setTimeout(this.#handOver, Math.max(5, next - due - AHEAD));
  };

  close() {
    clearTimeout(this.#timer);
    clearInterval(this.#reports);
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
