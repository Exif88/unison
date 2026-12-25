// The satellite's view of the host's time.
//
// Ping: t0 sent (local), t1 received (host), t2 answered (host), t3 received (local). A packet can be late but never
// early, so every ping proves two things about the offset (host minus local):
//     t2 - t3  <=  offset  <=  t1 - t0
// Over many pings these proofs leave a corridor with one straight wall on each side: its middle is the offset, its
// slope is the skew between the two crystals. The fit looks for the slope that leaves the widest corridor. Late
// packets lie outside and have no say at all, and the two directions need not be quick in the same ping, which is what
// a phone with power saving rarely manages.
//
// What no clock can see from pings: a way there that is always slower than the way back. Half the difference stays as
// an error: a fraction of a millisecond on Wi-Fi, 2 to 8 ms on mobile networks. The microphone tuning takes it out as
// long as it stays the same. But it belongs to the path, and paths change (another cell, relay instead of direct,
// somebody's download) while the clocks simply run on. So when the round trip changes for good, the told time
// continues, and what the middle of the new corridor is off from it is remembered as the bias of this path. Only a path
// that is clearly better than what is known (direct after relay) is believed outright.
import { now } from '../time.js';

const PING = 2; // u8 kind, 7 spare, f64 t0
const PONG = 3; // u8 kind, 3 spare, u32 epoch, f64 t0, f64 t1, f64 t2

// Tells one host page from the next: after a reload the host's time is not quite the same time any more.
const EPOCH = Math.floor(performance.timeOrigin * 10) >>> 0;

// The pace of the pings.
const TRAIN = 4;            // pings per round, each sent when the one before is answered: the first wakes the radio
const QUICK = 18;           // rounds before the pace drops to one a second

// The fit.
const WINDOW = 90_000;      // ms of pings it looks at
const ROUNDING = 2;         // ms: Safari and Firefox round their time down to whole ms, on either side
const AGE_SLACK = 4e-6;     // old proofs count a little less: crystals drift while the phone warms up
const SKEW_MAX = 300e-6;
// What is believed about the skew before looking at the window. Crystals are off by tens of ppm but hardly change, so
// what a long window has shown outlives a bad minute, a sleep and a change of path.
const BELIEF_FIRST = 80e-6; // how far from zero the skew of an unknown device may well be
const BELIEF_LEAST = 8e-6;  // however well it was measured, it may have moved by this since
const BELIEF_SPAN = 45_000; // ms of pings that make a measurement
// In spacings of the pings along the walls:
const PULL = 1;             // how much wider a corridor must be to move the skew by one such deviation
const TELL = 1;             // slopes that leave a corridor narrower by this are just as possible
const NEAR = 5;             // pings next to each wall that say how far they lie apart
const UNEVEN = 0.15;        // share of the shortest round trip that may be the error from an uneven path

// Another path: the quickest round trip has to change by more than all three.
const OTHER = 6;            // ms
const OTHER_SHARE = 0.2;    // of the round trip
const OTHER_UNREST = 0.8;   // of what the usual round trip takes longer than the quickest
const SLOWER = 15_000;      // ms without a single quick ping until a path counts as slower
const QUICKER = 4000;       // ms in which three pings have to be quicker than all before
const SETTLE = 25_000;      // ms in which the bias of a new path is measured

// The told time.
const SLEW_MAX = 500e-6;    // under one cent of pitch
const SLEW_TIME = 2000;     // ms that a small correction takes
const STEP = 5;             // ms: beyond this a slew would be heard as an echo for longer than a step as a tick

export function answerPing(buf, arrivalLocalMs) {
  if (!(buf?.byteLength >= 16)) return null;
  const ping = new DataView(buf);
  if (ping.getUint8(0) !== PING) return null;
  const out = new ArrayBuffer(32);
  const pong = new DataView(out);
  pong.setUint8(0, PONG);
  pong.setUint32(4, EPOCH, true);
  pong.setFloat64(8, ping.getFloat64(8, true), true);
  pong.setFloat64(16, arrivalLocalMs, true);
  pong.setFloat64(24, now(), true);
  return out;
}

export class Clock {
  ready = false;
  onstep = null;            // (deltaMs) => {}: host time as told by this clock has just jumped by so much

