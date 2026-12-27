// Finds, in a recording of a room, every moment at which a known piece of music arrives.
//
// The recording is the music, many times over: once for each speaker, each with its own delay, colour and echo, plus
// whatever else the room does. Comparing recording and music at every possible delay gives a peak where a speaker is, and
// also one wherever the music resembles itself: a beat later, a bar later, a wavelength later. So peaks are not counted.
// Instead the recording is rebuilt from as few delays as possible: take the strongest, work out what it explains
// (its echoes at every beat included), look at what is left, and so on. A peak that was only the music resembling itself is
// gone once its original is explained. Whoever cannot be told from another delay that would explain it as well is
// reported as unclear.
import { fft } from './chirp.js';

export const FROM = -150, TO = 2550; // ms, where a speaker is looked for
const LOW = 220, HIGH = 10_500;      // Hz: below, small speakers have nothing to give and rooms only hum
const EVEN = 90;                     // Hz to each side over which loudness is evened out
const LATER = 60;                    // ms after the latest speaker's first sound the recording begins to count
const CLOCKS = 220;                  // ppm two sound cards may be apart, with something to spare
const SEEN = 7;                      // a peak has to be this many times as high as the noise (rms) everywhere
const OUT = 4.5;                     // and later on this many times as high as what is around it
const FAINT = 0.05;                  // and at least this strong against the strongest
const BEFORE = 0.6, AFTER = 1.8;     // ms of sound taken along around a peak
const MAX_TAPS = 1800;
const MARGIN = 1200;                 // samples a comparison reaches further than needed, for its use at other places

const SURE = 60;     // how much better than any other delay a speaker's own must explain it, against the noise (a
                     // difference of squared heights in units of the noise)
const RIVAL = 0.9;   // ...and no other delay may come closer than this to its height
const STEADY = 20;   // and it must be there all the time (see steady)
const DOUBT = 15;    // below this, an arrival is only what the others left over
const REST = 0.35;   // something unexplained this strong against the strongest: somebody may be missing
const MINOR = 0.2;   // an arrival weaker than this against the strongest is not sure, and not worth a doubt either
const ALONG_MS = 45; // sound this shortly after an arrival belongs to it when another delay is tried for it
const NEAR_MS = 100; // what follows a speaker within this time may be a wall...
const WALL = 4;      // ...which sends back at most what a speaker so many metres away loses on the longer way
const SPEAKER = 1.5; // times as strong as any wall could be: a speaker
const ECHO = 0.45;   // and up to here it is taken for a wall without a word

// mic, ref: the same stretch of time, sample by sample. expect: how many devices should be heard, if that is known. The
// answer is described in check.js.
export const listen = job => examine(job).answer;

// The answer and how it came about, for the tools in dev/.
export function examine({ mic, ref, rate, expect = 0 }) {
  const loud = loudness(mic);
  const nothing = why => ({ answer: { parts: [], spreadMs: 0, clear: false, why, noise: loud }, found: [], ppm: 0 });
  const s = prepare(mic, ref, rate);
  if (!s) return nothing('silent');
  const room = rebuild(s);
  return room ? { ...judge(room, loud, expect), ppm: s.ppm, room } : nothing('unheard');
}

const loudness = x => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);

function prepare(mic, ref, rate) {
  const s = whiten(closeGaps(mic, ref), ref, rate);
  if (!s) return null;
  s.ppm = findClock(s);
  if (s.ppm) s.mic = stretch(s.mic, 1 + s.ppm * 1e-6);
  return s;
}

function rebuild(s) {
  const played = playing(s.mic, s.rate);
  const rough = new Rebuild(s, during(played, weights(s.mic, s.rate, { played, rough: true }), s.rate));
  rough.grow();
  if (!rough.taps.length) return null;
  // Now it is known what the noise is and when the last speaker comes in. Once more, with less say for the noisy moments
  // and pitches, and without the beginning, where some sound is from before the recording. (A song that repeats a bar to
  // the sample looks like a speaker one bar later. Cutting off a whole bar for that would take away the proof.)
  const first = peaks(rough).filter(p => p.height > 0.3);
  for (const p of first) weigh(p, rough);
  const latest = Math.max(0, ...first.filter(p => p.margin > DOUBT && p.steady > STEADY / 2).map(p => p.ms));
  const start = Math.min((latest + LATER) * s.rate / 1000, s.mic.length * 0.65);
  const noise = quieten({ ...s, mic: rough.rest }, rough.rest).mic;
  const say = weights(noise, s.rate, { start, played });
  const room = new Rebuild(quieten(s, rough.rest), during(played, say, s.rate));
  room.say = say; // with the silent moments: they count when somebody was silent on purpose
  room.grow();
  return room.taps.length ? room : null;
}

// Chrome puts blocks of pure zeros into the microphone's sound when it is a moment late, and delivers the late samples
// afterwards. Taken out, everything after them is in its old place again (see tuning-worklet.js). A longer run of zeros is
// real silence, and a block in which the music is missing too is a hole in the recording itself: both stay. The recording
// gets no shorter: its end is filled with silence.
const BLOCK = 128, GAP = 16;
export function closeGaps(mic, ref) {
  const out = new Float32Array(mic.length);
  const empty = (x, at) => { for (let i = at; i < at + BLOCK && i < x.length; i++) if (x[i] !== 0) return false; return true; };
  let to = 0;
  for (let at = 0; at < mic.length;) {
    let blocks = 0;
    while (at + blocks * BLOCK < mic.length && empty(mic, at + blocks * BLOCK)) blocks++;
    const next = at + blocks * BLOCK;
    if (blocks && blocks <= GAP && at && next < mic.length && mic[at - 1] !== 0 && mic[next] !== 0 && !empty(ref, at)) { at = next; continue; }
    const part = mic.subarray(at, blocks ? next : at + BLOCK);
    out.set(part, to);
    at += part.length;
    to += part.length;
  }
  return out;
}

// ---- preparation -------------------------------------------------------------------------------------------------

// Two real sounds in one transform: u in the real part, v in the imaginary one. `each` gets both spectra bin by bin.
function pair(u, v, size, each) {
  const re = new Float64Array(size), im = new Float64Array(size);
  re.set(u); im.set(v);
  fft(re, im);
  for (let k = 0; k <= size >> 1; k++) {
    const j = (size - k) & (size - 1);
    each(k, (re[k] + re[j]) / 2, (im[k] - im[j]) / 2, (im[k] + im[j]) / 2, (re[j] - re[k]) / 2);
  }
}

