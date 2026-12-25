// Plays the stream so that the sample stamped `pts` leaves this device's speaker at host ms pts + delay + trim.
//
// Three clocks meet here: the sound card's (context frames), this device's (now()) and the host's. OutputClock below
// ties the first two together, the Clock handed in ties the last two. The page folds both into one straight line,
// "context frame f plays stream sample p", and hands it to the worklet about 30 times a second. The worklet keeps to it
// (player-worklet.js). Everything runs off the worklet's own messages and incoming packets, never off timers: this page
// may well be hidden.
import { RATE, FRAME } from '../config.js';
import { now } from '../time.js';
import { decodePacket, CODEC_OPUS, FLAG_START } from '../net/packet.js';

const SLOT_MS = FRAME / RATE * 1000;
const FRESH_START = 145;     // slots: half a ring further on, so a new stream never writes over the end of the old one
const PAUSE = 200;           // packets: a longer gap is an interruption, not loss
const HOLD_MS = 25;          // the time left at which a missing Opus packet is given up at the latest: decoding takes time
const ASLEEP_MS = 1500;      // no word from the audio thread for so long: it does not run
const SAFETY_MS = 4;

export class Player {
  onstats = null;
  onlevel = null;

  #ctx; #clock; #mix; #node = null; #output;
  #delay = 350; #trim = 0; #gain = 1; #muted = false;

  #stream = null;            // { slot, pts, ms }: the slot that starts at host time pts, and how long one lasts
  #seen = new Float64Array(2048).fill(-1);
  #high = -1;                // newest seq
  #start = -1;               // seq of the last packet that started a stream
  #lost = 0;
  #line = null;
  #heardAt = 0;              // when the worklet last spoke
  #asleep = true;

  #waiting = new Map();      // Opus packets not decoded yet, by seq
  #next = 0;                 // the one the decoder needs now
  #decoder = null;
  #prime = 0;

  constructor({ ctx, clock, mixNode = null }) {
    this.#ctx = ctx;
    this.#clock = clock;
    this.#mix = mixNode;
    this.#output = new OutputClock(ctx);
  }

  static canOpus() { return probe().then(p => p.ok); }

