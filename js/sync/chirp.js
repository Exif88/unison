// The test sound, and how to find it in a recording.
//
// A bird-like sweep, 160 ms, 1 to 8 kHz: below, phones have no sound to give; above, Bluetooth and cheap speakers do
// not. Logarithmic, so it spends less time in the shrill part and more where speakers are strong; in simulated loud rooms
// it was heard more often than a linear one, and 160 ms more often than 90 or 120.
import { RATE } from '../config.js';

export const CHIRP_MS = 160;
const LOW = 1000, HIGH = 8000;
const FADE = 0.3;    // of the length, at each end: no click, and a cleaner pulse
const LEVEL = 0.5;

// All sizes below are against the usual size (rms) of the noise in the envelope, or against the highest peak.
const SURE = 10;     // the highest peak must stand out this much. High on purpose: then a direct sound 2.5 times weaker
                     // than its reflection would have shown too, and a lone reflection is not taken for the direct way
const VISIBLE = 4;   // an earlier, weaker arrival counts from here on...
const CALM = 3.5;    // ...if it also stands out from the 40 ms right before it (somebody talks, a cymbal rings) and
                     // from the last 8 of them (a neighbour's sweep in the other direction swells, it does not start)
const DOUBT = 0.4;   // one this strong against the highest peak that does not stand out from what is right before it may be
                     // the direct way all the same: then nobody can say, and the answer is "not heard"
const BACK_MS = 40;  // how much longer than the direct way a louder reflection may take: 14 m
const WEAK = 0.15;   // a direct sound this weak against the reflection still counts...
const NEAR_MS = 2;   // ...but closer to it than this,
const NEAR_WEAK = 0.3; // only from here on: the foot of the pulse itself reaches that far
const ALONE_MS = 0.35; // an arrival is the highest point this far around
const LEAK = 10;     // a sweep in the other direction that overlaps and is this much stronger: what is left of it in this
                     // filter (about a twentieth) could be all there is

const made = new Map();

// 'up' and 'down' are the same sweep in opposite directions. Each is nearly silent to the other's filter.
export function chirp(kind, rate = RATE) {
  const key = kind + rate;
  if (made.has(key)) return made.get(key);
  const T = CHIRP_MS / 1000;
  const k = Math.log(HIGH / LOW);
  const out = new Float32Array(Math.round(T * rate));
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const u = (kind === 'up' ? t : T - t) / T;
    const edge = Math.min(1, t / T / FADE, (1 - t / T) / FADE);
    out[i] = LEVEL * Math.sin(2 * Math.PI * LOW * T / k * (Math.exp(u * k) - 1)) * (0.5 - 0.5 * Math.cos(Math.PI * edge));
  }
  made.set(key, out);
  return out;
}

const waves = new Map();

// In place; the length is a power of two. sign -1 forward, +1 back (not scaled).
export function fft(re, im, sign = -1) {
  const n = re.length;
  let w = waves.get(n);
  if (!w) {
    w = { cos: new Float64Array(n / 2), sin: new Float64Array(n / 2) };
    for (let i = 0; i < n / 2; i++) { w.cos[i] = Math.cos(2 * Math.PI * i / n); w.sin[i] = Math.sin(2 * Math.PI * i / n); }
    waves.set(n, w);
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let a = i, k = 0; a < i + half; a++, k += step) {
        const b = a + half, c = w.cos[k], s = sign * w.sin[k];
        const x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y;
        re[a] += x; im[a] += y;
      }
    }
  }
}

function transform(x, n = 2 ** Math.ceil(Math.log2(x.length))) {
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(x);
  fft(re, im);
  return { re, im, n };
}

const templates = new Map();
function template(kind, rate, n) {
  const key = [kind, rate, n].join();
  if (!templates.has(key)) templates.set(key, transform(chirp(kind, rate), n));
  return templates.get(key);
}

