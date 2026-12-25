// A living room in numbers: speakers, walls, people talking, music next door, and a microphone. Used by the tuning tests.
import { fft } from '../../js/sync/chirp.js';
import { Recording, conduct } from '../../js/sync/tuning.js';

export const SIM = 48000;

export function random(seed) { // mulberry32
  let a = seed >>> 0;
  const next = () => {
    a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  next.range = (a0, b) => a0 + (b - a0) * next();
  next.gauss = () => Math.sqrt(-2 * Math.log(next() || 1e-12)) * Math.cos(2 * Math.PI * next());
  return next;
}

export const db = v => 10 ** (v / 20);
export function rms(x, a = 0, b = x.length) {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, b - a));
}

// ---- filters -----------------------------------------------------------------------------------------------------

export function biquad(x, type, f, q = 0.707, gainDb = 0, rate = SIM) {
  const w = 2 * Math.PI * f / rate, c = Math.cos(w), al = Math.sin(w) / (2 * q), A = 10 ** (gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'high') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'low') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'band') { b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; }
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

// What small speakers do to a sound: no bass, a bump or two, a roll-off, and distortion when they are loud.
export const SPEAKERS = {
  phone: x => biquad(biquad(biquad(biquad(drive(x, 1.6), 'high', 650, 0.9), 'high', 500), 'peak', 2600, 2, 7), 'low', 11000),
  cheap: x => biquad(biquad(biquad(biquad(drive(x, 3), 'high', 900, 1.2), 'peak', 1700, 3, 9), 'peak', 4300, 4, -10), 'low', 6500),
  laptop: x => biquad(biquad(biquad(drive(x, 1.2), 'high', 300), 'peak', 5200, 2, 5), 'low', 15000),
  bluetooth: x => biquad(biquad(biquad(drive(x, 1.1), 'high', 90), 'peak', 3200, 3, -6), 'low', 14000),
};
const drive = (x, d) => Float64Array.from(x, v => Math.tanh(v * d) / d);

// ---- room --------------------------------------------------------------------------------------------------------

const TAPS = 24;
function sinc(d) { return Math.abs(d) < 1e-9 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d); }
const taper = d => Math.abs(d) >= TAPS ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * d / TAPS);

function addTap(ir, at, gain) {
  for (let i = Math.max(0, Math.ceil(at - TAPS)); i <= Math.min(ir.length - 1, Math.floor(at + TAPS)); i++) ir[i] += gain * sinc(i - at) * taper(i - at);
}

// The direct way sits at LEAD samples. `loud` = one reflection that is louder than the direct sound (the phone lies
// behind a cushion, the wall does not).
export const LEAD = 64;
export function makeRoom(rnd, { rt60 = 0.4, early = 6, loud = 0, tail = 0.25 } = {}) {
  const ir = new Float64Array(Math.round((rt60 * 0.8 + 0.05) * SIM));
  addTap(ir, LEAD, 1);
  for (let i = 0; i < early; i++) {
    const ms = rnd.range(0.7, 28);
    addTap(ir, LEAD + ms * SIM / 1000, (rnd() < 0.5 ? -1 : 1) * rnd.range(0.2, 0.75) * Math.exp(-ms / 30));
  }
  if (loud) addTap(ir, LEAD + rnd.range(1, 14) * SIM / 1000, loud * (rnd() < 0.5 ? -1 : 1));
  // The diffuse rest: noise that dies away. tail = its energy against the direct sound.
  const from = LEAD + Math.round(0.006 * SIM);
  const k = Math.log(1000) / (rt60 * SIM);
  const noise = new Float64Array(ir.length);
  let e = 0;
  for (let i = from; i < ir.length; i++) { noise[i] = rnd.gauss() * Math.exp(-k * (i - from)) * Math.min(1, (i - from) / (0.008 * SIM)); }
  const soft = biquad(noise, 'low', 5000);
  for (const v of soft) e += v * v;
  const g = Math.sqrt(tail / (e || 1));
  for (let i = from; i < ir.length; i++) ir[i] += soft[i] * g;
  return ir;
}

