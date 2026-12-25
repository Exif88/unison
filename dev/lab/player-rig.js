// A room in one page: a sender with a bad Wi-Fi, several Players with their own contexts and their own wrong clocks, and
// a tap behind each one that says what really came out and when.
import { Player } from '../../js/audio/player.js';
import { encodePacket, CODEC_OPUS, CODEC_PCM, FLAG_START } from '../../js/net/packet.js';
import { now } from '../../js/time.js';

const RATE = 48000, FRAME = 480;
export const wait = ms => new Promise(r => setTimeout(r, ms));

// Host time as a satellite would know it, off by a fixed offset and a skew. The skew runs from the start of the test.
// `error` is what the clock has not understood yet: it may be changed on the way, as a real one corrects itself.
export function fakeClock({ offset = 0, ppm = 0, error = 0 } = {}) {
  const zero = now(), k = 1 + ppm * 1e-6;
  const truth = l => zero + offset + (l - zero) * k;
  return {
    ready: true, error, stats: {}, truth,
    toHost(l) { return truth(l) + this.error; },
    toLocal(h) { return zero + (h - this.error - zero - offset) / k; },
  };
}

export const PULSE_EVERY = 6000, PULSE_AT = 2000;
// One short beep every 125 ms. It lies in the middle of a packet and is narrow enough to be placed to a fraction of a sample.
export function pulses(i) {
  const t = ((i % PULSE_EVERY) + PULSE_EVERY) % PULSE_EVERY - PULSE_AT;
  return Math.abs(t) > 200 ? 0 : 0.5 * Math.exp(-((t / 30) ** 2)) * Math.cos(2 * Math.PI * 2500 * t / RATE);
}
// Loud and low, so the smallest break in it stands out.
export function tone(i) { return 0.35 * Math.sin(2 * Math.PI * 220 * i / RATE) + 0.25 * Math.sin(2 * Math.PI * 331.7 * i / RATE + 1); }