// Both sounds at half the rate, every frequency about equally loud: then a speaker is a sharp click in the comparison,
// whatever the music and the speaker's own colour. Loud and soft regions are evened out broadly (EVEN), not line by
// line, so that what connects the two stays short.
function whiten(mic, ref, rate) {
  const n = mic.length;
  const N = 2 ** Math.ceil(Math.log2(n + (TO + 200) * rate / 1000)), half = N >> 1, M = N >> 1;
  const hz = rate / N;
  const X = [0, 0, 0, 0].map(() => new Float64Array(half + 1));
  const px = new Float64Array(half + 1), py = new Float64Array(half + 1);
  pair(mic, ref, N, (k, a, b, c, d) => {
    X[0][k] = a; X[1][k] = b; X[2][k] = c; X[3][k] = d;
    px[k] = a * a + b * b; py[k] = c * c + d * d;
  });
  const wide = Math.round(EVEN / hz);
  const sx = smooth(px, wide), sy = smooth(py, wide);
  const first = Math.ceil(LOW / hz), last = Math.floor(Math.min(HIGH, rate * 0.23) / hz);
  let top = 0;
  for (let k = first; k <= last; k++) if (sy[k] > top) top = sy[k];
  if (!(top / N > 1e-9)) return null;

  const zr = new Float64Array(M), zi = new Float64Array(M);
  const edge = 120 / hz;
  let band = 0;
  for (let k = first; k <= last; k++) {
    const w = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, (k - first + 1) / edge, (last - k + 1) / (6 * edge)));
    const gx = w / Math.sqrt(sx[k] || Infinity), gy = w / Math.sqrt(sy[k] + 1e-9 * top);
    band += w * w;
    const xr = X[0][k] * gx, xi = X[1][k] * gx, yr = X[2][k] * gy, yi = X[3][k] * gy;
    zr[k] = xr - yi; zi[k] = xi + yr;
    zr[M - k] = xr + yi; zi[M - k] = yr - xi;
  }
  fft(zr, zi, 1);
  const len = n >> 1, unit = Math.sqrt(len / (2 * band));
  return { mic: zr.slice(0, len).map(v => v * unit), ref: zi.slice(0, len).map(v => v * unit), rate: rate / 2, size: M };
}

function smooth(p, wide) {
  const n = p.length, sum = new Float64Array(n + 1), out = new Float64Array(n);
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + p[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - wide), b = Math.min(n, i + wide + 1);
    out[i] = (sum[b] - sum[a]) / (b - a);
  }
  return out;
}

// Turns pitches down in which there is mostly noise. The same for both sounds, so what connects them does not change.
function quieten(s, rest) {
  const { mic, ref, rate, size } = s, half = size >> 1, hz = rate / size;
  const p = new Float64Array(half + 1);
  pair(rest, rest, size, (k, a, b) => { p[k] = a * a + b * b; });
  const noise = smooth(p, Math.round(150 / hz));
  const usual = noise.slice(Math.round(LOW / hz), Math.round(HIGH / hz)).sort();
  const mid = usual[usual.length >> 1];
  const zr = new Float64Array(size), zi = new Float64Array(size);
  pair(mic, ref, size, (k, a, b, c, d) => {
    const g = 1 / Math.sqrt(noise[k] / mid + (0.3)) / size;
    if (!k || k === half) return;
    zr[k] = (a - d) * g; zi[k] = (b + c) * g;
    zr[size - k] = (a + d) * g; zi[size - k] = (c - b) * g;
  });
  fft(zr, zi, 1);
  return { ...s, mic: zr.slice(0, mic.length), ref: zi.slice(0, ref.length) };
}

// How alike are u and v, v moved later by every delay between from and to (in samples)? Complex: the size is the
// envelope, the real part the plain sum of u(t) · v(t - delay).
function compare(u, v, size, from, to) {
  const pr = new Float64Array(size), pi = new Float64Array(size), g = 2 / size;
  pair(u, v, size, (k, a, b, c, d) => {
    if (!k || k === size >> 1) return;
    pr[k] = (a * c + b * d) * g;
    pi[k] = (b * c - a * d) * g;
  });
  fft(pr, pi, 1);
  const n = to - from, re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) { const k = (from + i + size) % size; re[i] = pr[k]; im[i] = pi[k]; }
  return { re, im };
}

// How much say each moment has. Loud ones that are only noise (somebody coughs) would outweigh all of the music. As long
// as nobody knows what is noise (rough), loud moments lose only part of their say.
function weights(noise, rate, { start = 0, played, rough = false }) {
  const block = Math.round(0.01 * rate), n = Math.ceil(noise.length / block);
  const e = new Float64Array(n);
  for (let i = 0; i < noise.length; i++) e[Math.floor(i / block)] += noise[i] * noise[i];
  const soft = smooth(smooth(e, 2), 2);
  const usual = rough ? soft.reduce((a, v) => a + v, 0) / n : middle(soft.filter((_, k) => played[k] > 0.5));
  const w = new Float64Array(noise.length), fade = 0.03 * rate;
  for (let i = 0; i < noise.length; i++) {
    const p = i / block - 0.5, k = Math.max(0, Math.min(n - 2, Math.floor(p))), f = Math.max(0, Math.min(1, p - k));
    const level = (soft[k] * (1 - f) + soft[k + 1] * f) / (usual || 1);
    const edge = Math.min(1, Math.max(0, (i - start) / fade), (noise.length - i) / fade);
    w[i] = (0.5 - 0.5 * Math.cos(Math.PI * edge)) / Math.sqrt(0.3 + level);
  }
  return w;
}

// Leaves only the moments in which something was played.
function during(played, w, rate) {
  const block = Math.round(0.01 * rate);
  return w.map((v, i) => {
    const p = i / block - 0.5, k = Math.max(0, Math.min(played.length - 2, Math.floor(p))), f = Math.max(0, Math.min(1, p - k));
    return v * (played[k] * (1 - f) + played[k + 1] * f);
  });
}

// When was anything played in the room at all? Not while everybody was still getting ready, or paused: such a stretch
// would only say that nobody is there. For every 10 ms, 0 to 1.
function playing(mic, rate) {
  const block = Math.round(0.01 * rate), e = new Float64Array(Math.ceil(mic.length / block));
  for (let i = 0; i < mic.length; i++) e[Math.floor(i / block)] += mic[i] * mic[i];
  const soft = smooth(e, 15), loud = soft.slice().sort()[Math.floor(soft.length * 0.85)];
  return smooth(smooth(soft.map(v => +(v > 0.02 * loud)), 2), 2);
}

// ---- two clocks --------------------------------------------------------------------------------------------------

