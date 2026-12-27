// The player and its worklet on a make-believe sound card and in make-believe time: whole minutes in a moment, every
// browser's own idea of a time stamp, and always the same result. What only a real browser can show (Opus, real clocks,
// real gaps) is in dev/lab/player*.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePacket, CODEC_PCM, FLAG_START } from '../../js/net/packet.js';

const FRAME = 480;
let time = 1000; // virtual ms, what performance.now() says
let whole = false;  // Safari cuts its time down to whole ms
function asSafari(yes) {
  whole = yes;
  Object.defineProperty(navigator, 'audioSession', { value: yes ? { type: 'playback' } : undefined, configurable: true });
}
performance.now = () => whole ? Math.floor(time) : time;
Date.now = () => Math.floor(performance.timeOrigin + time);

// ---- the worklet's world ---------------------------------------------------------------------------------------------
let Processor = null;
globalThis.sampleRate = 48000;
globalThis.currentFrame = 0;
let nextPort = null;
globalThis.AudioWorkletProcessor = class { constructor() { this.port = nextPort; } };
globalThis.registerProcessor = (_, c) => { Processor = c; };
await import('../../js/audio/player-worklet.js');
const { Player, OutputClock } = await import('../../js/audio/player.js');

globalThis.AudioWorkletNode = class {
  constructor(ctx, name, options) {
    const inside = { postMessage: m => ctx.toPage.push(structuredClone(m)) };
    nextPort = inside;
    globalThis.sampleRate = ctx.sampleRate;
    ctx.processor = new Processor(options);
    this.port = { postMessage: m => inside.onmessage({ data: structuredClone(m) }) };
    ctx.node = this;
  }
  connect() {} disconnect() {}
};

// A small repeatable random, so a failure can be looked at twice.
function dice(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }

// One device. `browser` decides what the page is told; `heardAt` is the truth.
class Card {
  constructor({ rate = 48000, block = 256, ppm = 20, latency = 30, browser = 'chrome', seed = 1 } = {}) {
    Object.assign(this, { sampleRate: rate, block, browser, latency, state: 'running', frame: 0, toPage: [], out: [], toldLatency: latency });
    this.k = 1 + ppm * 1e-6;
    this.begin = time + 5;
    this.random = dice(seed);
    this.audioWorklet = { addModule: async () => {} };
    this.destination = {};
    this.stamp = { contextTime: 0, performanceTime: 0 };
    this.L = new Float32Array(128); this.R = new Float32Array(128);
  }
  get currentTime() { return this.frame / this.sampleRate; }
  get outputLatency() { return this.browser === 'old safari' ? undefined : this.toldLatency / 1000; }
  get due() { return this.state === 'running' ? this.begin + this.frame / this.sampleRate * 1000 * this.k : Infinity; }
  heardAt(frame) { return this.begin + frame / this.sampleRate * 1000 * this.k + this.latency; }

  getOutputTimestamp() {
    if (this.browser === 'firefox') return { contextTime: Math.max(0, this.currentTime - this.latency / 1000), performanceTime: time - this.latency };
    return this.stamp;
  }

  render() {
    const noise = (this.random() - 0.5) * 0.1;
    const s = this.frame / this.sampleRate;
    if (this.browser === 'chrome') this.stamp = { contextTime: Math.max(0, s - this.latency / 1000), performanceTime: time + noise };
    globalThis.sampleRate = this.sampleRate;
    for (let q = 0; q < this.block; q += 128) {
      globalThis.currentFrame = this.frame + q;
      this.L.fill(0); this.R.fill(0);
      this.processor.process([], [[this.L, this.R]]);
      for (let i = 0; i < 128; i++) this.out.push(this.L[i]);
    }
    this.frame += this.block;
    time += 0.05;
    for (const m of this.toPage.splice(0)) this.node.port.onmessage({ data: m });
  }
}

