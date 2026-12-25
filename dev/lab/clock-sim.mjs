// Ten simulated minutes of a satellite's clock on a bad network, in a fraction of a second. Everything is seeded.
//
//   node dev/lab/clock-sim.mjs [seeds] [scenario | home | mobile | stress]      prints the numbers for the real clock and the simple ones
//
// Virtual time replaces performance.now and the timers while a run lasts, so the module under test is the real one.
// The error compares what the clock says with the truth, both for a time stamp read with now(): rounded down to 1 ms
// (Safari, Firefox) or 0.1 ms (Chrome), so on average half of that behind the real time.
import { fileURLToPath } from 'node:url';
import { Clock, answerPing } from '../../js/sync/clock.js';

const origin = performance.timeOrigin;
const BEACON = 102.4;

export const SCENARIOS = {
  laptop: { note: 'quiet Wi-Fi, 0.1 ms timer', tick: 0.1, skew: -20, jitter: [0.4, 0.4] },
  phone: { note: 'iPhone, 1 ms timer, usual Wi-Fi', skew: 35, jitter: [1.5, 2], stalls: [0.05, 30, 120], loss: 0.005 },
  spikes: { note: 'stalls of 100 to 300 ms one way or both, 3 % loss', skew: 80, jitter: [3, 4], stalls: [0.4, 100, 300], loss: 0.03 },
  powersave: { note: 'way to the phone waits for the beacon most of the time', skew: -80, jitter: [1.5, 2], sleepy: 0.7, stalls: [0.05, 50, 150], loss: 0.01 },
  crowded: { note: 'a queue that is rarely empty, more towards the phone', skew: 50, jitter: [3, 5], queue: [3, 9], stalls: [0.2, 50, 200], loss: 0.05 },
  warming: { note: '65 rising to 80 ppm in some minutes, wobble of 2 ppm', skew: 65, warm: 15, wobble: 2, jitter: [1.5, 2], stalls: [0.1, 50, 200], loss: 0.01 },
  hidden: { note: 'timers once a second', hidden: true, skew: -45, jitter: [1.5, 2], stalls: [0.1, 50, 200], loss: 0.01 },
  sleeper: { note: 'the phone sleeps six times, 40 ms to 90 s', skew: 80, jitter: [1.5, 2], stalls: [0.05, 50, 150], loss: 0.01,
    sleeps: [[60e3, 3e3], [130e3, 400], [200e3, 90e3], [350e3, 40], [420e3, 12e3], [500e3, 1e3]] },
  reload: { note: 'the host page reloads twice, its time is 3.4 ms and 900 ms off afterwards', skew: 30, jitter: [1.5, 2],
    stalls: [0.05, 50, 150], loss: 0.01, reloads: [[200e3, 3.4], [400e3, -900]] },
};