// The microphone may count its samples a little faster or slower than the context does. Over four seconds that smears a
// peak wider than its own width. So the recording is compared piece by piece, and the pace is the one at which the
// pieces fit together best.
function findClock({ mic, ref, rate }) {
  const from = Math.round(FROM * rate / 1000), to = Math.round(TO * rate / 1000);
  const pieces = Math.max(3, Math.round(mic.length / rate / 0.6));
  const long = mic.length / pieces;
  const size = 2 ** Math.ceil(Math.log2(1.5 * long + to - from + 10));
  const last = Math.min(size >> 1, Math.ceil(6000 / rate * size)); // the finest detail is not needed for this
  const spectra = [];
  for (let p = 0; p < pieces; p++) {
    const a = Math.max(0, Math.round((p - 0.25) * long)), b = Math.min(mic.length, Math.round((p + 1.25) * long));
    const u = Float64Array.from({ length: b - a }, (_, i) => mic[a + i] * Math.sin(Math.PI * (i + 0.5) / (b - a)));
    // A delay of d reads ref at t - d, so it takes the stretch from a - to until b - from. Its place 0 is a - to.
    const v = new Float64Array(b - from - a + to);
    for (let i = Math.max(0, to - a); i < v.length && a - to + i < ref.length; i++) v[i] = ref[a - to + i];
    const pr = new Float64Array(last), pi = new Float64Array(last);
    pair(u, v, size, (k, x, y, z, w) => { if (k && k < last) { pr[k] = x * z + y * w; pi[k] = y * z - x * w; } });
    spectra.push({ pr, pi, mid: (a + b) / 2 - mic.length / 2 });
  }
  const sharp = ppm => {
    const re = new Float64Array(size), im = new Float64Array(size);
    for (const { pr, pi, mid } of spectra) {
      const turn = 2 * Math.PI * mid * ppm * 1e-6 / size, cs = Math.cos(turn), sn = Math.sin(turn);
      let c = 1, d = 0;
      for (let k = 1; k < last; k++) {
        const t = c * cs - d * sn; d = c * sn + d * cs; c = t;
        re[k] += pr[k] * c - pi[k] * d;
        im[k] += pr[k] * d + pi[k] * c;
      }
    }
    fft(re, im, 1);
    let sum = 0;
    for (let i = from - to; i < 0; i++) { const k = i + size, e = re[k] * re[k] + im[k] * im[k]; sum += e * e; }
    return sum;
  };
  const step = 20, got = [];
  for (let ppm = -CLOCKS; ppm <= CLOCKS; ppm += step) got.push(sharp(ppm));
  const top = got.indexOf(Math.max(...got));
  // Nothing to go by: then the clocks are taken as they are.
  if (!top || top === got.length - 1 || got[top] < 1.15 * got.toSorted((a, b) => a - b)[got.length >> 1]) return 0;
  const l = got[top - 1], c = got[top], r = got[top + 1];
  return -CLOCKS + step * (top + 0.5 * (l - r) / (l - 2 * c + r));
}

// x read at `pace` samples per sample, around its middle.
function stretch(x, pace) {
  const n = x.length, out = new Float64Array(n), mid = n / 2, T = 16;
  for (let i = 0; i < n; i++) {
    const p = mid + (i - mid) * pace, k = Math.floor(p), f = p - k;
    if (f < 1e-6) { out[i] = x[k] || 0; continue; }
    const sn = Math.sin(Math.PI * f) / Math.PI;
    let v = 0;
    for (let j = Math.max(1 - T, -k); j <= T && k + j < n; j++) {
      const d = f - j;
      v += x[k + j] * (j & 1 ? -sn : sn) / d * (0.5 + 0.5 * Math.cos(Math.PI * d / T));
    }
    out[i] = v;
  }
  return out;
}

// ---- rebuilding the recording ------------------------------------------------------------------------------------

// Places are samples (at half rate) counted from FROM.
class Rebuild {
  constructor(s, w) {
    this.s = s;
    this.w = w;
    this.per = s.rate / 1000;
    this.from = Math.round(FROM * this.per);
    this.n = Math.round(TO * this.per) - this.from;
    const heard = s.mic.map((v, i) => v * w[i]);
    this.whole = heard.reduce((a, v, i) => a + v * s.mic[i], 0);
    this.all = compare(heard, s.ref, s.size, this.from, this.from + this.n);
    this.energy = strength(s.ref, w, this.from, this.n);
    this.centres = [];
    this.taps = [];                    // places with sound, in order
    this.h = new Float64Array(0);      // and how much
    this.left = this.all;              // the comparison without what the taps explain
  }

  // What sound at one place does to the comparison everywhere: the music's likeness to itself, over just the stretch
  // that was recorded. It hardly changes from one place to the next, so it is worked out once for places 25 ms around.
  like(place) {
    let z = this.centres.find(q => Math.abs(q.at - place) < 25 * this.per);
    if (!z) {
      const { ref, size } = this.s, lag = this.from + place, u = new Float64Array(ref.length);
      for (let i = Math.max(0, lag); i < u.length && i - lag < u.length; i++) u[i] = this.w[i] * ref[i - lag];
      z = { at: place, ...compare(u, ref, size, this.from - MARGIN, this.from + this.n + MARGIN) };
      this.centres.push(z);
    }
    return z;
  }

  // How high the comparison stands at every place, with noise equally high everywhere.
  heights(left) {
    const { energy, n } = this, out = new Float64Array(n), least = 1e-3 * Math.max(...sample(energy, 100));
    for (let i = 0; i < n; i++) out[i] = Math.hypot(left.re[i], left.im[i]) / Math.sqrt(energy[i] + least);
    return out;
  }

  grow() {
    const { n, per } = this;
    let first = 0;
    for (let round = 0; round < 8 && this.taps.length < MAX_TAPS; round++) {
      const e = this.heights(this.left), usual = middle(e) / 0.83;
      // Later on, only what stands out from its surroundings: the last of an echo is not a speaker.
      const around = round ? local(e, per) : () => 0;
      const best = highest(e);
      first ||= best;
      const least = Math.max(FAINT * first, 0.5 * best);
      const picks = [];
      for (let i = 1; i < n - 1; i++) {
        if (e[i] < least || e[i] < SEEN * usual || e[i] < OUT * around(i) || e[i] < e[i - 1] || e[i] < e[i + 1]) continue;
        const near = picks.at(-1);
        if (near === undefined || i - near >= 1.5 * per) picks.push(i);
        else if (e[i] > e[near]) picks[picks.length - 1] = i;
      }
      if (!picks.length) break;
      this.take(picks.sort((a, b) => e[b] - e[a]).slice(0, 6));
    }
  }

  take(picks) {
    const { n, per, taps, h } = this;
    const have = new Map(taps.map((t, k) => [t, h[k]]));
    for (const p of picks) {
      for (let i = Math.max(0, Math.round(p - BEFORE * per)); i <= Math.min(n - 1, Math.round(p + AFTER * per)); i++) if (!have.has(i)) have.set(i, 0);
    }
    this.taps = [...have.keys()].sort((a, b) => a - b);
    this.h = Float64Array.from(this.taps, t => have.get(t));
    this.fit();
  }