// WebKit's way from the audio thread to the speaker, step by step as in its source (see player.js): the sound card asks the
// GPU process, that one takes from a ring and wakes the page's process, which first stores what it rendered last time and
// then renders anew. Counted in quanta of 128 frames, -1 = silence nobody rendered.
//   first: frames per callback at the beginning, late: callbacks before the page's process may render
class WebKitCard extends Card {
  constructor(o = {}) {
    super({ latency: 12, block: 128, browser: 'safari', ...o });
    Object.assign(this, { late: o.late ?? 0, small: this.block, block: o.first ?? this.block, asked: 0, wanted: 0, stored: 0, underruns: 0 });
    Object.assign(this, { ring: [], fifo: [], when: [], busy: -Infinity, work: null, position: 0, woken: 0 });
  }
  get cardDue() { return this.begin + this.asked * 128 / this.sampleRate * 1000 * this.k; }
  get due() { return this.state !== 'running' ? Infinity : this.work === null ? this.cardDue : Math.min(this.cardDue, Math.max(this.busy, time)); }
  heardAt(frame) { return this.when[Math.floor(frame / 128)] + frame % 128 / this.sampleRate * 1000; }
  stall(ms) { this.busy = time + ms; }

  getOutputTimestamp() {
    const contextTime = Math.min(this.position * 128 / this.sampleRate, this.currentTime);
    return { contextTime: this.browser === 'old safari' ? contextTime / this.sampleRate : contextTime, performanceTime: Math.floor(this.woken) };
  }

  render() {
    if (this.work !== null && this.busy <= this.cardDue) {
      const n = this.work;
      this.work = null;
      this.quanta(n);
      this.wake();
      return;
    }
    const n = this.block / 128, ms = 128 / this.sampleRate * 1000;
    if (this.ring.length >= n) this.ring.splice(0, n).forEach((q, i) => { if (q >= 0) this.when[q] = this.cardDue + (n + i) * ms + this.latency; });
    else this.underruns++;
    this.asked += n;
    this.wanted += n;
    if (this.work === null) this.wake();
  }

  wake() {
    const n = this.wanted;
    if (!n) return;
    this.wanted = 0;
    this.position = this.stored;
    this.woken = time;
    const got = this.fifo.splice(0, n);
    this.ring.push(...got, ...Array(n - got.length).fill(-1));
    this.stored += n;
    if (this.late > 0) { this.late--; return; }
    const need = Math.max(0, n > this.fifo.length ? n - this.fifo.length : 0);
    if (time < this.busy) this.work = need; else this.quanta(need);
  }

  quanta(n) {
    globalThis.sampleRate = this.sampleRate;
    for (; n > 0; n--) {
      globalThis.currentFrame = this.frame;
      this.L.fill(0); this.R.fill(0);
      this.processor.process([], [[this.L, this.R]]);
      for (let i = 0; i < 128; i++) this.out.push(this.L[i]);
      this.fifo.push(this.frame / 128);
      this.frame += 128;
      if (n > 1 && this.random() < 0.5) this.deliver(); // the page is quick and looks into the middle of a callback
    }
    time += 0.05;
    this.deliver();
  }
  deliver() { for (const m of this.toPage.splice(0)) this.node.port.onmessage({ data: m }); }
}

const honest = { ready: true, toHost: l => l, toLocal: h => h };
// What the Clock makes of time stamps cut to whole ms: the middle between "never cut" and "always cut by one".
const honestWhole = { ready: true, toHost: l => l + 0.5, toLocal: h => h - 0.5 };
const origin = performance.timeOrigin;

// 125 ms apart, in the middle of a packet
const pulse = i => { const t = i % 6000 - 2000; return Math.abs(t) > 200 ? 0 : 0.5 * Math.exp(-((t / 30) ** 2)) * Math.cos(t * 0.33); };
const tone = i => 0.35 * Math.sin(i * 0.0288) + 0.25 * Math.sin(i * 0.0434 + 1);