export function convolve(a, b) {
  let n = 1;
  while (n < a.length + b.length) n <<= 1;
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(a); im.set(b);
  fft(re, im);
  // Two real spectra out of one complex transform, multiplied.
  const pr = new Float64Array(n), pi = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const j = (n - i) & (n - 1);
    const ar = (re[i] + re[j]) / 2, ai = (im[i] - im[j]) / 2, br = (im[i] + im[j]) / 2, bi = (re[j] - re[i]) / 2;
    pr[i] = ar * br - ai * bi; pi[i] = ar * bi + ai * br;
  }
  fft(pr, pi, 1);
  const out = new Float64Array(a.length + b.length);
  for (let i = 0; i < out.length; i++) out[i] = pr[i] / n;
  return out;
}

// Adds x (at xRate) to out (at outRate) so that x[0] lands at outAt (fractional samples of out).
export function mixAt(out, x, xRate, outRate, outAt, gain = 1) {
  const step = xRate / outRate;
  const cut = Math.min(1, 1 / step);
  const a = Math.max(0, Math.ceil(outAt - TAPS)), b = Math.min(out.length, Math.ceil(outAt + x.length / step + TAPS));
  for (let i = a; i < b; i++) {
    const p = (i - outAt) * step;
    let s = 0;
    for (let j = Math.max(0, Math.ceil(p - TAPS)), end = Math.min(x.length - 1, Math.floor(p + TAPS)); j <= end; j++) {
      s += x[j] * cut * sinc((j - p) * cut) * taper(j - p);
    }
    out[i] += s * gain;
  }
}

// ---- disturbance -------------------------------------------------------------------------------------------------

export const NOISES = {
  pink(rnd, n) {
    const out = new Float64Array(n);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < n; i++) {
      const w = rnd.gauss();
      b0 = 0.99765 * b0 + w * 0.0990460; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913;
      out[i] = b0 + b1 + b2 + w * 0.1848;
    }
    return out;
  },
  // Drums, hi-hats, chords with bright harmonics.
  music(rnd, n) {
    const out = new Float64Array(n);
    const beat = Math.round(SIM * 60 / rnd.range(90, 135) / 2);
    let chord = [];
    for (let at = -Math.floor(rnd() * beat), i = 0; at < n; at += beat, i++) {
      if (i % 4 === 0) chord = [0, 4, 7, 12, 19].map(s => 110 * 2 ** ((s + Math.floor(rnd() * 5)) / 12));
      const snare = i % 4 === 2, kick = i % 2 === 0 && !snare;
      let last = 0;
      for (let j = Math.max(0, -at); j < beat && at + j < n; j++) {
        const t = j / SIM;
        const w = rnd.gauss();
        let v = (w - last) * 0.10 * Math.exp(-t * 60);
        last = w;
        if (snare) v += w * 0.35 * Math.exp(-t * 22);
        if (kick) v += 0.9 * Math.sin(2 * Math.PI * (50 * t + 4 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 9);
        for (const f of chord) for (let h = 1; h <= 8; h++) v += 0.05 / h * Math.sin(2 * Math.PI * f * h * (t + i * beat / SIM)) * Math.exp(-t * 2);
        out[at + j] += v;
      }
    }
    return out;
  },
  // Syllables: a buzzing voice through moving formants, hissing consonants, pauses.
  speech(rnd, n) {
    const out = new Float64Array(n);
    let at = Math.floor(rnd() * 5000);
    while (at < n) {
      const len = Math.round(rnd.range(0.09, 0.28) * SIM);
      const hiss = rnd() < 0.4;
      const f0 = rnd.range(95, 230);
      const src = new Float64Array(len);
      let phase = 0;
      for (let i = 0; i < len; i++) {
        phase += f0 * (1 + 0.12 * Math.sin(i / len * 3)) / SIM;
        const env = Math.sin(Math.PI * i / len);
        if (phase >= 1) { phase -= 1; src[i] = hiss ? 0 : 6 * env; }
        if (hiss) src[i] = rnd.gauss() * 0.35 * env;
      }
      let y;
      if (hiss) y = biquad(src, 'band', rnd.range(3500, 7500), 1.2);
      else {
        y = new Float64Array(len);
        for (const [f, q, g] of [[rnd.range(300, 800), 6, 1], [rnd.range(900, 2300), 9, 0.7], [rnd.range(2300, 3400), 10, 0.45]]) {
          const b = biquad(src, 'band', f, q);
          for (let i = 0; i < len; i++) y[i] += b[i] * g;
        }
      }
      for (let i = 0; i < len && at + i < n; i++) out[at + i] += y[i];
      at += len + (rnd() < 0.2 ? Math.round(rnd.range(0.1, 0.5) * SIM) : 0);
    }
    return out;
  },
};