  // Works out how much sound there is at the taps, and what that leaves.
  fit() {
    this.h = this.solve(this.taps, this.h);
    this.left = this.plus(this.all, k => -this.h[k]);
    this.noise = middle(this.heights(this.left)) / 0.83;
    this.#rest = null;
  }

  // A comparison with so much of each tap's sound added.
  plus(from, much) {
    const { n, taps } = this, re = from.re.slice(), im = from.im.slice();
    for (let k = 0; k < taps.length; k++) {
      const v = much(k);
      if (!v) continue;
      const z = this.like(taps[k]), off = MARGIN - taps[k] + z.at; // place j here is place j + off there
      const a = Math.max(0, -off), b = Math.min(n, z.re.length - off);
      for (let j = a; j < b; j++) { re[j] += v * z.re[j + off]; im[j] += v * z.im[j + off]; }
    }
    return { re, im };
  }

  // What sound x at the taps does to the comparison at the taps.
  apply(taps, x) {
    const n = taps.length, y = new Float64Array(n);
    for (let a = 0; a < n; a++) {
      const z = this.like(taps[a]), re = z.re, off = MARGIN - taps[a] + z.at, v = 0.5 * x[a];
      let sum = 0;
      for (let b = 0; b < n; b++) { const g = re[taps[b] + off]; y[b] += g * v; sum += g * x[b]; }
      y[a] += 0.5 * sum;
    }
    return y;
  }

  // Least squares: the h that rebuilds the comparison best. Conjugate gradients.
  solve(taps, h) {
    const n = taps.length, { energy } = this, want = taps.map(t => this.all.re[t]);
    const mul = x => { const y = this.apply(taps, x); for (let k = 0; k < n; k++) y[k] += 0.003 * energy[taps[k]] * x[k]; return y; };
    const y = mul(h), r = new Float64Array(n);
    let rr = 0, first = 0;
    for (let k = 0; k < n; k++) { r[k] = want[k] - y[k]; rr += r[k] ** 2; first += want[k] ** 2; }
    const p = r.slice();
    for (let round = 0; round < 40 && rr > 1e-5 * first; round++) {
      const q = mul(p);
      let pq = 0;
      for (let k = 0; k < n; k++) pq += p[k] * q[k];
      if (!(pq > 0)) break;
      const g = rr / pq;
      let next = 0;
      for (let k = 0; k < n; k++) { h[k] += g * p[k]; r[k] -= g * q[k]; next += r[k] ** 2; }
      for (let k = 0; k < n; k++) p[k] = r[k] + next / rr * p[k];
      rr = next;
    }
    return h;
  }