// Plays `seconds` of `signal`. transit(seq, sentAt) → ms on the way, null = lost, or an array for several copies.
// next: { at, seq, signal, overlap }: somebody else plays from ms `at` on, numbered from `seq`; the first one is only told
// `overlap` ms later.
async function play({ card, clock, signal = pulse, seconds, delay = 200, transit = () => 5, at = {}, flags = {}, settle = 400, next: second = null }) {
  asSafari(card.browser.includes('safari'));
  clock ??= whole ? honestWhole : honest;
  const player = new Player({ ctx: card, clock });
  await player.init();
  player.delay = delay;
  const stats = [], levels = [];
  player.onstats = s => stats.push({ at: time, ...s });
  player.onlevel = l => levels.push({ at: time, ...l });
  const pre = time + settle, air = [];
  for (; card.due < pre;) { time = card.due; card.render(); }
  const t0 = time;
  const feed = (signal, from, first, count, extra = {}) => {
    for (let n = 0; n < count; n++) {
      const seq = first + n, i16 = new Int16Array(2 * FRAME);
      for (let i = 0; i < FRAME; i++) i16[2 * i] = i16[2 * i + 1] = Math.round(signal(n * FRAME + i) * 32767);
      const sent = t0 + from + (n + 1) * 10;
      const way = transit(seq, sent - t0);
      const buf = encodePacket({ seq, pts: origin + t0 + from + n * 10, frames: FRAME, flags: n === 0 || extra[seq] || 0, data: i16 }, { codec: CODEC_PCM });
      for (const ms of way === null ? [] : [way].flat()) air.push({ at: sent + ms, buf });
    }
  };
  if (second) {
    feed(signal, 0, 0, Math.ceil((second.at + second.overlap) / 10), flags);
    feed(second.signal, second.at, second.seq, Math.floor(seconds * 100 - second.at / 10));
  } else feed(signal, 0, 0, seconds * 100, flags);
  air.sort((a, b) => a.at - b.at);
  const jobs = Object.entries(at).map(([ms, fn]) => ({ at: t0 + +ms, fn })).sort((a, b) => a.at - b.at);
  const end = t0 + seconds * 1000 + delay + 300;
  while (time < end) {
    const next = Math.min(card.due, air[0]?.at ?? Infinity, jobs[0]?.at ?? Infinity, end);
    time = Math.max(time, next);
    if (jobs[0]?.at <= time) jobs.shift().fn({ player, card });
    else if (air[0]?.at <= time) player.push(air.shift().buf);
    else if (card.due <= time) card.render();
  }
  player.stop();
  return { player, card, stats, levels, t0, out: Float32Array.from(card.out) };
}

// Where each pulse came out against where it belongs, in ms.
function pulsesOf({ card, out, t0 }, delay) {
  const half = Math.round(card.sampleRate * 0.004), found = [];
  for (let i = half; i < out.length - half; i++) {
    if (Math.abs(out[i]) < 0.2) continue;
    let e = 0, m = 0;
    for (let j = i - half / 2; j < i + half * 1.5; j++) { const v = out[Math.round(j)] ** 2; e += v; m += v * Math.round(j); }
    const at = card.heardAt(m / e) - t0 - delay;
    const k = Math.round((at * 48 - 2000) / 6000);
    found.push({ k, off: at - (k * 6000 + 2000) / 48 });
    i += half * 2;
  }
  return found;
}
const worst = list => Math.max(...list.map(p => Math.abs(p.off)));
const bend = (out, from = 0, to = out.length) => { let top = 0; for (let i = from + 1; i < to - 1; i++) top = Math.max(top, Math.abs(out[i - 1] - 2 * out[i] + out[i + 1])); return top; };
const NATURAL = 0.00078; // the sharpest bend the tone itself has