// The matched filter: squeezes the sweep into one sharp pulse. Returns its envelope, one value per possible start.
//
// Every frequency is first divided by how loud the recording is around it. The best filter against noise alone would
// divide by the square of that; this one keeps the pulse sharp whatever a speaker does to the sweep, which is worth more
// here: in a quiet room it cut the errors from 0.25 to 0.04 ms, and in a loud one it heard as much.
function squeeze(x, rate, kind) {
  const { re, im, n } = transform(x);
  const s = template(kind, rate, n);
  const hz = rate / n, half = n / 2;
  const sum = new Float64Array(half + 1);
  for (let i = 0; i < half; i++) sum[i + 1] = sum[i] + re[i] * re[i] + im[i] * im[i];
  const around = Math.round(600 / hz);
  const first = Math.floor(LOW * 0.8 / hz), last = Math.min(half - 1, Math.ceil(HIGH * 1.15 / hz));
  for (let i = 0; i < n; i++) {
    if (i < first || i > last) { re[i] = im[i] = 0; continue; }
    const a = Math.max(0, i - around), b = Math.min(half, i + around + 1);
    const g = 1 / Math.sqrt((sum[b] - sum[a]) / (b - a) || Infinity);
    const xr = re[i], xi = im[i];
    re[i] = (xr * s.re[i] + xi * s.im[i]) * g;
    im[i] = (xi * s.re[i] - xr * s.im[i]) * g;
  }
  fft(re, im, 1); // only positive frequencies are left, so the size of the result is the envelope
  const e = new Float64Array(x.length);
  for (let i = 0; i < e.length; i++) e[i] = Math.hypot(re[i], im[i]);
  return e;
}

// The usual size (rms) of the noise in a part of an envelope. From the median, so a pulse in it does not count.
function noiseIn(e, from, to) {
  const part = e.slice(Math.max(0, Math.round(from)), Math.max(1, Math.round(to))).sort();
  return part[part.length >> 1] / 0.83;
}

function max(e, from, to) {
  let m = 0;
  for (let i = Math.max(0, Math.round(from)); i < to && i < e.length; i++) if (e[i] > m) m = e[i];
  return m;
}

// Where in x does the sweep start (in samples, with fraction)? Only starts between from and to are looked at; it
// helps to have 50 ms before from and 250 after to. Null when it cannot be told from noise. snr: how far it stands out.
export function findChirp(x, rate, kind, { from = 0, to = x.length } = {}) {
  const e = squeeze(x, rate, kind);
  const ms = rate / 1000;
  from = Math.max(1, Math.floor(from));
  to = Math.min(e.length - 1, Math.ceil(to));
  const noise = noiseIn(e, from, to);
  let top = from;
  for (let i = from; i < to; i++) if (e[i] > e[top]) top = i;
  if (!(e[top] > SURE * noise)) return null;
  // Something far louder right after the window: the sweep itself, too late, and what is in the window is only its
  // distortion (the third harmonic of 'up' comes out 85 ms early).
  if (max(e, to, e.length) > 4 * e[top]) return null;

  const alone = i => {
    for (let j = Math.max(0, Math.round(i - ALONE_MS * ms)); j <= i + ALONE_MS * ms && j < e.length; j++) if (e[j] > e[i]) return false;
    return true;
  };
  // The first arrival that counts, not the highest: a reflection can be louder than the direct way.
  for (let i = Math.max(from, Math.round(top - BACK_MS * ms)); i <= top; i++) {
    if (e[i] < VISIBLE * noise || e[i] < (top - i < NEAR_MS * ms ? NEAR_WEAK : WEAK) * e[top]) continue;
    if (e[i] < e[i - 1] || e[i] < e[i + 1] || !alone(i)) continue;
    if ([40, 8].some(t => e[i] < CALM * noiseIn(e, i - t * ms, i - 1.5 * ms))) {
      if (e[i] > DOUBT * e[top]) return null;
      continue;
    }
    if (max(squeeze(x, rate, kind === 'up' ? 'down' : 'up'), i - CHIRP_MS * ms, i + CHIRP_MS * ms) > LEAK * e[i]) return null;
    // Between the samples: the top of the parabola through three points of the logarithm.
    const l = Math.log(e[i - 1]), c = Math.log(e[i]), r = Math.log(e[i + 1]);
    const bend = l - 2 * c + r;
    return { at: i + (bend ? 0.5 * (l - r) / bend : 0), snr: e[i] / noise };
  }
  return null;
}

// How loud a recording is where the sweep would be (rms, 1 = full scale).
export function bandLevel(x, rate) {
  const { re, im, n } = transform(x);
  let s = 0;
  for (let i = Math.floor(LOW * n / rate); i < Math.min(n / 2, HIGH * n / rate); i++) s += re[i] * re[i] + im[i] * im[i];
  return Math.sqrt(2 * s / n / x.length);
}
