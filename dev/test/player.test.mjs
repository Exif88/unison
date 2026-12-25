// The player and its worklet on a make-believe sound card and in make-believe time: whole minutes in a moment, every
// browser's own idea of a time stamp, and always the same result. What only a real browser can show (Opus, real clocks,
// real gaps) is in dev/lab/player*.html.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodePacket, CODEC_PCM, FLAG_START } from '../../js/net/packet.js';

const FRAME = 480;
let time = 1000; // virtual ms, what performance.now() says
performance.now = () => time;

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
  constructor(ctx) {
    const inside = { postMessage: m => ctx.toPage.push(structuredClone(m)) };
    nextPort = inside;
    globalThis.sampleRate = ctx.sampleRate;
    ctx.processor = new Processor();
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
  // Safari hands over three blocks later than it says, see player.js.
  get hidden() { return this.browser.includes('safari') ? 3 * this.block / this.sampleRate * 1000 : 0; }
  heardAt(frame) { return this.begin + frame / this.sampleRate * 1000 * this.k + this.latency + this.hidden; }

  getOutputTimestamp() {
    if (this.browser === 'firefox') return { contextTime: Math.max(0, this.currentTime - this.latency / 1000), performanceTime: time - this.latency };
    return this.stamp;
  }

  render() {
    const noise = (this.random() - 0.5) * 0.1;
    const s = this.frame / this.sampleRate;
    if (this.browser === 'chrome') this.stamp = { contextTime: Math.max(0, s - this.latency / 1000), performanceTime: time + noise };
    if (this.browser === 'safari') this.stamp = { contextTime: s, performanceTime: Math.floor(time + 0.3 + noise) }; // whole ms
    if (this.browser === 'old safari') this.stamp = { contextTime: s / this.sampleRate, performanceTime: Math.floor(time) };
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

const honest = { ready: true, toHost: l => l, toLocal: h => h };
const origin = performance.timeOrigin;

// 125 ms apart, in the middle of a packet
const pulse = i => { const t = i % 6000 - 2000; return Math.abs(t) > 200 ? 0 : 0.5 * Math.exp(-((t / 30) ** 2)) * Math.cos(t * 0.33); };
const tone = i => 0.35 * Math.sin(i * 0.0288) + 0.25 * Math.sin(i * 0.0434 + 1);

// Plays `seconds` of `signal`. transit(seq, sentAt) → ms on the way, null = lost, or an array for several copies.
async function play({ card, clock = honest, signal = pulse, seconds, delay = 200, transit = () => 5, at = {}, flags = {} }) {
  const player = new Player({ ctx: card, clock });
  await player.init();
  player.delay = delay;
  const stats = [], levels = [];
  player.onstats = s => stats.push({ at: time, ...s });
  player.onlevel = l => levels.push({ at: time, ...l });
  const pre = time + 400, air = [];
  for (; card.due < pre;) { time = card.due; card.render(); }
  const t0 = time;
  for (let seq = 0; seq < seconds * 100; seq++) {
    const i16 = new Int16Array(2 * FRAME);
    for (let i = 0; i < FRAME; i++) i16[2 * i] = i16[2 * i + 1] = Math.round(signal(seq * FRAME + i) * 32767);
    const sent = t0 + (seq + 1) * 10;
    const way = transit(seq, sent - t0);
    const buf = encodePacket({ seq, pts: origin + t0 + seq * 10, frames: FRAME, flags: seq === 0 || flags[seq] || 0, data: i16 }, { codec: CODEC_PCM });
    for (const ms of way === null ? [] : [way].flat()) air.push({ at: sent + ms, buf });
  }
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
    [{ browser: 'firefox', latency: 22 }, 0.5], [{ browser: 'safari', latency: 9 }, 1], [{ browser: 'safari', latency: 170, block: 512 }, 1],
    [{ browser: 'old safari', latency: 10 }, 0.5],
  ]) {
    const found = pulsesOf(await play({ card: new Card(o), seconds: 8, delay: 400 }), 400);
    assert.equal(found.length, 64, JSON.stringify(o));
    assert.ok(worst(found) < limit, `${JSON.stringify(o)}: ${worst(found)}`);
  }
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

test('a new stream clears the old one, an old packet does not clear the new one', async () => {
  const flags = { 300: FLAG_START };
  const r = await play({ card: new Card({}), signal: tone, seconds: 6, delay: 400, flags, transit: seq => seq === 299 ? 60 : seq === 300 ? [5, 900] : 5 });
  const card = r.card;
  const frameOf = ms => Math.round((ms + r.t0 - card.heardAt(0)) / 1000 / card.k * 48000);
  const loud = (a, b) => { let m = 0; for (let i = frameOf(a); i < frameOf(b); i++) m = Math.max(m, Math.abs(r.out[i])); return m; };
  assert.ok(loud(2900, 3000) > 0.5);
  assert.ok(loud(3080, 3390) < 0.001, `old sound goes on: ${loud(3080, 3390)}`);
  assert.ok(loud(3420, 3500) > 0.5);
  assert.ok(loud(4400, 4500) > 0.5);
  assert.ok(bend(r.out) < NATURAL * 6);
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

test('OutputClock: a saw-tooth of 5 ms is averaged out', () => {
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