test('every browser: the first sound is in its place, and so is every one after it', async () => {
  for (const [o, limit] of [
    [{ browser: 'chrome' }, 0.1], [{ browser: 'chrome', rate: 44100, block: 384, ppm: -80 }, 0.1],
    [{ browser: 'firefox', latency: 22 }, 0.5],
    // Safari: its clock's whole ms are the limit. Started at once or with a gap, a Mac, a Bluetooth speaker, before 17.5.
    [{ browser: 'safari' }, 0.6], [{ browser: 'safari', late: 3 }, 0.6], [{ browser: 'safari', block: 256, late: 1 }, 0.6],
    [{ browser: 'safari', latency: 170, block: 512, rate: 44100 }, 0.6], [{ browser: 'old safari', latency: 10, late: 2 }, 0.6],
  ]) {
    const card = o.browser.includes('safari') ? new WebKitCard(o) : new Card(o);
    const found = pulsesOf(await play({ card, seconds: 8, delay: 400 }), 400);
    assert.equal(found.length, 64, JSON.stringify(o));
    assert.ok(worst(found) < limit, `${JSON.stringify(o)}: ${worst(found)}`);
  }
});

test('iPhone: begins with 256 frames and goes on with 128, and a stalled audio thread makes it late for good', async () => {
  Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
  try {
    const card = new WebKitCard({ first: 256, late: 4 });
    const at = {
      1000: ({ card }) => { card.block = card.small; },
      4000: ({ card }) => card.stall(6), 7000: ({ card }) => card.stall(12), 10000: ({ card }) => card.stall(25),
      13000: ({ card }) => card.stall(12), // not longer than the one before: nothing gets later in the other process
    };
    const r = await play({ card, seconds: 17, delay: 400, at });
    assert.ok(card.underruns > 5, `the stalls were none: ${card.underruns}`);
    const found = pulsesOf(r, 400), calm = found.filter(p => {
      const ms = p.k * 125;
      return ms < 400 || [1000, 4000, 7000, 10000, 13000].every(s => ms < s - 500 || ms > s + 1000) && ms > 1500;
    });
    assert.ok(calm.length > 60, String(calm.length));
    assert.ok(worst(calm) < 0.8, calm.filter(p => Math.abs(p.off) >= 0.8).map(p => `${p.k * 125}: ${p.off.toFixed(2)}`).join(', '));
    const d = r.player.diagnose();
    assert.equal(d.rule, 'safari');
    assert.equal(d.backlog, card.ring.length * 128);
  } finally { delete navigator.maxTouchPoints; }
});

test('diagnose: flat, small, and true', async () => {
  const seen = [];
  const r = await play({
    card: new WebKitCard({ block: 256, latency: 14 }), seconds: 4, delay: 300, transit: seq => seq === 100 ? null : 5,
    at: { 500: ({ player }) => { player.trim = 2; }, 3500: ({ player }) => seen.push(player.diagnose()) },
  });
  const [d] = seen;
  assert.ok(JSON.stringify(d).length < 900, String(JSON.stringify(d).length));
  assert.ok(Object.values(d).every(v => v === null || ['number', 'string', 'boolean'].includes(typeof v)), JSON.stringify(d));
  assert.deepEqual([d.rate, d.state, d.rule, d.block, d.backlog, d.stalls, d.delay, d.trim, d.decoder, d.lost, d.playing], [48000, 'running', 'safari', 256, 256, 0, 300, 2, 'pcm', 1, 'playing']);
  assert.equal(d.outputLatency, 14);
  assert.ok(Math.abs(d.correction - 14 - 4 * 256 / 48) < 0.001, String(d.correction));
  assert.ok(d.stampSpread < 0.4 && d.stampAge >= 0 && d.stampAge < 2, JSON.stringify(d));
  assert.equal(r.player.diagnose().rule, 'safari'); // still answers after the end
});

test('wrong clocks: offset and skew of the host time do not show', async () => {
  const t = time;
  const clock = { ready: true, toHost: l => l + 5000 + (l - origin - t) * 80e-6 };
  // The packets carry honest time, so this clock lies by 5 s and more: the pulses have to come 5 s early. Too early to
  // play at all, unless the delay makes up for it.
  const r = await play({ card: new Card({}), clock, seconds: 6, delay: 5200 });
  const found = pulsesOf(r, 200);
  assert.ok(found.length >= 47);
  assert.ok(Math.abs(found[0].off) < 0.2 && Math.abs(found.at(-1).off + 0.48) < 0.2, `${found[0].off} … ${found.at(-1).off}`);
});