  // The recording minus everything that is explained: noise, other people, the long echo.
  #rest = null;
  get rest() {
    if (this.#rest) return this.#rest;
    const { mic, ref, size } = this.s, line = new Float64Array(size);
    this.taps.forEach((t, k) => { line[(t + this.from + size) % size] = this.h[k]; });
    const zr = new Float64Array(size), zi = new Float64Array(size);
    pair(line, ref, size, (k, a, b, c, d) => {
      zr[k] = (a * c - b * d) / size; zi[k] = (a * d + b * c) / size;
      if (k && k < size >> 1) { zr[size - k] = zr[k]; zi[size - k] = -zi[k]; }
    });
    fft(zr, zi, 1);
    return this.#rest = mic.map((v, i) => v - zr[i]);
  }

  // The share of the recording that is explained.
  get share() { return this.taps.reduce((a, t, k) => a + this.h[k] * this.all.re[t], 0) / this.whole; }
}

const sample = (x, step) => x.filter((_, i) => i % step === 0);
const middle = x => x.slice().sort()[x.length >> 1];
const highest = (x, a = 0, b = x.length) => { let m = 0; for (let i = Math.max(0, a); i < b && i < x.length; i++) if (x[i] > m) m = x[i]; return m; };

// How much of the music there was to compare with, for every place.
function strength(ref, w, from, n) {
  const block = 32;
  const a = new Float64Array(Math.ceil(ref.length / block) + 1), b = new Float64Array(a.length);
  for (let i = 0; i < ref.length; i++) { const k = Math.floor(i / block); a[k] += ref[i] * ref[i]; b[k] += w[i] / block; }
  const at = d => { let v = 0; for (let i = Math.max(0, d); i < b.length && i - d < a.length; i++) v += b[i] * a[i - d]; return v; };
  const out = new Float64Array(n);
  let k = NaN, l = 0, r = 0;
  for (let i = 0; i < n; i++) {
    const p = (from + i) / block, q = Math.floor(p);
    if (q !== k) { l = q === k + 1 ? r : at(q); r = at(q + 1); k = q; }
    out[i] = l + (r - l) * (p - q);
  }
  return out;
}

// The usual height around a place: the median of the 25 ms to each side.
function local(e, per) {
  const step = Math.round(5 * per), n = Math.ceil(e.length / step), wide = 5;
  const mid = Array.from({ length: n }, (_, i) => middle(e.slice(Math.max(0, (i - wide) * step), (i + wide + 1) * step)) / 0.83);
  return i => mid[Math.floor(i / step)];
}

// ---- from sound to speakers --------------------------------------------------------------------------------------

// The arrivals in what was rebuilt: { ms, place, size, height }, height against the highest.
function peaks({ taps, h, n, from, per }) {
  const size = 2 ** Math.ceil(Math.log2(n + 256));
  const re = new Float64Array(size), im = new Float64Array(size);
  taps.forEach((t, k) => { re[t] = h[k]; });
  fft(re, im);
  for (let k = size >> 1; k < size; k++) re[k] = im[k] = 0;
  fft(re, im, 1);
  const e = new Float64Array(n);
  for (let i = 0; i < n; i++) e[i] = 2 / size * Math.hypot(re[i], im[i]);
  const top = highest(e), alone = Math.round(0.5 * per);
  const out = [];
  for (let i = 1; i < n - 1; i++) {
    if (e[i] < FAINT * top || e[i] < highest(e, i - alone, i + alone + 1)) continue;
    const l = Math.log(e[i - 1] || 1e-12), c = Math.log(e[i]), r = Math.log(e[i + 1] || 1e-12), bend = l - 2 * c + r;
    out.push({ ms: (from + i + (bend ? 0.5 * (l - r) / bend : 0)) / per, place: i, size: e[i], height: e[i] / top });
  }
  return out;
}

function judge(room, loud, expect) {
  const all = peaks(room);
  for (const p of all) p.speaker = p.size / wallBefore(p, all);
  const found = all.filter(p => p.speaker > ECHO).sort((a, b) => b.size - a.size).slice(0, 12).sort((a, b) => a.ms - b.ms);
  for (const p of found) weigh(p, room);
  const strongest = Math.max(...found.map(p => p.own));
  const parts = [], doubts = new Set();
  let hint = false; // something faint, too weak to be proven
  for (const p of found) {
    if (p.margin < DOUBT && p.own < strongest) continue; // only what the others left over
    const told = Math.min(1, p.margin / SURE, p.steady / STEADY) * (p.rival < RIVAL ? 1 : 0.3), minor = p.own < MINOR * strongest;
    const speaker = Math.max(0.1, Math.min(1, (p.speaker - ECHO) / (SPEAKER - ECHO)));
    if (minor && told < 1) { hint = true; continue; }
    if (told < 1) doubts.add(p.rival > 0.7 ? 'repeats' : 'noisy');
    else if (!minor && speaker < 1) doubts.add('echo');
    parts.push({ ms: p.ms, level: loud * p.size, confidence: told * speaker * (minor ? 0.4 : 1) });
  }
  if (highest(room.heights(room.left)) / room.noise > REST * strongest) doubts.add('noisy');
  const sure = parts.filter(p => p.confidence === 1);
  if (expect && sure.length >= expect) {
    // Everybody is there, so the others are walls. More than everybody, close together: one of them is a wall, but which?
    doubts.clear();
    if (sure.length > expect && sure.some((p, i) => i && p.ms - sure[i - 1].ms < NEAR_MS)) doubts.add('echo');
  } else if (expect && (hint || parts.length > sure.length)) doubts.add('echo');
  return {
    answer: {
      parts, spreadMs: sure.length ? sure.at(-1).ms - sure[0].ms : 0, clear: !doubts.size && sure.length > 0, why: [...doubts][0] || '',
      noise: loud * Math.sqrt(Math.max(0, 1 - room.share)),
    }, found,
  };
}

// How strong a wall could make an arrival, given what else came shortly before it.
function wallBefore(p, all) {
  let wall = 1e-9;
  for (const q of all) {
    const late = p.ms - q.ms;
    if (late > 0 && late < NEAR_MS) wall = Math.max(wall, q.size * Math.max(late < 60 ? 0.3 : 0.15, 0.95 * WALL / (WALL + 0.343 * late)));
    if (late < 0 && late > -ALONG_MS) wall = Math.max(wall, 0.25 * q.size); // the foot of what follows
  }
  return wall;
}

function weigh(p, room) {
  const { per, n, noise, left, taps, h } = room;
  // Would another delay explain it as well? Everything within ALONG_MS moves along with it: a speaker at the wrong beat
  // would bring its walls along.
  const a = p.place - 3 * per, b = p.place + ALONG_MS * per;
  const e = room.heights(room.plus(left, k => taps[k] > a && taps[k] < b ? h[k] : 0));
  const near = Math.round(0.3 * per), own = highest(e, p.place - near, p.place + near + 1);
  const other = Math.max(highest(e, 0, Math.round(a)), highest(e, Math.round(b), n));
  // And within a few ms, where a tone resembles itself: from the music alone.
  const z = room.like(p.place), at = MARGIN + z.at, self = Math.hypot(z.re[at], z.im[at]);
  let wave = 0;
  for (let d = Math.round(0.8 * per); d < 3 * per; d++) wave = Math.max(wave, Math.hypot(z.re[at + d], z.im[at + d]) / self);
  p.own = own / noise;
  p.wave = wave;
  p.rival = Math.max(other / own, wave);
  p.margin = p.own ** 2 * (1 - Math.min(1, p.rival) ** 2);
  p.steady = steady(p, room);
}

// Is an arrival there all the time? The recording is cut into short pieces, and each has its say on how much of the
// arrival it holds. Where the music only happens to resemble itself, some pieces match and others do not. The result
// counts like a number of standard deviations.
function steady(p, room) {
  const { s: { mic, ref, rate }, w, per, from, taps, h } = room, rest = room.rest;
  const own = new Float64Array(mic.length);
  for (let k = 0; k < taps.length; k++) {
    if (taps[k] < p.place - BEFORE * per - 1 || taps[k] > p.place + 0.8 * per) continue;
    const lag = taps[k] + from, v = h[k];
    for (let i = Math.max(0, lag), end = Math.min(own.length, ref.length + lag); i < end; i++) own[i] += v * ref[i - lag];
  }
  const long = Math.round(0.12 * rate), n = Math.floor(mic.length / long);
  const like = new Float64Array(n), size = new Float64Array(n);
  let a = 0, b = 0, off = 0;
  for (let i = 0; i < n * long; i++) {
    const k = Math.floor(i / long), v = w[i] * own[i];
    like[k] += v * (rest[i] + own[i]); size[k] += v * own[i];
    a += v * (rest[i] + own[i]); b += v * own[i];
  }
  for (let k = 0; k < n; k++) off += (like[k] - a / b * size[k]) ** 2;
  return a / Math.sqrt(off) || 0;
}

// ---- who is who --------------------------------------------------------------------------------------------------

// The limits below were picked in simulated living rooms (dev/test/check-room.mjs), so that hardly any name is wrong.
const PRESENT = 4;   // standard deviations by which a part has to get weaker when a device falls silent...
const CERTAIN = 6;   // ...and by so many nobody needs to doubt it
const WITH_ALL = 3;  // or by so many where the loudest device begins: then it is in line with it. 48 devices that could not be
                     // silenced never got beyond 1.4 there; of 192 that could, three in four got beyond 2.9
const TOO = 2.5;     // or by so many at an earlier first sound, when a later part has given the device away already
const WORTH_MS = 0.5; // closer than this counts as in line
const HINT = 2;      // less than this is no trace of a device
const WIDTH = 2.5;   // ms: a weaker sound this close before a stronger one may be the foot of the same click
const SMALL = 4;     // ms: whoever is closer to the loudest one than this, but not in line, needs better proof
const LEAST = 0.03;  // no amount of a part is known better than this
const AUDIBLE = 45;  // times the noise the loudest part has to stand out
const TONAL = 0.14;  // the music must not resemble itself more than this a few ms later
const DIRECT = 0.4;  // a device's first sound may be this weak against its loudest wall
const MOVING = 0.25; // of a part: so much more or less than anybody's silence explains
const LEFT = 0.3;    // what no silence took away and is this strong against the loudest device plays by itself

// Of several things that are wrong, the one to tell.
const FIRST = ['moving', 'repeats', 'echo', 'noisy', 'unheard'];
function verdict(parts) {
  const why = FIRST.find(w => parts.some(p => p.why === w)) || '';
  return { clear: !why, why };
}

// From the first to the last of those who were heard for certain.
export function spreadOf(parts) {
  const at = parts.filter(p => p.confidence === 1).map(p => p.ms);
  return at.length ? Math.max(...at) - Math.min(...at) : 0;
}

// The same kind of recording, but in some stretches of it one device was silent. turns: [{ id, from, to }] in ms of the
// recording; id = who was silent then, null = nobody. The parts that get weaker without a device are that device, walls
// and all. This needs no guess about walls, however close together everybody is.
export function tellApart({ mic, ref, rate, turns }) {
  const loud = loudness(mic), ids = turns.filter(t => t.id !== null).map(t => t.id);
  const nothing = why => ({
    parts: ids.map(id => ({ id, ms: null, level: 0, confidence: 0, heard: false, why })), others: [], spreadMs: 0, clear: false, why, noise: loud,
  });
  const s = prepare(mic, ref, rate);
  if (!s) return nothing('silent');
  const whole = rebuild(s);
  if (!whole) return nothing('unheard');
  const { per, n } = whole, fade = 20 * per;
  const zones = turns.map(({ id, from, to }) => {
    const room = new Rebuild(whole.s, whole.say.map((v, i) => v * Math.max(0, Math.min(1, (i - from * per) / fade, (to * per - i) / fade))));
    room.taps = whole.taps;
    room.h = whole.h.slice();
    room.fit();
    return { id, room };
  });
  const full = zones.find(z => z.id === null), single = zones.filter(z => z.id !== null);

  // A quiet device hides in the long echo of a loud one. The echo is the same with and without the quiet one, so it goes
  // when the two are compared, and the device stays.
  const hidden = [];
  for (const { room } of single) {
    const e = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = full.room.energy[i], b = room.energy[i];
      if (a > 0 && b > 0) e[i] = Math.hypot(full.room.left.re[i] / a - room.left.re[i] / b, full.room.left.im[i] / a - room.left.im[i] / b) / Math.sqrt(1 / a + 1 / b);
    }
    const around = local(e, per), usual = middle(e) / 0.83, best = highest(e), wide = Math.round(per);
    for (let i = 1; i < n - 1; i++) {
      if (e[i] > 0.7 * best && e[i] > SEEN * usual && e[i] > OUT * around(i) && e[i] >= highest(e, i - wide, i + wide + 1)) hidden.push(i);
    }
  }
  if (hidden.length) {
    whole.take(hidden);
    for (const { room } of zones) { room.taps = whole.taps; room.h = whole.h.slice(); room.fit(); }
  }