  #send;
  #timer = 0;
  #round = 0;
  #left = 0;                // pings still to send in this round
  #epoch = null;
  #since = 0;               // local time of the first pong after a fresh start or a jump
  #samples = [];            // { t0, t3, hi: t1 - t0, lo: t2 - t3 }, all over the same path
  #suspects = [];           // samples that contradict the others: a clock has jumped
  #belief = { skew: 0, sd: BELIEF_FIRST, at: 0 };
  #line = null;             // the last fit, with { at, error, gap }: gap = how far the told time was off it at `at`
  #pathSince = 0;           // local time; pings sent before it went another way
  #bias = null;             // { ms, error } of this path; null = nothing better is known than the middle
  #anchor = null;           // { at, offset, error, until }: the time known when the path changed. The bias is measured
                            // against it until `until`

  constructor({ send }) { this.#send = send; }

  static identity() { return new HostClock(); }

  // Also right after a reconnect: starts with a burst again and keeps what is known.
  start() {
    clearTimeout(this.#timer);
    this.#round = 0;
    this.#tick();
  }

  stop() {
    clearTimeout(this.#timer);
    this.#timer = 0;
    this.#left = 0;
  }

  // The same two clocks, but the packets go another way now, in both directions. Big changes are noticed without this,
  // some seconds later.
  pathChanged() {
    this.#pathSince = now();
    this.#newPath([], this.#line, this.#pathSince);
    if (this.#timer) this.start();
  }

  // One second is what a hidden page still gets. The quick rounds at the start are only a wish.
  #tick = () => {
    const wait = this.#round < 10 ? 100 : this.#round < QUICK ? 250 : 1000;
    this.#round++;
    this.#timer = setTimeout(this.#tick, wait);
    this.#left = TRAIN;
    this.#ping();
  };

  #ping() {
    this.#left--;
    const buf = new ArrayBuffer(16);
    const v = new DataView(buf);
    v.setUint8(0, PING);
    v.setFloat64(8, now(), true);
    this.#send(buf);
  }

  handle(buf, arrivalLocalMs) {
    if (!(buf?.byteLength >= 32)) return;
    const v = new DataView(buf);
    if (v.getUint8(0) !== PONG) return;
    if (this.#left > 0) this.#ping();
    const t0 = v.getFloat64(8, true), t3 = arrivalLocalMs;
    const s = { t0, t3, hi: v.getFloat64(16, true) - t0, lo: v.getFloat64(24, true) - t3 };
    if (!(trip(s) > -ROUNDING)) return;   // impossible, or not a number
    if (t0 <= this.#pathSince) return;    // over the path before; time comes in whole ms, so "the same" may be earlier

    const epoch = v.getUint32(4, true);
    if (epoch !== this.#epoch) {
      if (this.#epoch !== null) this.#restart([]);
      this.#epoch = epoch;
      this.#bias = null;
    }
    if (this.#contradicts(s)) {
      // One odd sample may be anything, three within two seconds are not. Most likely this device slept.
      this.#suspects = this.#suspects.filter(o => t3 - o.t3 < 2000);
      this.#suspects.push(s);
      if (this.#suspects.length < 3) return;
      this.#restart(this.#suspects);
    } else this.#samples.push(s);
    while (t3 - this.#samples[0].t3 > WINDOW) this.#samples.shift();
    this.#watchPath(t3);
    if (this.#samples.length >= 3) this.#steer(t3);
  }

  // A clock has jumped: nothing from before counts, except the bias, which belongs to the path.
  #restart(samples) {
    this.#samples = samples;
    this.#suspects = [];
    this.#anchor = null;
    this.#since = 0;
    if (this.#timer) this.start();
  }

  // True when no offset at all fits this sample and the ones before. A slower or quicker path never looks like this.
  #contradicts(s) {
    const skew = this.#line?.skew ?? 0;
    const n = this.#samples.length;
    if (!n) return false;
    const slack = ROUNDING + 100e-6 * (s.t3 - this.#samples[n - 1].t3);
    for (const o of this.#samples) {
      if (s.lo - skew * (s.t3 - o.t0) > o.hi + slack) return true;
      if (s.hi + skew * (o.t3 - s.t0) < o.lo - slack) return true;
    }
    return false;
  }

  #watchPath(t) {
    const all = this.#samples;
    if (t - all[0].t3 < 10_000) return; // still finding out how quick this path can be
    const split = ms => {
      const cut = all.findIndex(s => t - s.t3 < ms);
      return [all.slice(0, cut), all.slice(cut)];
    };
    const [before, recent] = split(QUICKER);
    if (before.length >= 20 && recent.length >= 3) {
      const quickest = trips(before)[0];
      if (isOther(before, quickest - trips(recent)[2])) {
        const first = recent.findIndex(s => trip(s) < quickest - OTHER);
        // They have already had a say in the line, so what was known before comes from the others alone.
        this.#newPath(recent.slice(first), this.#judge(this.#fitNow(before, t)), t);
        return;
      }
    }
    const [early, late] = split(SLOWER);
    if (early.length >= 20 && late.length >= 20 && isOther(early, trips(late)[0] - trips(early)[0])) {
      // The first of them may still have gone the old way, only slowly.
      this.#newPath(late.filter(s => t - s.t3 < SLOWER * 0.7), this.#line, t);
    }
  }

  #newPath(samples, known, t) {
    if (this.ready) this.#anchor = { at: known.at ?? t, offset: known.offset, error: known.error, ...this.#anchor, until: t + SETTLE };
    this.#samples = samples;
    this.#suspects = [];
  }

  #believeMiddle() {
    this.#anchor = this.#bias = null;
    this.#since = 0;
  }

  #steer(t) {
    const fit = this.#fitNow(this.#samples, t);
    if (this.#anchor) this.#measureBias(fit, t);
    if (this.#bias && middleError(fit) < this.#bias.error / 2) this.#believeMiddle();
    const line = { ...this.#judge(fit), at: t, gap: 0 };
    if (t - Math.max(this.#samples[0].t3, this.#belief.at) > BELIEF_SPAN) {
      this.#belief = { skew: fit.skew, sd: Math.min(this.#belief.sd, Math.max(BELIEF_LEAST, fit.skewDoubt)), at: t };
    }

    this.#since ||= t;
    const age = t - this.#since;
    const told = this.ready ? this.toHost(t) : 0;
    this.#line = line;
    if (!this.ready) {
      this.ready = age >= 1500 || (age >= 300 && this.#samples.length >= 8 && fit.noise < 1.5);
      return;
    }
    const gap = told - this.toHost(t);
    // Just after a jump the old time means nothing, so there is no reason to creep.
    if (Math.abs(gap) > Math.max(2 * line.error, age < 1000 ? 1 : STEP)) this.onstep?.(-gap);
    else line.gap = gap;
  }

  #measureBias(fit, t) {
    const { at, offset, error, until } = this.#anchor;
    const { skew, sd } = this.#belief.at ? this.#belief : { skew: fit.skew, sd: BELIEF_FIRST };
    const ms = offset + skew * (t - at) - fit.offset;
    const known = error + Math.min(sd, fit.skewDoubt) * (t - at);
    if (Math.abs(ms) > fit.width / 2 + ROUNDING + known) { // not even possible: a clock has jumped as well
      this.#believeMiddle();
      return;
    }
    this.#bias = { ms, error: known };
    if (t > until) this.#anchor = null;
  }

  #judge(fit) {
    const { ms, error } = this.#bias ?? { ms: 0, error: middleError(fit) - fit.noise };
    return { ...fit, offset: fit.offset + ms, error: fit.noise + error };
  }

  #fitNow(samples, t) { return this.fit(samples, t, this.#belief, this.#line?.grain ?? 0.1); }

  // The widest corridor through the proofs of `samples`: { offset at local time t, skew, noise, width, grain, skewDoubt }.
  // `grain` is how far the pings along the walls lie apart, as the fit before found it: 0.1 ms on Wi-Fi, 1 ms on LTE.
  fit(samples, t, belief, grain) {
    const above = (s, skew) => s.hi + (skew + AGE_SLACK) * (t - s.t0);
    const below = (s, skew) => s.lo + (skew - AGE_SLACK) * (t - s.t3);
    let hi, lo;
    const score = skew => {
      hi = Infinity; lo = -Infinity;
      for (const s of samples) {
        hi = Math.min(hi, above(s, skew));
        lo = Math.max(lo, below(s, skew));
      }
      return hi - lo - PULL * grain * ((skew - belief.skew) / belief.sd) ** 2;
    };
    // The width is concave in the skew, so a plain ternary search finds the top.
    let from = -SKEW_MAX, to = SKEW_MAX;
    while (to - from > 0.2e-6) {
      const third = (to - from) / 3;
      if (score(from + third) < score(to - third)) from += third; else to -= third;
    }
    const skew = (from + to) / 2;
    const top = score(skew);
    const furthest = end => { // the last slope towards `end` that is still possible, and the offset there
      let inside = skew;
      for (let i = 0; i < 8; i++) {
        const mid = (inside + end) / 2;
        if (score(mid) > top - TELL * grain) inside = mid; else end = mid;
      }
      score(inside);
      return { skew: inside, offset: (hi + lo) / 2 };
    };
    const left = furthest(-SKEW_MAX), right = furthest(SKEW_MAX);
    const swing = Math.abs(right.offset - left.offset) / 2;
    const highs = Float64Array.from(samples, s => above(s, skew)).sort();
    const lows = Float64Array.from(samples, s => -below(s, skew)).sort();
    // A wall may still be off from where a perfect ping would put it by about as much as the pings next to it lie apart.
    const k = Math.min(NEAR, samples.length - 1);
    const loose = (highs[k] - highs[0] + lows[k] - lows[0]) / k;
    return {
      offset: (highs[0] - lows[0]) / 2, skew, noise: 0.2 + swing + loose, width: highs[0] + lows[0],
      grain: Math.max(0.1, loose), skewDoubt: (right.skew - left.skew) / 2,
    };
  }

  // The gap closes at a steady rate and then stays closed, also when no pong ever comes again.
  #gapRate() { return Math.min(SLEW_MAX, Math.abs(this.#line.gap) / SLEW_TIME); }

  toHost(localMs) {
    const l = this.#line;
    if (!l) return localMs;
    const dt = localMs - l.at;
    let gap = l.gap;
    if (gap && dt > 0) gap = Math.sign(gap) * Math.max(0, Math.abs(gap) - this.#gapRate() * dt);
    return localMs + l.offset + l.skew * dt + gap;
  }

  toLocal(hostMs) {
    const l = this.#line;
    if (!l) return hostMs;
    const h = hostMs - l.at - l.offset; // host ms since `at`, on the fitted line
    if (l.gap) {
      const before = h - l.gap;
      if (before <= 0) return l.at + before / (1 + l.skew);
      const rate = this.#gapRate();
      const dt = before / (1 + l.skew - Math.sign(l.gap) * rate);
      if (dt < Math.abs(l.gap) / rate) return l.at + dt;
    }
    return l.at + h / (1 + l.skew);
  }

  get stats() {
    const l = this.#line;
    if (!l) return { offset: 0, rtt: 0, jitter: 0, skewPpm: 0, errorMs: 1000 }; // no Infinity: this travels as JSON
    const t = now();
    const last = trips(this.#samples.slice(-20));
    const pick = q => last[Math.floor(q * (last.length - 1))] ?? 0; // none right after pathChanged()
    const offset = this.toHost(t) - t;
    return {
      offset, rtt: pick(0.5), jitter: pick(0.9) - pick(0), skewPpm: l.skew * 1e6,
      // What is still being slewed is known exactly; without pongs the skew's own error adds up.
      errorMs: l.error + Math.abs(offset - l.offset - l.skew * (t - l.at)) + 5e-6 * (t - l.at),
    };
  }
}

const trip = s => s.hi - s.lo;
const trips = samples => Float64Array.from(samples, trip).sort();
const middleError = fit => fit.noise + UNEVEN * fit.width;

function isOther(before, change) {
  if (change < OTHER) return false;
  const t = trips(before);
  return change > Math.max(OTHER_SHARE * t[0], OTHER_UNREST * (t[t.length >> 1] - t[0]));
}

// The host is its own reference.
class HostClock {
  ready = true;
  onstep = null;
  stats = { offset: 0, rtt: 0, jitter: 0, skewPpm: 0, errorMs: 0 };
  start() {}
  stop() {}
  pathChanged() {}
  handle() {}
  toHost(localMs) { return localMs; }
  toLocal(hostMs) { return hostMs; }
}