test('packets twice, in any order, late by half a delay: nothing to hear', async () => {
  const random = dice(7);
  const r = await play({ card: new Card({}), signal: tone, seconds: 10, delay: 400, transit: () => [30 + random() * 250, 30 + random() * 300] });
  const s = r.stats.at(-1);
  assert.equal(s.lost, 0);
  assert.equal(s.late, 0);
  assert.ok(bend(r.out, 60000, 440000) < NATURAL * 1.2);
});

test('lost packets are bridged without a click', async () => {
  const random = dice(3);
  const r = await play({ card: new Card({}), signal: tone, seconds: 20, transit: () => random() < 0.05 ? null : 5 });
  assert.ok(r.stats.at(-4).lost > 60);
  assert.ok(bend(r.out, 40000, 900000) < NATURAL * 6, String(bend(r.out, 40000, 900000) / NATURAL));
});

test('a stall longer than the delay: fades, stays quiet, comes back in the right place', async () => {
  const o = { seconds: 8, delay: 300, transit: (_, at) => at > 3000 && at < 3700 ? 3700 - at + 40 : 40 };
  const r = await play({ card: new Card({}), signal: tone, ...o });
  assert.ok(bend(r.out) < NATURAL * 6, String(bend(r.out) / NATURAL));
  const p = pulsesOf(await play({ card: new Card({}), ...o }), 300);
  assert.ok(p.some(x => x.k < 24) && p.some(x => x.k > 32) && p.length < 64);
  assert.ok(worst(p.filter(x => x.k > 32)) < 0.1);
});

test('the longest delay fits, and changing to it and back does not click', async () => {
  const at = { 3000: ({ player }) => { player.delay = 2000; }, 6000: ({ player }) => { player.delay = 250; }, 8000: ({ player }) => { player.trim = 3; } };
  const r = await play({ card: new Card({}), signal: tone, seconds: 12, delay: 250, at });
  assert.ok(bend(r.out, 30000, 500000) < NATURAL * 3, String(bend(r.out, 30000, 500000) / NATURAL));
  const p = pulsesOf(await play({ card: new Card({}), seconds: 12, delay: 2000 }), 2000);
  assert.equal(p.length, 96);
  assert.ok(worst(p) < 0.1);
});

test('needMs: one stall a minute is forgiven, one every few seconds is not, single stragglers never count', async () => {
  const stallEvery = every => (_, at) => { const t = at % every; return 50 + (t < 300 && at > 2000 ? 300 - t : 0); };
  const need = async transit => (await play({ card: new Card({}), seconds: 100, delay: 600, transit })).stats.filter(s => s.needMs).map(s => s.needMs);
  const calm = await need(() => 50);
  const base = Math.max(...calm);
  assert.ok(base > 95 && base < 115, String(base)); // 10 packet + 50 way + 30 card + a block + safety
  const rare = await need(stallEvery(60000));
  assert.ok(rare.at(-1) < base + 20 && rare.slice(40).every(v => v < base + 20), `one a minute: ${Math.max(...rare.slice(40))}`);
  const often = await need(stallEvery(5000));
  assert.ok(often.slice(80).every(v => v > base + 230), `every 5 s: ${Math.min(...often.slice(80))}`);
  const single = await need(seq => seq % 400 === 399 ? 450 : 50);
  assert.ok(single.at(-1) < base + 20, `single: ${single.at(-1)}`);
});

// The longest silence between two moments, in ms, and whether anything clicks there.
function between(r, from, to) {
  const { card, out, t0 } = r, frameOf = ms => Math.round((ms + t0 - card.heardAt(0)) / 1000 / card.k * card.sampleRate);
  let quiet = 0, longest = 0;
  for (let i = frameOf(from); i < frameOf(to); i++) { quiet = Math.abs(out[i]) < 0.02 ? quiet + 1 : 0; longest = Math.max(longest, quiet); }
  return { silence: longest / card.sampleRate * 1000, bend: bend(out, frameOf(from), frameOf(to)) };
}