  async init() {
    const ctx = this.#ctx;
    const [p] = await Promise.all([probe(), ctx.audioWorklet.addModule(new URL('./player-worklet.js', import.meta.url))]);
    this.#prime = p.shift;
    const node = this.#node = new AudioWorkletNode(ctx, 'unison-player', { numberOfInputs: 0, outputChannelCount: [2] });
    node.port.onmessage = e => this.#tick(e.data);
    this.#volume();
    if (this.#mix) { node.connect(this.#mix.input); this.#mix.output.connect(ctx.destination); }
    else node.connect(ctx.destination);
  }

  get delay() { return this.#delay; }
  set delay(ms) { this.#delay = ms; this.#aim(true); }
  get trim() { return this.#trim; }
  set trim(ms) { this.#trim = ms; this.#aim(true); }
  get gain() { return this.#gain; }
  set gain(v) { this.#gain = Math.max(0, Math.min(1, v)); this.#volume(); }
  get muted() { return this.#muted; }
  set muted(v) { this.#muted = !!v; this.#volume(); }

  #volume() { this.#node?.port.postMessage({ t: 'vol', gain: this.#gain, muted: this.#muted }); }

  playAt(samples, hostMs) {
    const copy = Float32Array.from(samples);
    this.#node?.port.postMessage({ t: 'shot', samples: copy, at: hostMs }, [copy.buffer]);
  }

  stop() {
    if (!this.#node) return;
    this.#node.port.postMessage({ t: 'stop' });
    this.#node.port.onmessage = null;
    this.#node.disconnect();
    try { this.#mix?.output.disconnect(this.#ctx.destination); } catch {}
    this.#node = null;
    this.#decoder?.close();
    this.#decoder = null;
    this.#waiting.clear();
  }

  // ---- packets ---------------------------------------------------------------------------------------------------

  // The link's arrival time is not used: what counts is when the sound gets here, a busy page included.
  push(buf) {
    const p = decodePacket(buf);
    if (!p || !this.#node || !p.frames || p.frames % FRAME) return;
    // A sleeping audio thread would find all of it at once when it wakes up. Afterwards the stream simply starts anew.
    if (this.#ctx.state !== 'running' || now() - this.#heardAt > ASLEEP_MS) { this.#asleep = true; return; }

    const { seq, pts } = p;
    const behind = this.#high - seq;
    const starts = p.flags & FLAG_START && behind < 0;
    if (this.#asleep || !this.#stream || starts || Math.abs(pts - this.#ptsOf(seq)) > 5000) this.#restart(p);
    else if (behind < 0) {
      const gap = -behind - 1;
      if (gap && gap < PAUSE) this.#lost += gap;
      this.#high = seq;
    }

    const len = p.frames / RATE * 1000;
    if (p.prev && seq > this.#start) this.#take(seq - 1, pts - len, p.prev, p);
    this.#take(seq, pts, p.data, p);
    this.#drain();
  }

  // Roughly where a packet should lie, going by its number: tells a new host or a new stream from a late packet.
  #ptsOf(seq) { return this.#stream.pts + (seq - this.#high) * SLOT_MS; }

  #restart({ seq, pts }) {
    const slot = (this.#stream?.slot ?? 0) + FRESH_START;
    this.#stream = { slot, pts, ms: SLOT_MS };
    this.#high = this.#start = this.#next = seq;
    this.#seen.fill(-1);
    this.#asleep = false;
    this.#waiting.clear();
    this.#decoder?.close();
    this.#decoder = null;
    this.#line = null;
    this.#line = this.#aimAt();
    this.#node.port.postMessage({ t: 'floor', slot, line: this.#line });
  }

  // Every packet once, whichever way it came: directly, through the relay, or as the spare copy inside the next one.
  #take(seq, pts, data, { codec, channels, frames }) {
    if (this.#seen[seq % 2048] === seq || seq < this.#start) return;
    this.#seen[seq % 2048] = seq;
    if (seq < this.#high && this.#lost > 0) this.#lost--;
    const slot = this.#place(pts);
    if (codec === CODEC_OPUS) {
      if (seq >= this.#next) this.#waiting.set(seq, { slot, data, frames, since: now() });
      else this.#write(slot, null, 0); // too late, but it says something about the delay we need
      return;
    }
    const pcm16 = new Int16Array(data.buffer, 0, data.length >> 1);
    if (pcm16.length < frames * channels) return;
    for (let done = 0; done < frames; done += FRAME) {
      const pcm = new Float32Array(2 * FRAME);
      for (let i = 0; i < FRAME; i++) {
        const k = (done + i) * channels;
        pcm[i] = pcm16[k] / 32768;
        pcm[FRAME + i] = pcm16[k + channels - 1] / 32768;
      }
      this.#write(slot + done / FRAME, pcm, 0);
    }
  }

  // Which slot starts at pts. The stream's own pace is followed softly; a pts that is off by whole slots (a hole at the
  // source) moves on by whole slots, the rest melts away.
  #place(pts) {
    const s = this.#stream;
    const slot = Math.round(s.slot + (pts - s.pts) / s.ms);
    const steps = slot - s.slot;
    if (steps > 0) {
      const off = pts - s.pts - steps * s.ms;
      s.pts = pts - off * 0.9;
      s.ms = Math.max(SLOT_MS * 0.999, Math.min(SLOT_MS * 1.001, s.ms + 0.005 * off / steps));
      s.slot = slot;
    }
    return slot;
  }

  #write(slot, pcm, held) { this.#node?.port.postMessage({ t: 'data', slot, pcm, held }, pcm ? [pcm.buffer] : []); }

  // ---- Opus ------------------------------------------------------------------------------------------------------

  // Feeds the decoder in order. It remembers, so a packet that comes after its successor was decoded is of no use: one
  // that is missing is waited for as long as its time allows.
  #drain() {
    while (this.#waiting.size) {
      const e = this.#waiting.get(this.#next);
      if (!e) {
        let first = Infinity;
        for (const seq of this.#waiting.keys()) if (seq < first) first = seq;
        const missing = this.#waiting.get(first).slot - (first - this.#next);
        // With a long delay there is no need to cut it fine: what waits here is lost if the page is busy just then.
        if (this.#spare(missing) > Math.max(HOLD_MS, 0.3 * this.#delay) && this.#waiting.size < PAUSE) return;
        this.#next = first;
        continue;
      }
      this.#waiting.delete(this.#next++);
      this.#decode(e);
    }
  }

  // ms until the audio thread needs this slot
  #spare(slot) {
    const l = this.#line;
    if (!l) return 0;
    return (slot * FRAME - l.pos - (this.#ctx.currentTime * this.#ctx.sampleRate - l.frame) * l.rate) / 48;
  }

  // All that is here, decoded or not.
  #buffered() { return this.#stream && this.#line ? Math.max(0, this.#spare(this.#stream.slot + 1)) : 0; }

  #decode({ slot, data, frames, since }) {
    this.#decoder ??= new OpusDecoder(this.#prime, (s, pcm, held) => this.#write(s, pcm, held));
    if (!this.#decoder.decode(data, frames / FRAME, slot, now() - since)) { this.#decoder.close(); this.#decoder = null; }
  }

  // ---- time ------------------------------------------------------------------------------------------------------

  #tick(m) {
    this.#heardAt = now();
    if (this.#ctx.state === 'running') this.#output.sample();
    this.#drain();
    this.#aim(false);
    this.onlevel?.({ rms: m.rms, peak: m.peak, low: m.low });
    if (m.full) this.onstats?.({
      state: m.state, errorMs: m.errorMs, bufferMs: this.#buffered(), lost: this.#lost, late: m.late,
      outLatencyMs: this.#output.lead, needMs: m.needMs ? m.needMs + SAFETY_MS : 0, ratePpm: m.ratePpm,
    });
  }

  #aimAt() {
    const out = this.#output, clock = this.#clock, s = this.#stream;
    if (!out.ready || !clock.ready) return null;
    const sr = this.#ctx.sampleRate, t = this.#ctx.currentTime;
    const host = clock.toHost(out.localAt(t));
    const perSecond = clock.toHost(out.localAt(t + 1)) - host;
    const total = this.#delay + this.#trim;
    return {
      t: 'line', frame: t * sr, host, msPerFrame: perSecond / sr, lead: out.lead / 1000 * sr, total, jump: false,
      pos: s ? FRAME * (s.slot + (host - total - s.pts) / s.ms) : NaN,
      rate: s ? FRAME / s.ms * perSecond / sr : 1,
    };
  }

  #aim(jump) {
    if (!this.#node) return;
    const line = this.#aimAt();
    if (!line) return;
    // Corrections are tiny and steered. If our idea of the time itself made a step, creeping there would only take long.
    const old = this.#line;
    if (old && Math.abs(old.pos + (line.frame - old.frame) * old.rate - line.pos) > 96) jump = true;
    line.jump = jump;
    this.#line = line;
    this.#node.port.postMessage(line);
  }
}

// When does a context frame leave the speaker, in local ms?
//
// Every browser answers getOutputTimestamp() differently (read in their sources, December 2026):
//   Chrome    the frame that is at the speaker right now, output latency included. Precise at the sound card's own rate,
//             a saw-tooth of one buffer (about 5 ms) when the browser has to resample for the card.
//   Firefox   currentTime - outputLatency at now - outputLatency: the latency cancels out and has to be added.
//             currentTime itself is the end of the block just rendered, and we look right after it was: one block more.
//   Safari    the frame number of the latest callback at the moment it was rendered. Neither the output latency nor the
//             two callbacks its buffers hold are in it, nor the one until the hardware takes over. Before 17.5
//             contextTime was wrong altogether (then currentTime has to do), before 18.4 there is no outputLatency.
// The parts for Firefox and Safari come from reading, not from measuring.
// So: a straight line through many samples (the noise has no say), plus what the browser left out. What nobody can know
// from here (most Bluetooth speakers) stays as a constant, and that is what trim is for.
export class OutputClock {
  ready = false;
  lead = 0;                  // ms from rendering a frame until it is heard

  #ctx;
  #xs = []; #ys = [];        // context s, and local ms minus context ms
  #suspects = 0;
  #fit = null;               // { x, y, slope, spread }
  #extra = 0;
  #leads = [];
  #first = null;
  #plain = false;            // contextTime is useless here, go by currentTime
  #last = 0;
  #cur = 0;
  #block = 0;                // frames rendered per callback: what all steps of currentTime have in common

  constructor(ctx) { this.#ctx = ctx; }

  localAt(contextTime) {
    const f = this.#fit;
    return contextTime * 1000 + f.y + f.slope * (contextTime - f.x) + this.#extra;
  }

  sample() {
    const ctx = this.#ctx;
    const ts = this.#plain ? null : ctx.getOutputTimestamp?.();
    const t = performance.now(), cur = ctx.currentTime;
    if (!cur) return;
    let x = cur, at = t;
    if (!this.#plain) {
      if (!ts) { this.#plain = true; return; }
      if (!(ts.contextTime > 0) || !(ts.performanceTime > 0)) return;
      // Does it run at all, and as fast as the context does?
      const f = this.#first ??= { x: ts.contextTime, cur };
      if (cur - f.cur > 0.15 && Math.abs((ts.contextTime - f.x) / (cur - f.cur) - 1) > 0.6) { this.#plain = true; this.#reset(); return; }
      if (cur - f.cur > 2) this.#first = null;
      if (Math.abs(ts.performanceTime - t) > 2000 || Math.abs(cur - ts.contextTime) > 2) return;
      x = ts.contextTime;
      at = ts.performanceTime;
    }
    if (x === this.#last) return;
    this.#last = x;
    const step = Math.round((cur - this.#cur) * ctx.sampleRate);
    if (this.#cur && step > 0 && step < ctx.sampleRate) this.#block = gcd(this.#block, step);
    this.#cur = cur;

    this.#add(x, at + performance.timeOrigin - x * 1000);
    this.#leads.push(at + (cur - x) * 1000 - t);
    if (this.#leads.length > 32) this.#leads.shift();
    this.#missing();
    this.ready ||= this.#xs.length >= 8; // and stays so: after a step the first new value is already better than the old line
    const lead = this.localAt(cur) - performance.timeOrigin - t;
    this.lead = this.lead ? this.lead + (lead - this.lead) * 0.1 : lead;
  }

  // What the browser's answer does not contain. It gives itself away: right after a block was rendered, the end of that
  // block lies one block ahead of now, or one block and the output latency if that is in it.
  #missing() {
    const ctx = this.#ctx;
    const ahead = [...this.#leads].sort((a, b) => a - b)[this.#leads.length >> 1];
    const told = ctx.outputLatency;
    const known = told >= 0 && told < 1;
    const frames = this.#block >= 128 && this.#block <= 4096 ? this.#block : 256;
    const block = frames / ctx.sampleRate * 1000;
    let extra = 0;
    if (!known || ahead < block + Math.max(1.5, told * 500)) {
      const firefox = known && told > 0 && Math.abs(ctx.currentTime - this.#last - told) < 0.0005;
      extra = (known ? told * 1000 : 10) + (this.#plain ? 4 : firefox ? 1 : 3) * block;
    }
    this.#extra = Math.abs(extra - this.#extra) > 5 ? extra : this.#extra + (extra - this.#extra) * 0.05;
  }

  #add(x, y) {
    const xs = this.#xs, ys = this.#ys;
    const f = this.#fit;
    if (f && xs.length >= 12) {
      const off = y - f.y - f.slope * (x - f.x);
      if (Math.abs(off) > Math.max(0.4, 4 * f.spread)) {
        // One odd value is noise. Eight in a row on the same side: another speaker, or the browser dropped a buffer.
        this.#suspects = Math.sign(this.#suspects) === Math.sign(off) ? this.#suspects + Math.sign(off) : Math.sign(off);
        if (Math.abs(this.#suspects) >= 8) { this.#reset(); this.#push(x, y); }
        return;
      }
      this.#suspects = 0;
    }
    this.#push(x, y);
  }

  #reset() { this.#xs = []; this.#ys = []; this.#suspects = 0; this.#leads = []; }

  #push(x, y) {
    const xs = this.#xs, ys = this.#ys;
    const n = xs.length;
    // Every value at first, later about ten a second.
    if (n > 60 && x - xs[n - 1] < 0.09) return;
    xs.push(x);
    ys.push(y);
    // A clean source needs little averaging and may follow quickly, the saw-tooth needs many periods.
    const window = Math.max(8, Math.min(60, 40 * (this.#fit?.spread ?? 1)));
    while (x - xs[0] > window) { xs.shift(); ys.shift(); }
    this.#line();
  }

  #line() {
    const xs = this.#xs, ys = this.#ys, n = xs.length;
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { mx += xs[i] - xs[0]; my += ys[i] - ys[0]; }
    mx = xs[0] + mx / n;
    my = ys[0] + my / n;
    let xx = 0, xy = 0, rr = 0;
    for (let i = 0; i < n; i++) { xx += (xs[i] - mx) ** 2; xy += (xs[i] - mx) * (ys[i] - my); }
    // Sound cards are off by less than 0.05 ms per second. A steeper slope has to be earned by low noise or a long look.
    const spread = this.#fit?.spread ?? 1;
    const slope = xy / (xx + 10 * (spread / 0.05) ** 2 + 1);
    for (let i = 0; i < n; i++) rr += (ys[i] - my - slope * (xs[i] - mx)) ** 2;
    this.#fit = { x: mx, y: my, slope, spread: Math.max(0.02, Math.sqrt(rr / n)) };
  }
}

function gcd(a, b) { while (a) [a, b] = [b % a, a]; return b; }

// ---- decoder -----------------------------------------------------------------------------------------------------

// Browsers cut, delay and stamp decoded sound in their own ways. So the input is stamped as one stream without holes,
// and the output is cut into slots by its own time stamps, whatever the pieces look like.
class OpusDecoder {
  #dec; #shift; #out;
  #fed = 0;                  // slots
  #info = [];                // per slot fed: where it belongs
  #part = null;

  constructor(shift, out) {
    this.#shift = shift;
    this.#out = out;
    this.#dec = new AudioDecoder({ output: a => this.#got(a), error: () => {} });
    this.#dec.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 2 });
  }

  decode(data, slots, slot, held) {
    if (this.#dec.state !== 'configured') return false;
    for (let i = 0; i < slots; i++) this.#info[(this.#fed + i) % 512] = { k: this.#fed + i, slot: slot + i, held };
    try {
      this.#dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.#fed * 10000, duration: slots * 10000, data }));
    } catch { return false; }
    this.#fed += slots;
    return true;
  }

  #got(a) {
    const { left, right, at } = planes(a);
    let s = at - this.#shift;
    for (let i = s < 0 ? -s : 0; i < left.length;) {
      const k = Math.floor((s + i) / FRAME), off = s + i - k * FRAME;
      const len = Math.min(FRAME - off, left.length - i);
      if (this.#part?.k !== k) this.#part = { k, pcm: new Float32Array(2 * FRAME) };
      const { pcm } = this.#part;
      pcm.set(left.subarray(i, i + len), off);
      pcm.set(right.subarray(i, i + len), FRAME + off);
      i += len;
      if (off + len === FRAME) {
        this.#part = null;
        const info = this.#info[k % 512];
        if (info?.k === k) this.#out(info.slot, pcm, info.held);
      }
    }
  }

  close() { if (this.#dec.state !== 'closed') this.#dec.close(); }
}

function planes(a) {
  const n = a.numberOfFrames;
  const left = new Float32Array(n), right = new Float32Array(n);
  a.copyTo(left, { planeIndex: 0, format: 'f32-planar' });
  a.copyTo(right, { planeIndex: a.numberOfChannels > 1 ? 1 : 0, format: 'f32-planar' });
  const at = Math.round(a.timestamp * RATE / 1e6);
  a.close();
  return { left, right, at };
}

// Ten packets with one short beep. Decoding them says whether Opus works here for real, and whether this browser shifts
// decoded sound against its time stamps (one that swallows the first samples would be early by 6.5 ms for ever).
// Made with dev/lab/player-probe.html; `at` is where the beep lies in what the decoder itself puts out.
const QUIET = '9P/+';
const BEEP = [
  '9H/74NddlWOS7isyKUDcVFiR0zZ0C7QSQgZ5/nVZ7mkuVkdhvc0AifiiH2i1dgfgjJ3g+78+VmJXVO3biAK0e4QhMieQKnndo6aP1g4mKgLYJ38Na79v'
  + 'FyTKnSaQRq3+Xdb9mrDKx2M+B8NGzINoUtcpFP5w4ABU8oAAAAAHmfhgYB7Blbk+IJ7DqzmLOmPd+T/d+T8ceS7i+htbUl1dCO4n+cIW9YNNXffJyUOZ'
  + 'bXsdluxoPOQeJQ1MvFU4peQZeJ9VfV/9Hgr/2AFf/Xj+O/foIA9ucAkb2Jt8m0CTavD1oP8=',
  '9H379Cr63tEzQcWlT4BB4x4Re0q31p1Z4mYNV/vGuYg8cQt029Tl1TGH1MQ1D97JKS5C4vqjeZlgJhflR812oec4H4g9/B/dgemfPwDPXNMa+abOsOhB'
  + '/syKbEnEzaVJB+buoN8i3rBtWPnZQ57W6ZSEmg5cg4L/wHgbA/DB7agP22SDA/kk',
];
const PROBE = { at: 2471.6, packets: [QUIET, QUIET, QUIET, QUIET, ...BEEP, QUIET, QUIET, QUIET, QUIET] };
let probing = null;

function probe() { return probing ??= runProbe().catch(() => ({ ok: false, shift: 0 })); }

async function runProbe() {
  const no = { ok: false, shift: 0 };
  if (typeof AudioDecoder === 'undefined') return no;
  const config = { codec: 'opus', sampleRate: RATE, numberOfChannels: 2 };
  if (!(await AudioDecoder.isConfigSupported(config)).supported) return no;
  const sound = new Float32Array(20 * FRAME);
  let failed = false;
  const dec = new AudioDecoder({
    output: a => { const { left, at } = planes(a); if (at >= 0 && at + left.length <= sound.length) sound.set(left, at); },
    error: () => { failed = true; },
  });
  dec.configure(config);
  PROBE.packets.forEach((text, i) => {
    const data = Uint8Array.from(atob(text), c => c.charCodeAt(0));
    dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: i * 10000, duration: 10000, data }));
  });
  await Promise.race([dec.flush(), new Promise((_, no) => setTimeout(no, 3000))]);
  if (dec.state !== 'closed') dec.close();
  const at = centre(sound);
  if (failed || !(Math.abs(at - PROBE.at) < 2 * FRAME)) return no;
  return { ok: true, shift: Math.round(at - PROBE.at) };
}

// The middle of the energy.
export function centre(sound) {
  let e = 0, m = 0;
  for (let i = 0; i < sound.length; i++) { const v = sound[i] ** 2; e += v; m += v * i; }
  return e > 1e-4 ? m / e : NaN;
}