  // How much of each part is there in each stretch.
  const found = peaks(whole).sort((a, b) => b.size - a.size).slice(0, 16).sort((a, b) => a.ms - b.ms);
  const groups = found.map(() => new Float64Array(whole.taps.length));
  whole.taps.forEach((t, k) => {
    let g = found.findLastIndex(p => t >= p.place - BEFORE * per);
    groups[Math.max(0, g)][k] = whole.h[k];
  });
  const sounds = groups.map(h => sound(whole, h));
  for (const z of zones) z.much = amounts(sounds, z.room);
  // And from that, whose it is: never less than nothing, and together what is there when everybody plays.
  const share = found.map((_, p) => {
    const x = new Float64Array(single.length + 1); // everybody else, then one for each device
    for (let round = 0; round < 300; round++) {
      for (let j = 0; j < x.length; j++) {
        let a = 0, b = 0;
        for (const z of zones) {
          const off = z.id === null ? -1 : single.indexOf(z);
          if (j && off === j - 1) continue;
          const { g, sd } = z.much[p];
          let others = 0;
          for (let i = 0; i < x.length; i++) if (i !== j && !(i && off === i - 1)) others += x[i];
          a += (g - others) / sd ** 2; b += 1 / sd ** 2;
        }
        x[j] = Math.max(0, a / b);
      }
    }
    return x;
  });

  // Nobody's silence explains it: somebody came, left or changed place while we listened. Then no name is safe, because a
  // device that left looks like one that somebody else took along.
  const loudest = found.reduce((a, p) => p.size > a.size ? p : a);
  const moving = found.some((p, i) => p.size > MOVING * loudest.size && zones.some(z => {
    const { g, sd } = z.much[i], told = share[i].reduce((a, v) => a + v, 0) - (z.id === null ? 0 : share[i][single.indexOf(z) + 1]);
    return Math.abs(g - told) > Math.max(MOVING, 3 * sd);
  }));