test('a new stream: the old one is heard until it begins, and an old packet does not clear the new one', async () => {
  const flags = { 300: FLAG_START };
  const r = await play({ card: new Card({}), signal: tone, seconds: 6, delay: 400, flags, transit: seq => seq === 299 ? 60 : seq === 300 ? [5, 900] : 5 });
  const { silence, bend } = between(r, 2900, 5900);
  assert.ok(silence < 12, `${silence} ms`); // packet 299 came after the new stream had begun: that one is missing
  assert.ok(bend < NATURAL * 6);
});

test('somebody else takes over: no silence, no click, and in its place from the first sound on', async () => {
  const other = i => 0.3 * Math.sin(i * 0.05 + 1);
  for (const [o, delay, at, overlap] of [
    [{}, 350, 3003.7, 30], [{ rate: 44100, block: 384 }, 110, 3008.1, 200], [{ browser: 'firefox' }, 1000, 2996, 0], [{}, 350, 3001, -200],
  ]) {
    const next = { at, seq: 550, overlap };
    const name = JSON.stringify([o, next]);
    const r = await play({ card: new Card(o), signal: tone, seconds: 6, delay, next: { ...next, signal: other } });
    const { silence, bend } = between(r, 2000 + delay, 5000 + delay);
    if (overlap >= 0) assert.ok(silence < 3, `${name}: ${silence} ms`);
    else assert.ok(silence < -overlap, `${name}: the first one stopped early, ${silence} ms`);
    assert.ok(bend < 0.0045, `${name}: ${bend}`); // the tone's own is 0.00075, a click has 0.1 and more
    const p = await play({ card: new Card(o), signal: () => 0, seconds: 6, delay, next: { ...next, signal: pulse } });
    const found = pulsesOf({ ...p, t0: p.t0 + at }, delay);
    assert.ok(found[0].k === 0, name);
    assert.ok(found.length > 20 && worst(found) < 0.5, `${name}: ${worst(found)}`);
  }
});

test('the host is reloaded and counts from 0 again: heard at once, also after a short stream, and the old one stays out', async () => {
  const other = () => 0.3;
  const GONE = 1200; // ms, quick for a page that loads again
  for (const at of [1500, 3000, 8000]) for (const isLost of [false, true]) {
    let second = false;
    const r = await play({
      card: new Card({}), signal: tone, seconds: at / 1000 + 4, delay: 350, next: { at, seq: 0, overlap: -GONE, signal: other },
      // Two old ones arrive only after the new stream has begun. The packet that says "starts" may be lost.
      transit: (seq, sent) => {
        if (seq === 0 && sent > 100) second = true;
        if (second) return seq === 0 && isLost ? null : 5;
        return [(at - GONE) / 10 - 1, (at - GONE) / 10 - 25].includes(seq) ? at + 200 - sent : 5;
      },
    });
    const { card, out, t0 } = r, level = ms => out[Math.round((ms + t0 - card.heardAt(0)) / 1000 / card.k * 48000)];
    const name = `after ${at} ms${isLost ? ', first packet lost' : ''}`;
    for (let ms = at + 350 + 45; ms < at + 3500; ms += 7) assert.ok(Math.abs(level(ms) - 0.3) < 0.01, `${name}: ${level(ms)} at ${ms - at}`);
  }
});

// 25 December, in a real room: something new was chosen after a while of silence, and nobody heard it for four seconds.
test('a new stream after a pause of any length is heard from its first sample', async () => {
  for (const pause of [500, 1600, 3000, 8000, 21_000]) {
    const at = 2000 + pause;
    const r = await play({ card: new Card({}), signal: tone, seconds: at / 1000 + 4, delay: 350, next: { at, seq: 450, overlap: -pause, signal: pulse } });
    const found = pulsesOf({ ...r, t0: r.t0 + at }, 350).filter(p => p.k > -1);
    assert.ok(found[0].k === 0, `after ${pause} ms: the first one heard is number ${found[0].k}`);
    assert.ok(found.length > 28 && worst(found) < 0.3, `after ${pause} ms: ${found.length}, ${worst(found)}`);
  }
});

