// How many bits a second go into the sound. A thin way up (a phone on mobile data) must not tear it: fewer bits in time.
export const NEAR = 160_000;
export const FAR = 96_000;    // mobile data costs money, and uplinks are thin
const LEAST = 40_000;         // Opus still sounds like music

const DOWN = 0.65, UP = 1.25;
const CROWDED_MS = 40;        // so much sound waiting for the way up, twice in a row: it is getting too much
const SETTLE_MS = 1500;       // after a step down, before the next one: what waited has to drain first
const CALM_MS = [15_000, 30_000, 60_000, 180_000]; // without trouble before it dares more; longer each time that was wrong

export class Rate {
  #cap = NEAR; #bits = NEAR; #dropped = 0; #crowded = 0; #downAt = -Infinity; #calmSince = 0; #raisedAt = -Infinity; #wrong = 0;

  get bits() { return Math.min(this.#cap, this.#bits); }
  set cap(bits) { this.#cap = bits; }

  // A new source: the way is the same, but count the drops from here.
  begin(dropped) { this.#dropped = dropped; this.#crowded = 0; }

  // Several times a second while this device sends. dropped = so far, waitingMs = right now. Returns the bits to use.
  look({ dropped, waitingMs }, t) {
    const lost = Math.max(0, dropped - this.#dropped);
    this.#dropped = dropped;
    this.#crowded = waitingMs > CROWDED_MS ? this.#crowded + 1 : 0;
    if (lost || this.#crowded > 1) {
      this.#calmSince = t;
      if (t - this.#downAt > SETTLE_MS) {
        if (t - this.#raisedAt < 10_000) this.#wrong = Math.min(CALM_MS.length - 1, this.#wrong + 1);
        this.#bits = Math.max(LEAST, Math.round(this.bits * DOWN));
        this.#downAt = t;
      }
    } else {
      this.#calmSince ||= t;
      if (this.#bits < this.#cap && t - this.#calmSince > CALM_MS[this.#wrong]) {
        this.#bits = Math.min(this.#cap, Math.round(this.#bits * UP));
        this.#raisedAt = this.#calmSince = t;
      }
    }
    return this.bits;
  }
}