  // Music that repeats to the sample: then every time in here may be a beat off, for everybody alike or not.
  weigh(loudest, whole);
  const repeats = loudest.rival >= RIVAL || loudest.wave > TONAL, trust = (repeats || moving ? 0.3 : 1) * Math.min(1, loudest.own / AUDIBLE);
  // Where the loudest begins: its first strong sound, not a wall that happens to be louder.
  const front = found.find(p => p.ms <= loudest.ms && loudest.ms - p.ms < ALONG_MS && p.size > DIRECT * loudest.size);
  const parts = [];
  single.forEach(({ id, room, much }, j) => {
    const others = zones.filter(z => z.id !== id);
    const mine = found.map((p, i) => ({ ...p, size: p.size * share[i][j + 1], own: share[i][j + 1] / share[i].reduce((a, v) => a + v, 1e-9), sure: share[i][j + 1] / Math.sqrt(much[i].sd ** 2 + 1 / others.reduce((a, z) => a + z.much[i].sd ** -2, 0)) }));
    // Weak, but where the loudest one begins, and no trace of it anywhere else: that will do too.
    const common = mine.find(p => p.place === front.place && p.sure > WITH_ALL && !mine.some(q => q.sure > HINT && Math.abs(q.ms - p.ms) > 1));
    const top = mine.filter(p => p.sure > PRESENT).sort((a, b) => b.size - a.size)[0] || common;
    if (!top) {
      const why = moving ? 'moving' : mine.some(p => p.sure > HINT) ? 'noisy' : 'unheard'; // a trace of it, or nothing at all
      parts.push({ id, ms: null, level: 0, confidence: 0, heard: false, why });
      return;
    }
    // Its loudest part may be a wall of its own, while its first sound falls together with somebody else's and hardly shows
    // there. The difference between the stretch with everybody and the one without this device is only this device.
    const only = peaks({ taps: whole.taps, h: full.room.h.map((v, k) => v - room.h[k]), n, from: whole.from, per });
    // In a part that several share, it also has the device's own time. In one of its own, the part itself is more exact.
    const near = top.own < 0.7 && only.filter(p => Math.abs(p.ms - top.ms) < 0.9).sort((a, b) => b.size - a.size)[0] || top;
    const belongs = p => {
      const extra = full.room.h.map((v, k) => whole.taps[k] > p.place - BEFORE * per && whole.taps[k] < p.place + 0.9 * per ? v - room.h[k] : 0);
      const there = z => amounts([...sounds, sound(whole, extra)], z.room).at(-1), me = there({ room }), rest = others.filter(z => z !== full).map(there);
      const more = rest.reduce((s, x) => s + x.g, 0) / rest.length - me.g;
      return more > 0.6 && more > 3 * Math.hypot(me.sd, Math.sqrt(rest.reduce((s, x) => s + x.sd ** 2, 0)) / rest.length);
    };
    // Earlier ones: a first sound if that part really got weaker without the device. Otherwise the difference may only show
    // how much a loud neighbour happened to vary. Then the other stretches say whether it belongs there.
    const before = only.filter(p => p.ms < near.ms && near.ms - p.ms < ALONG_MS), loudOne = Math.max(near.size, ...before.map(p => p.size));
    const foot = p => [near, ...before].some(q => q.ms > p.ms && q.ms - p.ms < WIDTH && q.size > 1.25 * p.size);
    const sameClick = p => near.ms - p.ms < 0.9 || near.ms - p.ms < WIDTH && p.size < 0.8 * near.size;
    const earlier = before.filter(p => p.size >= DIRECT * loudOne && !foot(p) && !sameClick(p));
    const weaker = p => mine.some(q => Math.abs(q.ms - p.ms) < 0.9 && q.sure > TOO);
    const first = earlier.find(weaker) || near;
    const doubtful = earlier.filter(p => p.ms < first.ms), likely = doubtful.find(belongs);
    // No device is in two places. The other one belongs to somebody who left when this one fell silent.
    const torn = mine.some(p => p.sure > PRESENT && p.size > DIRECT * top.size && (p.ms < first.ms - 3 || p.ms > first.ms + ALONG_MS));
    // A little beside the loudest one: only if nothing of this device is there. Otherwise it is in line, and what we found is a
    // wall close by or the rest of the click.
    const beside = Math.abs(first.ms - front.ms) >= WORTH_MS && Math.abs(first.ms - front.ms) < SMALL && (
      mine.some(p => p.place === front.place && p.sure > TOO)
      || only.some(p => Math.abs(p.ms - front.ms) < 0.5 && Math.abs(p.ms - first.ms) > 0.5 && p.size > 0.5 * first.size));
    const confidence = (Math.abs(first.ms - front.ms) < 1 ? 1 : Math.min(1, top.sure / CERTAIN)) * trust * (torn ? 0.3 : doubtful.length || beside ? 0.5 : 1);
    const why = moving || torn ? 'moving' : repeats ? 'repeats' : doubtful.length || beside ? 'echo' : confidence < 1 ? 'noisy' : '';
    // How this device sounds here, its walls included: enough to find it again without silencing anybody.
    const begin = Math.round(first.place - 2 * per), print = new Float32Array(Math.round((2 + ALONG_MS) * per));
    whole.taps.forEach((t, k) => {
      const at = t - begin, g = groups.findIndex(h => h[k]);
      if (at >= 0 && at < print.length && g >= 0) print[at] = whole.h[k] * share[g][j + 1];
    });
    parts.push({ id, ms: first.ms, level: loud * first.size, confidence, heard: true, why, maybe: doubtful.length || beside ? likely?.ms ?? null : first.ms, print });
  });
  const at = parts.filter(p => p.heard).map(p => p.ms), strongest = Math.max(0, ...parts.map(p => p.level)) / loud;
  const alone = [];
  found.map((p, i) => ({ ms: p.ms, size: p.size * share[i][0] })).sort((a, b) => b.size - a.size).forEach(({ ms, size }) => {
    if (size > LEFT * strongest && ![...at, ...alone.map(p => p.ms)].some(t => ms > t - 3 && ms < t + ALONG_MS)) alone.push({ ms, level: loud * size });
  });
  return {
    parts, others: alone, spreadMs: spreadOf(parts), ...verdict(parts),
    noise: loud * Math.sqrt(Math.max(0, 1 - whole.share)),
  };
}

// What a group of taps sounds like: the music, sent through them.
function sound({ s: { ref }, taps, from }, h) {
  const out = new Float64Array(ref.length);
  taps.forEach((t, k) => {
    if (!h[k]) return;
    const lag = t + from;
    for (let i = Math.max(0, lag), end = Math.min(out.length, ref.length + lag); i < end; i++) out[i] += h[k] * ref[i - lag];
  });
  return out;
}

// How much of each sound there is in a stretch: { g, sd }, 1 = as much as in the whole recording. Least squares, one number
// for each. How far they can be trusted comes from the stretch itself: a piece of it is left out, each once, and what the
// numbers do then is their uncertainty. No formula knows how much a room and a song move around.
const PIECE = 0.115; // s
function amounts(sounds, { s: { mic, rate }, w }) {
  const n = sounds.length, long = Math.round(PIECE * rate), all = { m: new Float64Array(n * n), v: new Float64Array(n) }, pieces = [];
  for (let at = 0; at < mic.length; at += long) {
    const end = Math.min(mic.length, at + long);
    let used = 0;
    for (let i = at; i < end; i++) used += w[i];
    if (!used) continue;
    const m = new Float64Array(n * n), v = new Float64Array(n);
    for (let p = 0; p < n; p++) {
      const x = sounds[p];
      for (let i = at; i < end; i++) v[p] += w[i] * x[i] * mic[i];
      for (let q = 0; q <= p; q++) {
        const y = sounds[q];
        let sum = 0;
        for (let i = at; i < end; i++) sum += w[i] * x[i] * y[i];
        m[p * n + q] = m[q * n + p] = sum;
      }
    }
    pieces.push({ m, v });
    for (let k = 0; k < n * n; k++) all.m[k] += m[k];
    for (let k = 0; k < n; k++) all.v[k] += v[k];
  }
  const g = settle(all.m, all.v);
  const each = pieces.map(({ m, v }) => settle(all.m.map((x, k) => x - m[k]), all.v.map((x, k) => x - v[k])));
  return Array.from(g, (value, p) => {
    const mean = each.reduce((s, x) => s + x[p], 0) / each.length;
    const spread = each.reduce((s, x) => s + (x[p] - mean) ** 2, 0) * (each.length - 1) / each.length;
    return { g: value, sd: each.length > 1 ? Math.hypot(Math.sqrt(spread), LEAST) : 9 };
  });
}

// Solves m · x = v.
function settle(m, v) {
  const n = v.length, rows = Array.from(v, (x, i) => [...m.subarray(i * n, i * n + n), x]);
  const top = Math.max(1e-12, ...rows.map((r, i) => r[i]));
  rows.forEach((r, i) => { r[i] += 1e-3 * top; });
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const f = rows[j][i] / rows[i][i];
      if (f) for (let k = i; k <= n; k++) rows[j][k] -= f * rows[i][k];
    }
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = rows[i][n];
    for (let k = i + 1; k < n; k++) sum -= rows[i][k] * x[k];
    x[i] = sum / rows[i][i];
  }
  return x;
}

