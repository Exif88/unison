// The outgoing sound, to look at. It hangs directly on the source, not on this device's player: the host may be muted, and
// then the page still has to show that sound is on its way. Held back by the room's delay, so the lights move together
// with what comes out of the speakers. Costs nothing on the page's side until somebody looks.
const SIZE = 4096;       // samples the analyser keeps: fine enough to tell bass notes apart
const WINDOW = 1024;     // of them, the newest, for the loudness: about 20 ms
const FLOOR = -82, TOP = -20; // dB, from "nothing" to "full height"
const LOW_HZ = 45, HIGH_HZ = 14_000;
const FRESH_MS = 8;      // several views ask in the same frame

export class Listener {
  #ctx; #delay; #analyser; #input = null;
  #wave = new Float32Array(SIZE); #bins; #level = { rms: 0, peak: 0, low: 0 }; #levelAt = -1; #binsAt = -1;

  constructor(ctx) {
    this.#ctx = ctx;
    this.#delay = new DelayNode(ctx, { maxDelayTime: 2.5 });
    this.#analyser = new AnalyserNode(ctx, { fftSize: SIZE, smoothingTimeConstant: 0.55 });
    this.#bins = new Float32Array(this.#analyser.frequencyBinCount);
    this.#delay.connect(this.#analyser);
  }

  setInput(node) {
    if (this.#input) { try { this.#input.disconnect(this.#delay); } catch {} } // it may have taken itself apart already
    this.#input = node || null;
    node?.connect(this.#delay);
  }

  set delay(ms) { this.#delay.delayTime.value = Math.min(2.5, ms / 1000); }

  levels() {
    const t = performance.now();
    if (t - this.#levelAt < FRESH_MS) return this.#level;
    this.#levelAt = t;
    this.#analyser.getFloatTimeDomainData(this.#wave);
    const k = 1 - Math.exp(-2 * Math.PI * 150 / this.#ctx.sampleRate); // the bass, as the player measures it
    let one = 0, two = 0, sum = 0, low = 0, peak = 0;
    for (let i = SIZE - 2 * WINDOW; i < SIZE; i++) {
      const v = this.#wave[i];
      one += (v - one) * k;
      two += (one - two) * k;
      if (i < SIZE - WINDOW) continue; // only to get the filter going
      sum += v * v;
      low += two * two;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    this.#level = { rms: Math.sqrt(sum / WINDOW), peak, low: Math.min(1, 2.5 * Math.sqrt(low / WINDOW)) };
    return this.#level;
  }

  // Fills `out` with the strength of as many bands, 0..1, from bass to treble in equal musical steps.
  bands(out) {
    const t = performance.now();
    if (t - this.#binsAt >= FRESH_MS) { this.#binsAt = t; this.#analyser.getFloatFrequencyData(this.#bins); }
    const bins = this.#bins, hz = this.#ctx.sampleRate / SIZE, ratio = (HIGH_HZ / LOW_HZ) ** (1 / out.length);
    for (let i = 0, from = LOW_HZ / hz; i < out.length; i++) {
      const to = from * ratio;
      let db = -Infinity;
      if (to - from < 1) { // narrower than a bin: read between the two neighbours, or bass bars would move in pairs
        const at = (from + to) / 2, a = Math.floor(at);
        db = bins[a] + (bins[a + 1] - bins[a]) * (at - a);
      } else for (let b = Math.floor(from); b < to && b < bins.length; b++) db = Math.max(db, bins[b]);
      // Music has less and less strength towards the treble; without this the right half would hardly move.
      const v = (db + 14 * i / out.length - FLOOR) / (TOP - FLOOR);
      out[i] = v > 0 ? Math.min(1, v) : 0; // also when it is -Infinity or not a number: silence
      from = to;
    }
    return out;
  }
}