// ---- a whole run -------------------------------------------------------------------------------------------------

// Stands in for the microphone in conduct(), with time that runs as fast as the computer can: devices play into the
// room, the room is recorded block by block, and the blocks arrive a varying moment later, like real messages.
//   devices: [{ id, lateMs, gain, speaker, room, ppm, mute(turn) }]
export class SimRoom {
  constructor({ rnd, devices, noise = 'pink', noiseRms = 0.001, micRate = 48000, micPpm = 0, micDelay = 23, seconds = 30, jitter = 3 }) {
    Object.assign(this, { rnd, micPpm, micDelay, jitter });
    this.rate = micRate;
    this.t0 = 1.78e12;
    this.t = this.t0;
    this.now = () => this.t;
    this.real = micRate * (1 + micPpm * 1e-6); // samples per true second
    const bed = NOISES[noise](rnd, seconds * SIM);
    const g = noiseRms / rms(bed);
    this.air = new Float64Array(seconds * micRate);
    // The disturbance is a texture: whether it is read at 48 or 44.1 kHz does not matter.
    for (let i = 0; i < this.air.length; i++) this.air[i] = bed[i] * g + rnd.gauss() * 2e-4;
    this.recording = new Recording(micRate);
    this.turns = [];
    this.devices = devices.map(d => {
      const room = makeRoom(rnd, d.room);
      const wet = new Map();
      let turn = 0;
      return {
        id: d.id, name: d.id,
        play: (samples, at) => {
          const lateMs = d.lateMs + (d.ppm || 0) * 1e-6 * (at - this.t0);
          this.turns.push({ id: d.id, at, lateMs });
          if (d.mute?.(turn++)) return;
          if (!wet.has(samples)) wet.set(samples, convolve(d.speaker(samples), room));
          const where = (at + lateMs - this.t0) / 1000 * this.real - LEAD * this.rate / SIM;
          mixAt(this.air, wet.get(samples), SIM * (1 + (d.ppm || 0) * 1e-6), this.real, where, d.gain ?? 1);
        },
      };
    });
  }

  until() { return this.recording.until(); }
  read(a, b) { return this.recording.read(a, b); }

  // What the tuning should find for each device, up to one constant: its lateness in the middle of the run.
  truth() {
    const out = {};
    for (const { id } of this.devices) {
      const mine = this.turns.filter(t => t.id === id).slice(0, 2);
      out[id] = mine.reduce((s, t) => s + t.lateMs, 0) / mine.length;
    }
    return out;
  }

  async run(options = {}) {
    let over = false;
    const result = conduct({ mic: this, devices: this.devices, now: this.now, ...options });
    result.catch(() => {}).finally(() => { over = true; });
    for (let i = 0; !over && i + 1024 <= this.air.length; i += 1024) {
      const end = this.t0 + (i + 1024) / this.real * 1000 + this.micDelay;
      this.t = end + 0.1 + this.rnd() ** 4 * this.jitter;
      this.recording.add(Float32Array.from(this.air.subarray(i, i + 1024)), i + 1024, this.t);
      this.onblock?.();
      await null;
    }
    this.seconds = (this.t - this.t0) / 1000;
    if (!over) await new Promise(r => setImmediate(r));
    if (!over) throw new Error('the run did not end in time');
    return result;
  }
}