// Away from home. One leg of LTE costs about 13 ms down and 21 ms up, and the way up starts only every few ms (grant).
// base: [satellite to host, host to satellite]. moves: from then on the path is another one; `told` = the clock hears of
// it through pathChanged(). through TCP nothing is lost and nothing overtakes, so a lost packet holds up all behind it.
const LTE = { jitter: [6, 6], stalls: [0.1, 100, 500], loss: 0.01, skew: 30 };
const WIFI = { base: [1.2, 1.4], jitter: [1.5, 2], grant: [0, 0], tcp: false };
const RELAY = { base: [37, 29], jitter: [6, 6], grant: [8, 5], tcp: true };
export const MOBILE = {
  lte: { ...LTE, note: 'both on LTE, 72 ms there and back', base: [34, 38], grant: [8, 5] },
  satLte: { ...LTE, note: 'host on Wi-Fi, satellite on LTE', base: [23, 15], grant: [8, 0], skew: 60 },
  hostLte: { ...LTE, note: 'host on LTE, satellite on Wi-Fi', base: [15, 23], grant: [0, 8], skew: -60 },
  cells: { ...LTE, note: 'both on LTE, the cell changes three times: 45, 80, 48, 90 ms', base: [24, 21], grant: [8, 5],
    moves: [[150e3, { base: [43, 37] }], [320e3, { base: [28, 20] }], [470e3, { base: [38, 52] }]] },
  bloat: { ...LTE, note: 'somebody downloads: +150 ms on the way to the phone for 40 to 120 s, three times', base: [23, 15], grant: [8, 0],
    moves: [[120e3, { base: [23, 165] }], [160e3, { base: [23, 15] }], [250e3, { base: [23, 165] }], [370e3, { base: [23, 15] }],
      [450e3, { base: [23, 165] }], [530e3, { base: [23, 15] }]] },
  ocean: { note: 'both on LTE in Thailand, the TCP relay in Switzerland', ...RELAY, base: [283, 291], stalls: [0.4, 100, 300], skew: 45 },
  relay: { note: 'both on LTE through the TCP relay', ...RELAY, base: [40, 42], stalls: [0.4, 100, 300], skew: 45 },
  relayHome: { note: 'host on Wi-Fi, satellite on LTE, TCP relay', ...RELAY, stalls: [0.3, 100, 300], skew: -30 },
  switching: { note: 'direct, relay, direct, relay, direct; told', ...WIFI, stalls: [0.2, 100, 300], skew: 50,
    moves: [[120e3, RELAY, 'told'], [250e3, WIFI, 'told'], [350e3, RELAY, 'told'], [500e3, WIFI, 'told']] },
  untold: { note: 'the same, but nobody tells the clock', ...WIFI, stalls: [0.2, 100, 300], skew: 50,
    moves: [[120e3, RELAY], [250e3, WIFI], [350e3, RELAY], [500e3, WIFI]] },
  upgrade: { note: 'starts through the relay, direct after 4 s; told', ...RELAY, stalls: [0.1, 100, 300], skew: 50,
    moves: [[4e3, WIFI, 'told']] },
  wake: { note: 'sleeps and wakes up in another network, twice; told', ...WIFI, stalls: [0.1, 100, 300], skew: 50,
    sleeps: [[150e3, 20e3], [350e3, 5e3]], moves: [[170.3e3, RELAY, 'told'], [355.001e3, WIFI, 'told']] },
};

// Never used for tuning, only to see whether anything breaks.
export const STRESS = {
  loopback: { note: 'two pages on one computer', tick: 0.1, jitter: [0.05, 0.05], base: [0.05, 0.05] },
  phonehost: { note: 'both sides tell time in whole ms, round trips under 2 ms', hostTick: 1, skew: 40, base: [0.3, 0.3], jitter: [0.3, 0.3] },
  hot: { note: 'quiet Wi-Fi, but the skew runs from 0 to 60 ppm in minutes', tick: 0.1, warm: 60, jitter: [0.4, 0.4] },
  awful: { note: 'a third of all packets lost, stalls all the time', skew: -100, jitter: [6, 8], stalls: [1, 100, 500], loss: 0.33 },
  internet: { note: 'a detour of 40 ms, 6 ms longer on the way back', skew: 25, base: [17, 23], jitter: [3, 3], loss: 0.01 },
};

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Alternating spells with random lengths, as a sorted list of [from, to].
function spells(rnd, end, meanGap, lengthOf) {
  const out = [];
  for (let t = -Math.log(1 - rnd()) * meanGap; t < end;) {
    const len = lengthOf();
    out.push([t, t + len]);
    t += len - Math.log(1 - rnd()) * meanGap;
  }
  return out;
}
const spellAt = (list, t) => list.find(([a, b]) => t >= a && t < b);