test('two take over in the same moment: the last one is heard', async () => {
  const seen = [];
  const r = await play({
    card: new Card({}), signal: tone, seconds: 6, delay: 350, next: { at: 3000, seq: 550, overlap: 20, signal: () => 0.2 },
    at: { 3050: ({ player }) => {
      for (let n = 0; n < 200; n++) {
        const i16 = new Int16Array(2 * FRAME).fill(0.4 * 32767);
        player.push(encodePacket({ seq: 1000 + n, pts: seen.t0 + 3040 + n * 10, frames: FRAME, flags: n ? 0 : FLAG_START, data: i16 }, { codec: CODEC_PCM }));
      }
    } },
    ...{ settle: 400, transit: seq => { seen.t0 ??= origin + time; return seq > 552 ? null : 5; } },
  });
  const { card, out, t0 } = r, at = ms => out[Math.round((ms + t0 - card.heardAt(0)) / 1000 / card.k * 48000)];
  assert.ok(Math.abs(at(3500) - 0.4) < 0.01 && Math.abs(at(5000) - 0.4) < 0.01, `${at(3500)} ${at(5000)}`);
});

test('the phone sleeps for five seconds, and another speaker is chosen on the way', async () => {
  const sleep = ({ card }) => { card.state = 'suspended'; };
  const wake = ({ card }) => { card.begin = time - card.frame / card.sampleRate * 1000 * card.k; card.state = 'running'; card.woken = card.frame; };
  const r = await play({ card: new Card({}), seconds: 14, at: { 3000: sleep, 8000: wake } });
  const after = pulsesOf(r, 200).filter(x => x.k > 72);
  assert.ok(after.length > 36 && worst(after) < 0.3, `${after.length} ${worst(after)}`);

  // A Bluetooth speaker, 180 ms further away, that Chrome knows about.
  const swap = ({ card }) => { card.latency += 180; };
  const b = await play({ card: new Card({}), seconds: 8, delay: 400, at: { 3000: swap } });
  const late = pulsesOf(b, 400).filter(x => x.k > 34);
  assert.ok(late.length >= 28 && worst(late) < 0.3, `${late.length} ${worst(late)}`);
});

test('levels arrive when the sound does, and none of them while muted', async () => {
  const r = await play({ card: new Card({ latency: 150 }), seconds: 6, delay: 400, at: { 4000: ({ player }) => { player.muted = true; } } });
  const heard = pulsesOf({ ...r, out: r.out.slice(0) }, 400).slice(2, 20);
  for (const p of heard) {
    const at = r.t0 + 400 + (p.k * 6000 + 2000) / 48;
    const l = r.levels.find(l => l.at > at - 60 && l.peak > 0.2);
    assert.ok(l && l.at - at > -25 && l.at - at < 60, `pulse ${p.k}: ${l?.at - at}`);
  }
  assert.ok(r.levels.filter(l => l.at > r.t0 + 4400 && l.at < r.t0 + 5900).every(l => l.peak < 0.001));
});

test('playAt: the right moment, whatever the music, the delay and the volume are', async () => {
  const beep = Float32Array.from({ length: 480 }, (_, i) => pulse(i + 1760));
  const r = await play({
    card: new Card({}), signal: () => 0, seconds: 4,
    at: { 500: ({ player }) => { player.trim = 40; player.gain = 0; player.muted = true; }, 1000: ({ player }) => { for (let i = 0; i < 5; i++) player.playAt(beep, origin + time + 500 + i * 300); } },
  });
  const half = 200, at = [];
  for (let i = half; i < r.out.length - half; i++) {
    if (Math.abs(r.out[i]) < 0.2) continue;
    let e = 0, m = 0;
    for (let j = i - half / 2; j < i + half * 1.5; j++) { const v = r.out[j] ** 2; e += v; m += v * j; }
    at.push(r.card.heardAt(m / e) - r.t0 - 1000 - 5);
    i += half * 2;
  }
  assert.equal(at.length, 5);
  at.forEach((t, i) => assert.ok(Math.abs(t - 500 - i * 300) < 0.1, `${i}: ${t}`));
});