const SAME = 0.7;    // ms two answers may differ

// Two answers about the same room, the second one with those who were not certain in the first. The microphone's lag is
// another one each time. It is known when one device is certain in both, or when two agree on it. What was only weak becomes
// certain when both say the same: also an earlier, doubtful first sound, but not the wall behind it, which is in the same
// place twice.
export function merge(first, second) {
  const again = new Map(second.parts.map(p => [p.id, p]));
  const both = first.parts.filter(p => p.heard && again.get(p.id)?.heard).map(p => ({ p, q: again.get(p.id), lag: again.get(p.id).ms - p.ms }));
  const fixed = both.find(b => b.p.confidence === 1 && b.q.confidence === 1);
  const friends = b => both.filter(c => Math.abs(c.lag - b.lag) < SAME);
  const most = both.reduce((a, b) => !a || friends(b).length > friends(a).length ? b : a, null);
  const measure = fixed || (most && friends(most).length > 1 ? most : null);
  const certain = r => r.parts.filter(p => p.confidence === 1).length;
  if (!measure) return second.parts.length === first.parts.length && certain(second) > certain(first) ? second : first;
  const { lag } = measure;
  const parts = first.parts.map(p => {
    const b = both.find(c => c.p === p), q = again.get(p.id);
    if (!q?.heard || p.confidence === 1 && q.confidence < 1) return p;
    const here = { ...q, ms: q.ms - lag };
    if (p.confidence === 1) return Math.abs(here.ms - p.ms) > 1 ? { ...p, confidence: 0.3, why: 'moving' } : p;
    if (q.confidence === 1) return here;
    const weak = r => r.why === 'noisy' || r.why === 'echo', off = q.maybe - lag - p.maybe;
    if (b && weak(p) && weak(q) && p.maybe !== null && q.maybe !== null && Math.abs(off) < SAME) return { ...p, ms: p.maybe + off / 2, confidence: 1, why: '' };
    return p.confidence >= q.confidence ? p : here;
  });
  return { ...first, parts, spreadMs: spreadOf(parts), ...verdict(parts) };
}

// ---- finding them again ------------------------------------------------------------------------------------------

const TOGETHER_MS = 250; // everybody may have moved by this much, all alike: the microphone's lag is another one each time
const DRIFT_MS = 12;     // and each device by this much on its own
const FIT = 0.6;         // of all that can be explained in the new recording, the known devices must explain this much

// Everybody plays, and it is known how each one sounds here. devices: [{ id, ms, print }] as from tellApart, but ms =
// where each should be now. The recording is rebuilt from the prints, moved until they fit best.
// Returns { parts: [{ id, ms }], spreadMs, clear, why }, ms = where each really is, up to what is the same for all.
export function findAgain({ mic, ref, rate, devices }) {
  const nothing = why => ({ parts: [], spreadMs: 0, clear: false, why });
  const s = prepare(mic, ref, rate);
  if (!s) return nothing('silent');
  const room = rebuild(s);
  if (!room) return nothing('unheard');
  const { per, from, all } = room, count = devices.length, far = Math.round(TOGETHER_MS * per), near = Math.round(DRIFT_MS * per);
  const places = devices.map(d => (d.ms - 2) * per - from), base = places.map(Math.round);
  const prints = devices.map(d => Array.from(d.print, (v, k) => ({ v, k })).filter(t => t.v));

  // What each print explains of the recording, for every way it may have moved.
  const alone = prints.map((print, i) => Float64Array.from({ length: 2 * (far + near) + 1 }, (_, d) => {
    let sum = 0;
    for (const { v, k } of print) sum += v * (all.re[base[i] + k + d - far - near] || 0);
    return sum;
  }));
  // What two of them explain twice, by how much j has moved against i.
  const z = room.like(base[0] + Math.round(2 * per)), wide = 2 * near;
  const shared = prints.map((pi, i) => prints.map((pj, j) => {
    const reach = devices[j].print.length + devices[i].print.length + 2 * wide, y = new Float64Array(reach);
    const first = -devices[j].print.length - wide; // y[q]: what j does to the comparison at place base[j] + q + first
    for (const { v, k } of pj) for (let q = 0; q < reach; q++) y[q] += v * (z.re[MARGIN + z.at + q + first - k] || 0);
    return Float64Array.from({ length: 2 * wide + 1 }, (_, d) => {
      let sum = 0;
      for (const { v, k } of pi) sum += v * (y[base[i] + k - base[j] - (d - wide) - first] || 0);
      return sum;
    });
  }));
  const explained = at => {
    const m = new Float64Array(count * count), v = at.map((d, i) => alone[i][d + far + near]);
    for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) m[i * count + j] = (shared[i][j][at[j] - at[i] + wide] + shared[j][i][at[i] - at[j] + wide]) / 2;
    const g = settle(m, v);
    return g.every(x => x > 0) ? g.reduce((sum, x, i) => sum + x * v[i], 0) : 0;
  };

  let at = null, most = 0;
  for (let d = -far; d <= far; d++) { const e = explained(devices.map(() => d)); if (e > most) { most = e; at = devices.map(() => d); } }
  if (!at) return nothing('unheard');
  const middle = at[0];
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < count; i++) {
      for (let d = middle - near; d <= middle + near; d++) {
        const e = explained(at.with(i, d));
        if (e > most) { most = e; at = at.with(i, d); }
      }
    }
  }
  const parts = devices.map(({ id }, i) => {
    const l = explained(at.with(i, Math.max(middle - near, at[i] - 1))), r = explained(at.with(i, Math.min(middle + near, at[i] + 1))), bend = l - 2 * most + r;
    return { id, ms: devices[i].ms + (at[i] + base[i] - places[i] + (bend < 0 ? 0.5 * (l - r) / bend : 0)) / per };
  });
  const ms = parts.map(p => p.ms), spreadMs = Math.max(...ms) - Math.min(...ms);
  // A mistake in a name is also in its print, and looks right here. So a second opinion from one who knows neither: does
  // anybody play beside the others, further away than we would say?
  const seen = judge(room, 1, 0).answer.parts.filter(p => p.confidence === 1);
  const beside = seen.some(p => seen.some(q => p.ms - q.ms > spreadMs + 0.8 && p.ms - q.ms < ALONG_MS));
  const clear = most > FIT * room.share * room.whole && !beside;
  return { parts, spreadMs, clear, why: clear ? '' : beside ? 'echo' : 'noisy' };
}