export function simulate(name, { seed = 1, seconds = 600, ClockClass = Clock, trace = null } = {}) {
  const sc = { tick: 1, hostTick: 0.1, skew: 0, warm: 0, wobble: 0, base: [1.2, 1.4], loss: 0, sleeps: [], reloads: [], moves: [], grant: [0, 0],
    ...(SCENARIOS[name] || MOBILE[name] || STRESS[name]) };
  const rnd = random(seed * 7919 + name.length * 104729);
  const exp = mean => -Math.log(1 - rnd()) * mean;
  const end = seconds * 1000;

  // --- the two clocks, as functions of true time T
  const H0 = 5e6 + rnd() * 1e3, S0 = 9e5 + rnd() * 1e3;
  const awake = T => { let a = T; for (const [at, len] of sc.sleeps) a -= Math.min(Math.max(0, T - at), len); return a; };
  const TAU = 120e3, P = 90e3, phase = rnd() * 6.28;
  const drift = T => 1e-6 * (sc.skew * T + sc.warm * (T - TAU * (1 - Math.exp(-T / TAU)))
    + sc.wobble * P / 6.2832 * (Math.cos(phase) - Math.cos(phase + 6.2832 * T / P)));
  const sat = T => S0 + awake(T) - drift(T);  // so the skew the clock has to find is +skew
  const host = T => H0 + T + sc.reloads.reduce((sum, [at, by]) => sum + (T >= at ? by : 0), 0);
  const floor = (x, q) => Math.floor(x / q) * q;
  const satTick = sc.tick, hostTick = sc.hostTick;

  // --- the network
  const [every, shortest, longest] = sc.stalls || [0, 0, 0];
  const stall = () => every ? spells(rnd, end, 1000 / every, () => shortest + rnd() * (longest - shortest)) : [];
  const shared = stall();
  const lanes = [0, 1].map(dir => ({
    stalls: [...stall(), ...shared].sort((a, b) => a[0] - b[0]),
    queue: 0, queueMean: sc.queue?.[dir] || 0, last: 0, arrived: 0,
  }));
  const path = { base: sc.base, jitter: sc.jitter, grant: sc.grant, tcp: sc.tcp };
  const sleepy = sc.sleepy ? spells(rnd, end, 4000 * (1 - sc.sleepy) / sc.sleepy * 2, () => 2000 + exp(6000)) : [];
  let radioAwakeUntil = 0;
  const travel = (dir, T) => {
    if (rnd() < sc.loss) return null;
    const lane = lanes[dir];
    const mean = (rnd() < 0.1 ? 4 : 1) * path.jitter[dir] / 2;
    let t = T;
    if (path.grant[dir]) t = Math.ceil((t + 3.3) / path.grant[dir]) * path.grant[dir] - 3.3;
    t += path.base[dir] + exp(mean) + exp(mean); // two waits (for the air, for the page): the very quickest is rare
    if (lane.queueMean) { // a queue whose length wanders over about 300 ms
      const keep = Math.exp(-(T - lane.last) / 300);
      lane.queue = Math.abs(lane.queue * keep + lane.queueMean * (1 - keep) + (rnd() - 0.5) * 3 * lane.queueMean * Math.sqrt(1 - keep * keep));
      lane.last = T;
      t += lane.queue;
    }
    const hole = spellAt(lane.stalls, t);
    if (hole) t = hole[1] + rnd() * 3;
    if (path.tcp) t = lane.arrived = Math.max(t, lane.arrived);
    if (dir === 1 && t > radioAwakeUntil && spellAt(sleepy, t)) {
      t = Math.ceil(t / BEACON) * BEACON + 0.5 + exp(1);
      radioAwakeUntil = t + 15;
    }
    return t + exp(0.15) + (rnd() < 0.03 ? rnd() * 16 : 0); // the page is busy now and then
  };

  // --- events in true time
  const queue = [];
  const at = (T, side, run) => {
    const e = { T, side, run };
    let i = queue.length;
    while (i > 0 && queue[i - 1].T > T) i--;
    queue.splice(i, 0, e);
    return e;
  };
  let T = 0;
  const real = { now: performance.now, set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const satNow = () => floor(sat(T), satTick), hostNow = () => floor(host(T), hostTick);
  globalThis.setTimeout = (run, ms) => at(T + (sc.hidden ? Math.max(1000, Math.ceil(ms / 1000) * 1000) : ms) + rnd() * 2, 'sat', run);
  globalThis.clearTimeout = e => { const i = queue.indexOf(e); if (i >= 0) queue.splice(i, 1); };

  const steps = [];
  let pings = 0;
  const clock = new ClockClass({
    send(buf) {
      pings++;
      const there = travel(0, T);
      if (there !== null) at(there, 'host', () => {
        performance.now = hostNow;
        const pong = answerPing(buf, origin + hostNow());
        const epoch = new DataView(pong);
        epoch.setUint32(4, epoch.getUint32(4, true) + sc.reloads.filter(r => T >= r[0]).length, true);
        const back = travel(1, T);
        if (back !== null) at(back, 'sat', () => clock.handle(pong, origin + satNow()));
      });
    },
  });
  clock.onstep = delta => steps.push([T, delta]);

  const errors = [], signed = [], claims = [], rates = [], recovery = [], first = {};
  let readyAt = null, lastErr = null, quietUntil = 0;
  const jumps = [...sc.sleeps.map(([a, l]) => a + l), ...sc.reloads.map(r => r[0])];
  const LOOK = 20;
  const look = () => {
    if (T + LOOK < end) at(T + LOOK, 'look', look);
    if (!clock.ready || sc.sleeps.some(([a, l]) => T >= a && T < a + l)) { lastErr = null; return; }
    const err = clock.toHost(origin + sat(T) - satTick / 2) - (origin + host(T) - hostTick / 2);
    const stepped = steps.length && steps.at(-1)[0] >= T - LOOK;
    if (readyAt === null) { readyAt = T; first.ready = Math.abs(err); }
    if (T - readyAt < 3000) first.worst3 = Math.max(first.worst3 || 0, Math.abs(err));
    else first.at3 ??= Math.abs(err);
    if (jumps.length && T >= jumps[0]) { recovery.push([jumps.shift(), null]); }
    if (recovery.length && recovery.at(-1)[1] === null) {
      if (Math.abs(err) < 2) recovery.at(-1)[1] = T - recovery.at(-1)[0];
      quietUntil = T + 1000;
    }
    if (T > 3000 && T > quietUntil) { errors.push(Math.abs(err)); signed.push(err); claims.push(clock.stats.errorMs); }
    if (lastErr !== null && !stepped && T > quietUntil) rates.push(Math.abs(err - lastErr) / LOOK * 1e6);
    lastErr = err;
    trace?.(T, err, clock, origin + sat(T));
  };
  try {
    at(0, 'sat', () => clock.start());
    for (const [when, change, told] of sc.moves) at(when, 'sat', () => {
      Object.assign(path, change);
      if (told) clock.pathChanged?.();
    });
    at(LOOK, 'look', look);
    while (queue.length && queue[0].T < end) {
      const e = queue.shift();
      const nap = e.side === 'sat' && sc.sleeps.find(([a, l]) => e.T >= a && e.T < a + l);
      if (nap) { // delivered on waking up, if it is something the device itself was waiting for
        at(nap[0] + nap[1] + 0.01, 'sat', e.run);
        continue;
      }
      T = e.T;
      performance.now = satNow;
      e.run();
    }
    clock.stop();
  } finally {
    performance.now = real.now;
    globalThis.setTimeout = real.set;
    globalThis.clearTimeout = real.clear;
  }
  // What stays the same for the whole run is a matter for the microphone tuning; what is left wanders.
  const constant = signed.reduce((a, b) => a + b, 0) / signed.length;
  return { errors, constant, wander: signed.map(e => Math.abs(e - constant)), claims, rates, recovery: recovery.map(r => r[1]), steps, pings, readyMs: readyAt, first };
}

export function quantile(list, q) {
  if (!list.length) return NaN;
  const s = Float64Array.from(list).sort();
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

export function summary(name, { seeds = 3, ...options } = {}) {
  const runs = Array.from({ length: seeds }, (_, i) => simulate(name, { ...options, seed: i + 1 }));
  const all = key => runs.flatMap(r => r[key]);
  const errors = all('errors'), claims = all('claims');
  return {
    median: quantile(errors, 0.5), p95: quantile(errors, 0.95), worst: Math.max(...runs.map(r => quantile(r.errors, 1))),
    constant: runs.reduce((n, r) => n + r.constant, 0) / seeds,
    wander95: quantile(all('wander'), 0.95), wanderMax: Math.max(...runs.map(r => quantile(r.wander, 1))),
    ready: Math.max(...runs.map(r => r.readyMs)), at3: Math.max(...runs.map(r => r.first.at3)),
    honest: errors.filter((e, i) => e <= claims[i]).length / errors.length, claim: quantile(claims, 0.5),
    honest60: runs.reduce((n, r) => n + r.errors.slice(0, 2850).filter((e, i) => e <= r.claims[i]).length, 0) / 2850 / seeds,
    early: quantile(runs.flatMap(r => r.errors.slice(0, 2850)), 0.95),
    rate95: quantile(all('rates'), 0.95), rateMax: Math.max(...runs.map(r => quantile(r.rates, 1))),
    steps: runs.reduce((n, r) => n + r.steps.length, 0) / seeds,
    recover: all('recovery').length ? Math.max(...all('recovery').map(x => x ?? Infinity)) : null,
    pings: runs[0].pings / (options.seconds || 600),
  };
}

// The usual way: believe the quickest of the last n pings. Everything around the fit is the same.
export const simple = n => class extends Clock {
  fit(samples) {
    const best = samples.slice(-n).reduce((a, b) => b.hi - b.lo <= a.hi - a.lo ? b : a);
    return { offset: (best.hi + best.lo) / 2, skew: 0, noise: 0.5, width: best.hi - best.lo, grain: 0.1, skewDoubt: 50e-6 };
  }
};

// The step between: a straight line through the quickest quarter of the pings of the last 40 s.
export class LineFit extends Clock {
  fit(samples, t) {
    const recent = samples.filter(s => t - s.t3 < 40_000);
    const best = recent.sort((a, b) => (a.hi - a.lo) - (b.hi - b.lo)).slice(0, Math.max(3, recent.length >> 2));
    let n = 0, x = 0, y = 0, xx = 0, xy = 0;
    for (const s of best) {
      const dt = s.t3 - t, o = (s.hi + s.lo) / 2;
      n++; x += dt; y += o; xx += dt * dt; xy += dt * o;
    }
    const spread = n * xx - x * x;
    const skew = spread > n * n * 4e6 ? (n * xy - x * y) / spread : 0; // needs a few seconds before a slope means much
    return { offset: (y - skew * x) / n, skew, noise: 0.5, width: best[0].hi - best[0].lo, grain: 0.1, skewDoubt: 20e-6 };
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const seeds = +process.argv[2] || 3;
  const sets = { home: SCENARIOS, mobile: MOBILE, stress: STRESS };
  const which = process.argv[3];
  const names = !which ? Object.keys({ ...SCENARIOS, ...MOBILE, ...STRESS }) : sets[which] ? Object.keys(sets[which]) : [which];
  const methods = { corridor: Clock, 'simple 8': simple(8), 'simple 20': simple(20), 'line fit': LineFit };
  const f = (x, d = 2) => (x === null ? '–' : x.toFixed(d)).padStart(8);
  console.log('scenario   method      median     p95   worst | constant wander95     max | ready ms  at 3 s | p95 60 s | claimed  honest  in 60 s | rate p95     max |  steps recover pings/s');
  for (const name of names) for (const [label, ClockClass] of Object.entries(methods)) {
    const s = summary(name, { seeds, ClockClass });
    console.log(`${name.padEnd(10)} ${label.padEnd(9)}${f(s.median, 3)}${f(s.p95, 3)}${f(s.worst)} |${f(s.constant)}${f(s.wander95)}${f(s.wanderMax)}  |${f(s.ready, 0)}${f(s.at3)} |${f(s.early)}  |${f(s.claim)}${f(s.honest)}${f(s.honest60)} |${f(s.rate95, 0)}${f(s.rateMax, 0)} |${f(s.steps, 1)}${f(s.recover, 0)}${f(s.pings, 1)}`);
  }
}