test('the size of a callback: right or silent, from the first sound on', async () => {
  for (const block of [128, 256, 512, 1024]) for (const late of [0, 3]) {
    const o = { block, late, latency: 14 };
    const r = await play({ card: new WebKitCard(o), seconds: 6, delay: 250, settle: 0 });
    const found = pulsesOf(r, 250);
    assert.ok(worst(found) < 0.8, `${JSON.stringify(o)}: ${found.filter(p => Math.abs(p.off) >= 0.8).map(p => `${p.k * 125}: ${p.off.toFixed(1)}`)}`);
    assert.ok(found[0].k * 125 < 900, `${JSON.stringify(o)}: silent until ${found[0].k * 125} ms`);
    assert.equal(r.player.diagnose().block, block);
  }
  // Chrome with callbacks of 128: reports come every 13 blocks, so currentTime moves in steps of 1664 and nothing else.
  const r = await play({ card: new Card({ block: 128 }), seconds: 4, delay: 250, settle: 0 });
  assert.ok(worst(pulsesOf(r, 250)) < 0.2 && r.player.diagnose().rule === 'chrome');
});

test('Safari works out timeOrigin anew whenever the wall clock is corrected: nothing moves', async () => {
  const real = performance.timeOrigin;
  let moved = 0;
  Object.defineProperty(performance, 'timeOrigin', { get: () => real + moved, configurable: true });
  try {
    const r = await play({ card: new WebKitCard(), seconds: 6, delay: 300, at: { 1500: () => { moved = 1; }, 3000: () => { moved = 4000; } } });
    const found = pulsesOf(r, 300);
    assert.ok(found.length >= 47 && worst(found) < 0.6, `${found.length} ${worst(found)}`);
  } finally { delete performance.timeOrigin; }
});

test('OutputClock: long and changing callbacks do not make Chrome look like another browser', () => {
  asSafari(false);
  const ctx = { sampleRate: 44100, currentTime: 0, outputLatency: 0.024 };
  const c = new OutputClock(ctx), start = time, rules = new Set();
  let frame = 0;
  for (let i = 0; i < 900; i++) {
    const size = 128 * [3, 6, 8, 8, 8, 8][Math.floor(i / 9) % 6];
    frame += 13 * 128;
    time = start + frame / 44.1;
    ctx.currentTime = 1 + frame / 44100;
    ctx.getOutputTimestamp = () => ({ contextTime: ctx.currentTime - 0.027, performanceTime: Math.round(time) }); // 3 ms on top, not a whole callback; and whole ms
    c.pace({ calls: 2, called: 2 * size, callAt: frame });
    c.sample();
    if (c.ready) rules.add(`${c.rule} ${c.extra}`);
  }
  assert.deepEqual([...rules], ['chrome 0']);
});

test('OutputClock: a saw-tooth of 5 ms is averaged out', () => {
  asSafari(false);
  const ctx = { sampleRate: 48000, currentTime: 0, outputLatency: 0.03 };
  const c = new OutputClock(ctx);
  const start = time;
  let bad = 0;
  for (let i = 0; i < 1800; i++) {
    const n = Math.floor(i * 13 / 2) * 256; // a report every 13 blocks, rendered in pairs
    time = start + n / 48;
    ctx.currentTime = 1 + (n + 256) / 48000;
    const saw = ((time / 1570) % 1 - 0.5) * 5.4;
    ctx.getOutputTimestamp = () => ({ contextTime: ctx.currentTime - 0.035, performanceTime: time + saw });
    c.sample();
    if (i > 300) bad = Math.max(bad, Math.abs(c.localAt(ctx.currentTime) - origin - time - 35));
  }
  assert.ok(bad < 0.5, String(bad));
});