async function ticker(ms) {
  const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms})`], { type: 'text/javascript' }));
  return new Worker(url);
}

// signal: sample index → value.
// net, per packet: base + up to `wide` ms, evenly; `jitter` ms of exponential tail; a share `loss` never comes; a share
// `spike` takes `spikeMs` longer; a share `twice` comes a second time, up to 80 ms later. tcp: true keeps the order, so
// one late packet holds up all behind it, and every `stallEvery` ms or so nothing moves for stallMs[0]..stallMs[1].
export async function room({ players, signal, seconds, delay = 350, capPpm = 0, events = [], bitrate = 160000 }) {
  const list = [];
  for (const o of players) list.push(await seat(o, delay));
  await wait(600);

  // The stream: pts in host time, which is plain local time here. A player's clock may differ from it only by what the
  // test gave it, and then its packets carry pts in that clock's host time.
  const t0 = now() + 50, slotMs = 10 * (1 + capPpm * 1e-6);
  const opusOut = [];
  const enc = new AudioEncoder({ output: c => { const b = new Uint8Array(c.byteLength); c.copyTo(b); opusOut.push(b); }, error: e => console.error(String(e)) });
  enc.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 2, bitrate, opus: { frameDuration: 10000 } });
  const LOOK = 312; // what the encoder's look-ahead shifts the decoded sound by; the capture side stamps for it, so do we
  const air = [];
  let made = 0, encoded = 0, gapUntil = 0, last = null, lastPcm = null, muteUntil = 0;
  const flags = new Set([0]);
  const api = { list, t0, slotMs, flag: () => flags.add(made), stall: ms => { gapUntil = now() + ms; }, silence: ms => { muteUntil = now() + ms; } };
  const due = events.map(e => ({ ...e }));

  const post = (p, codec, seq, data, prev) => {
    const lead = codec === CODEC_OPUS ? LOOK / 48 * (slotMs / 10) : 0;
    const pts = p.clock.truth(t0 + seq * slotMs - lead);
    const buf = encodePacket({ seq, pts, frames: FRAME, channels: 2, flags: flags.has(seq) ? FLAG_START : 0, data }, { codec, prev });
    if (Math.random() < p.net.loss) return;
    const n = p.net;
    const extra = n.jitter * -Math.log(1 - Math.random() * 0.999) / 2 + (Math.random() < (n.spike || 0) ? n.spikeMs : 0) + Math.random() * (n.wide || 0);
    let at = Math.max(now(), gapUntil) + n.base + extra;
    if (n.tcp) {
      p.nextStall ??= now() + n.stallEvery * Math.random();
      if (now() > p.nextStall) {
        p.freeAt = now() + n.stallMs[0] + Math.random() * (n.stallMs[1] - n.stallMs[0]);
        p.nextStall = now() + n.stallEvery * (0.5 + Math.random());
      }
      at = Math.max(at, p.lastAt || 0, p.freeAt || 0);
      p.lastAt = at;
    }
    air.push({ p, buf, at });
    if (Math.random() < (n.twice || 0)) air.push({ p, buf: buf.slice(0), at: at + Math.random() * 80 });
  };

  const worker = await ticker(2);
  const end = t0 + seconds * 1000;
  await new Promise(done => {
    worker.onmessage = () => {
      const t = now();
      for (const e of due) if (!e.done && t - t0 >= e.at) { e.done = true; e.do(api); }
      // A packet exists once its last sample has been captured.
      while (t0 + (made + 1) * slotMs <= t && t < end) {
        const f = new Float32Array(2 * FRAME), i16 = new Int16Array(2 * FRAME);
        const quiet = t < muteUntil;
        for (let i = 0; i < FRAME; i++) { const v = quiet ? 0 : signal(made * FRAME + i); f[i] = f[FRAME + i] = v; i16[2 * i] = i16[2 * i + 1] = Math.round(v * 32767); }
        if (!quiet) for (const p of list) if (p.o.codec !== 'opus') post(p, CODEC_PCM, made, i16, p.o.repair ? lastPcm : null);
        lastPcm = i16;
        const a = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: FRAME, numberOfChannels: 2, timestamp: made * 10000, data: f });
        enc.encode(a); a.close();
        made++;
      }
      while (opusOut.length) {
        const data = opusOut.shift();
        for (const p of list) if (p.o.codec === 'opus') post(p, CODEC_OPUS, encoded, data, last);
        last = data;
        encoded++;
      }
      air.sort((a, b) => a.at - b.at);
      while (air.length && air[0].at <= t) { const x = air.shift(); x.p.player.push(x.buf, t); x.p.pushed++; }
      if (t > end + delay + 700) done();
    };
  });
  worker.terminate();
  enc.close();
  settle(list);
  return { list, t0, slotMs };
}

// A player with its own context and a tap behind it.
export async function seat(o, delay) {
  const ctx = new AudioContext({ ...(o.rate ? { sampleRate: o.rate } : {}), latencyHint: 'interactive' });
  await ctx.audioWorklet.addModule(new URL('./player-tap.js', import.meta.url));
  const input = new GainNode(ctx), output = new GainNode(ctx), tap = new AudioWorkletNode(ctx, 'tap', { numberOfOutputs: 1 });
  input.connect(output); input.connect(tap); tap.connect(ctx.destination);
  // The offset is what makes them strangers: each one's host time is told by its own clock, off by its own amount.
  const clock = o.clock || fakeClock({ offset: 0, ppm: 0 });
  const player = new Player({ ctx, clock, mixNode: { input, output } });
  const p = { o, ctx, player, clock, blocks: [], holes: [], stamps: [], stats: [], levels: [], net: { base: 3, jitter: 0, loss: 0, ...o.net }, pushed: 0 };
  tap.port.onmessage = e => {
    p.blocks.push(e.data);
    p.holes.push(...e.data.holes);
    const s = ctx.getOutputTimestamp();
    if (s.contextTime > 0) p.stamps.push([s.contextTime, s.performanceTime + performance.timeOrigin]);
  };
  player.onstats = s => p.stats.push({ t: now(), ...s });
  player.onlevel = l => p.levels.push({ t: now(), ...l });
  await player.init();
  player.delay = o.delay ?? delay;
  player.trim = o.trim ?? 0;
  return p;
}

// Afterwards: everything that came out in one piece, and what time it was.
export function settle(list) {
  for (const p of list) { join(p); fit(p); }
  // A resampled context's stamps are too rough for a slope of their own. It is the same card, so the slope is known.
  const clean = list.find(p => p.noise < 0.5);
  if (clean) for (const p of list) if (p.noise >= 0.5) fit(p, clean.cardPpm / 1000);
}

function join(p) {
  const first = p.blocks[0].at, n = p.blocks.at(-1).at + 4096 - first;
  p.first = first;
  p.l = new Float32Array(n);
  p.r = new Float32Array(n);
  for (const b of p.blocks) { p.l.set(b.l, b.at - first); p.r.set(b.r, b.at - first); }
}

// Our own idea of when a context frame left the speaker: one straight line through the whole run, not the player's filter.
function fit(p, known) {
  const s = p.stamps.slice(5), n = s.length;
  const xs = s.map(a => a[0]), ys = s.map(a => a[1] - a[0] * 1000);
  const mx = xs.reduce((a, b) => a + b) / n, y0 = ys[0], my = ys.reduce((a, b) => a + b - y0, 0) / n;
  let xx = 0, xy = 0;
  for (let i = 0; i < n; i++) { xx += (xs[i] - mx) ** 2; xy += (xs[i] - mx) * (ys[i] - y0 - my); }
  const slope = known ?? xy / xx;
  p.noise = Math.max(...xs.map((x, i) => Math.abs(ys[i] - y0 - my - slope * (x - mx))));
  p.cardPpm = slope * 1000;
  p.localOf = frame => { const x = frame / p.ctx.sampleRate; return x * 1000 + y0 + my + slope * (x - mx); };
}

// Every pulse that came out: { k: which one, at: local ms, off: ms from where it should have been }
export function findPulses(p, { t0, slotMs }, { delay, trim = 0 }) {
  const sr = p.ctx.sampleRate, half = Math.round(sr * 0.004), out = [];
  for (let i = half; i < p.l.length - half; i++) {
    if (Math.abs(p.l[i]) < 0.12) continue;
    let top = i;
    for (let j = i; j < i + half && j < p.l.length; j++) if (Math.abs(p.l[j]) > Math.abs(p.l[top])) top = j;
    let e = 0, m = 0;
    for (let j = top - half; j <= top + half; j++) { const v = (p.l[j] || 0) ** 2; e += v; m += v * j; }
    const at = p.localOf(p.first + m / e);
    const sample = (at - delay - trim - t0) / slotMs * FRAME;
    const k = Math.round((sample - PULSE_AT) / PULSE_EVERY);
    out.push({ k, at, energy: e * 48000 / sr, off: at - (t0 + (k * PULSE_EVERY + PULSE_AT) / FRAME * slotMs + delay + trim) });
    i = top + half;
  }
  return out;
}

export function spread(values) {
  const v = [...values].sort((a, b) => a - b), a = values.map(Math.abs).sort((x, y) => x - y);
  const q = (l, f) => l.length ? +l[Math.min(l.length - 1, Math.floor(f * l.length))].toFixed(4) : null;
  return { n: v.length, median: q(v, 0.5), p95: q(a, 0.95), worst: a.length ? +a.at(-1).toFixed(4) : null };
}

// The largest bend in the signal per stretch of 10 ms: a click is a bend no low tone can have.
export function bends(p, from = 0, to = p.l.length) {
  let top = 0, where = 0;
  for (let i = Math.max(1, from); i < Math.min(to, p.l.length) - 1; i++) {
    const b = Math.abs(p.l[i - 1] - 2 * p.l[i] + p.l[i + 1]);
    if (b > top) { top = b; where = i; }
  }
  return { top, where };
}
