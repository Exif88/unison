// Turns a stream of stereo sound from one sample rate into another without a seam between the pieces. Most stations send
// 44.1 kHz, most sound cards run at 48. A windowed sinc like in the player: its error lies below what a stream itself loses.
const PHASES = 256;

function kernel(ratio) {
  const taps = 4 * Math.ceil(8 / ratio), cut = 0.94 * ratio, beta = 7.5;
  const bessel = x => { let s = 1, t = 1; for (let k = 1; k < 30; k++) { t *= (x / (2 * k)) ** 2; s += t; } return s; };
  const table = new Float32Array((PHASES + 1) * taps);
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0;
    for (let t = 0; t < taps; t++) {
      const x = t - (taps / 2 - 1) - p / PHASES;
      const w = Math.abs(x) >= taps / 2 ? 0 : bessel(beta * Math.sqrt(1 - (2 * x / taps) ** 2));
      const v = w * (x ? Math.sin(Math.PI * cut * x) / (Math.PI * x) : cut);
      table[p * taps + t] = v;
      sum += v;
    }
    for (let t = 0; t < taps; t++) table[p * taps + t] /= sum;
  }
  return { taps, table };
}

export class Resampler {
  #step; #taps; #table; #l; #r; #at;

  constructor(from, to) {
    this.from = from;
    this.#step = from / to;
    if (from === to) return;
    ({ taps: this.#taps, table: this.#table } = kernel(Math.min(1, to / from)));
    this.#at = this.#taps / 2 - 1; // where in the pieces kept the next sample lies
    this.#l = new Float32Array(this.#at);
    this.#r = new Float32Array(this.#at);
  }

  push(l, r) {
    if (this.#step === 1) return [l.slice(), r.slice()]; // the caller gives them away
    const join = (a, b) => { const c = new Float32Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; };
    const L = join(this.#l, l), R = join(this.#r, r), taps = this.#taps, half = taps / 2, table = this.#table;
    const count = Math.max(0, Math.ceil((L.length - half - this.#at) / this.#step));
    const ol = new Float32Array(count), or = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const x = this.#at + i * this.#step, k = Math.floor(x), phase = (x - k) * PHASES, row = Math.floor(phase), f = phase - row;
      const a = row * taps, b = a + taps, first = k - (half - 1);
      let sl = 0, sr = 0;
      for (let t = 0; t < taps; t++) {
        const c = table[a + t] + f * (table[b + t] - table[a + t]);
        sl += c * L[first + t];
        sr += c * R[first + t];
      }
      ol[i] = sl;
      or[i] = sr;
    }
    const at = this.#at + count * this.#step, keep = Math.min(L.length, Math.floor(at) - (half - 1));
    this.#l = L.slice(keep);
    this.#r = R.slice(keep);
    this.#at = at - keep;
    return [ol, or];
  }
}
