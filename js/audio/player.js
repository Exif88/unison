// Plays the stream so that the sample stamped `pts` leaves this device's speaker at host ms pts + delay + trim.
//
// Three clocks meet here: the sound card's (context frames), this device's (now()) and the host's. OutputClock below
// ties the first two together, the Clock handed in ties the last two. The page folds both into one straight line,
// "context frame f plays stream sample p", and hands it to the worklet about 30 times a second. The worklet keeps to it
// (player-worklet.js). Everything runs off the worklet's own messages and incoming packets, never off timers: this page
// may well be hidden.
import { RATE, FRAME } from '../config.js';
import { now, origin } from '../time.js';
import { decodePacket, CODEC_OPUS, FLAG_START } from '../net/packet.js';

const SLOT_MS = FRAME / RATE * 1000;
const FRESH_START = 145;     // slots: half a ring further on, so a new stream never writes over the end of the old one
const PAUSE = 200;           // packets: a longer gap is an interruption, not loss
const HOLD_MS = 25;          // the time left at which a missing Opus packet is given up at the latest: decoding takes time
const FAR_MS = 5000;         // a time so far from where the number puts it belongs to another stream
const AFTER_MS = 1000;       // no packet of an old stream is this much newer than the newest one of the present stream
const ASLEEP_MS = 1500;      // no word from the audio thread for so long: it does not run
const SAFETY_MS = 4;

export class Player {
  onstats = null;
  onlevel = null;

  #ctx; #clock; #mix; #node = null; #output; #reference = null;
  #delay = 350; #trim = 0; #gain = 1; #muted = false;

  #stream = null;            // { slot, pts, ms }: the slot that starts at host time pts, and how long one lasts
  #seen = new Float64Array(2048).fill(-1);
  #high = -1;                // newest seq
  #start = -1;               // seq of the last packet that started a stream
  #from = 0;                 // and its pts
  #lost = 0;
  #line = null;
  #heardAt = 0;              // when the worklet last spoke
  #asleep = true;
  #told = null;              // the worklet's last full report
  #codec = null;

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
    const node = this.#node = new AudioWorkletNode(ctx, 'unison-player', {
      numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [2, 2], processorOptions: kernel(Math.min(1, ctx.sampleRate / RATE)),
    });
    node.port.onmessage = e => this.#tick(e.data);
    this.#volume();
    if (this.#mix) { node.connect(this.#mix.input); this.#mix.output.connect(ctx.destination); }
    else node.connect(ctx.destination);
  }

  // The music as it is due on this device, also while it is muted, and without tuning sounds: what the check by ear
  // (sync/check.js) holds against the microphone.
  get reference() {
    if (!this.#reference && this.#node) this.#node.connect(this.#reference = new GainNode(this.#ctx), 1);
    return this.#reference;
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
    this.#reference = null;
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
    const behind = this.#high - seq, says = p.flags & FLAG_START;
    const isAlive = !this.#asleep && this.#stream;
    // From before this stream began, whatever its number says: it only comes late.
    if (isAlive && !says && pts < this.#from && this.#from - pts < FAR_MS) return;
    // The numbers rise over all sources, but a host that was reloaded counts from 0 again. Then the time tells. Not alone:
    // one who had to make room plays on for a moment, so what comes late from there may be a little newer as well.
    const starts = isAlive && (behind < 0 ? says : pts - this.#stream.pts > (says ? 0 : AFTER_MS));
    if (!isAlive || starts || Math.abs(pts - this.#ptsOf(seq)) > FAR_MS) this.#restart(p);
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
    this.#from = pts;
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
    this.#codec = codec;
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
    if (m.full) this.#told = m;
    this.#output.pace(m);
    if (this.#ctx.state === 'running') this.#output.sample();
    this.#drain();
    this.#aim(false);
    this.onlevel?.({ rms: m.rms, peak: m.peak, low: m.low });
    if (m.full) this.onstats?.({
      state: m.state, errorMs: m.errorMs, bufferMs: this.#buffered(), lost: this.#lost, late: m.late,
      outLatencyMs: this.#output.lead, needMs: m.needMs ? m.needMs + SAFETY_MS : 0, ratePpm: m.ratePpm,
    });
  }

  // What this device says about its own speaker and what we make of it, as one small flat object. It costs next to nothing:
  // nothing is measured for it. Times in ms, null = the browser does not say.
  diagnose() {
    const ctx = this.#ctx, o = this.#output, s = o.stamp, m = this.#told;
    const all = {
      rate: ctx.sampleRate, state: ctx.state, session: navigator.audioSession?.type,
      baseLatency: ctx.baseLatency * 1000, outputLatency: ctx.outputLatency * 1000,
      stampContext: s?.contextTime * 1000, stampAt: s?.performanceTime,
      stampBehind: (s?.currentTime - s?.contextTime) * 1000, // currentTime minus contextTime
      stampAge: s?.now - s?.performanceTime,
      stampSpread: o.spread, stampPpm: o.driftPpm,           // around the line through the last 8 to 60 s, and its slope
      rule: o.rule, correction: o.extra, lead: o.lead, ready: o.ready,
      block: o.seen, backlog: o.backlog, stalls: o.stalls,   // frames per callback; frames; how often the backlog's cause was seen
      playing: m?.state, delay: this.#delay, trim: this.#trim,
      errorMs: m?.errorMs, needMs: m?.needMs ? m.needMs + SAFETY_MS : 0, bufferMs: this.#buffered(), ratePpm: m?.ratePpm,
      decoder: this.#codec === CODEC_OPUS ? 'opus' : this.#codec === null ? null : 'pcm', decoderShift: this.#prime,
      late: m?.late, lost: this.#lost, missed: m?.missed / 128, // packets, packets, blocks of 128 frames
    };
    for (const k in all) {
      const v = all[k] ?? null;
      all[k] = typeof v !== 'number' ? v : Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null;
    }
    return all;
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
//             currentTime itself is the end of the callback just rendered, and we look right after it was: one more.
//   Safari    see below: performanceTime is good, contextTime is not.
// Firefox comes from reading only, not from measuring.
// So: a straight line through many samples (the noise has no say), plus what the browser left out. What nobody can know
// from here (most Bluetooth speakers) stays as a constant, and that is what trim is for.
//
// Safari (WebKit from 16.4 to 27, iPhone and Mac alike: RemoteAudioDestinationProxy.cpp, RemoteAudioDestinationManager.cpp,
// AudioDestinationResampler.cpp). The sound card asks another process, that one wakes ours. performanceTime is the moment
// we were woken, cut to whole ms. contextTime counts what the card has asked for ever, but is never more than
// currentTime. The card's count runs ahead at every start and every stall, so contextTime is the first frame of this
// callback at one time and the end of it at another. The end is what currentTime always tells, so we go by that.
// From being woken until that end leaves the speaker:
//   1 callback    what was just rendered waits here and is handed over at the next one,
//   1 callback    the end of a callback is one callback later than its beginning,
//   the backlog   lies in the other process. At least one callback. When our audio thread is late, the card plays silence
//                 instead and what it missed is played after all, later: the backlog grows to the longest lateness there
//                 ever was, and it stays. Nothing reports it. But such a stall moves currentTime against the time for
//                 good, and that we do see: a step of k callbacks means a backlog of k + 1. iPhones always begin with 256
//                 frames (AudioOutputUnitAdaptorIOS.cpp), also when they ask for 128 later,
//   1 callback    the sound card's own double buffer. Not in outputLatency, which is the way behind it,
//   outputLatency AVAudioSession's, since 18.4. Read when the session became active and never again: a Bluetooth speaker
//                 that joins later is not in it. A private window always gets 512 frames, a made-up number.
const TYPICAL_MS = 10;       // the output latency of a device that does not tell
const LONGEST_STALL = 100;   // ms. A step beyond this is a clock that stood still
export class OutputClock {
  ready = false;
  lead = 0;                  // ms from rendering a frame until it is heard
  rule = '';                 // 'chrome' | 'firefox' | 'safari' | 'other' (a time stamp nobody knows) | 'none' (no time stamp)
  extra = 0;                 // ms, what the browser left out
  seen = 0;                  // frames per callback as last counted
  backlog = 0;               // Safari: frames that lie in the other process
  stalls = 0;
  stamp = null;              // the last { contextTime, performanceTime }, and { currentTime, now } when it was read

  #ctx;
  #xs = []; #ys = [];        // context s, and local ms minus context ms
  #suspects = 0;
  #fit = null;               // { x, y, slope, spread }
  #leads = [];
  #first = null;
  #nonsense = false;         // contextTime is useless here
  #whole = -1;               // share of time stamps in whole ms, lately
  #last = 0;
  #size = 0;                 // frames per callback, 0 = not sure yet
  #maybe = 0;                // what the last count said
  #looks = 0; #calls = 0; #called = 0;
  #callAt = 0;
  #stalled = 0;              // frames of a stall that pace() has not confirmed yet
  #paused = false;

  constructor(ctx) {
    this.#ctx = ctx;
    ctx.addEventListener?.('statechange', () => { this.#paused = true; });
  }

  get spread() { return this.#fit?.spread ?? 0; }
  get driftPpm() { return (this.#fit?.slope ?? 0) * 1000; }

  localAt(contextTime) {
    const f = this.#fit;
    return contextTime * 1000 + f.y + f.slope * (contextTime - f.x) + this.extra;
  }

  // From the audio thread, with every report: `called` frames in `calls` whole callbacks, the latest one began at `callAt`.
  // Counted over and over, 0.15 s or 8 callbacks long. A size is believed when two counts in a row agree.
  pace({ calls, called, callAt }) {
    this.#callAt = callAt;
    this.#calls += calls;
    this.#called += called;
    if (++this.#looks < 4 || this.#calls < 8) return;
    this.seen = this.#called / this.#calls;
    this.#looks = this.#calls = this.#called = 0;
    const size = 128 * Math.max(1, Math.round(this.seen / 128));
    const clear = Math.abs(this.seen - size) < 0.2 * size, again = clear && size === this.#maybe;
    this.#maybe = clear ? size : 0;
    if (!again) return;
    if (size !== this.#size) {
      if (this.rule === 'safari' && (this.#size || size > 128)) this.#reset(); // elsewhere the line does not depend on it
      this.#size = size;
      this.#stalled = 0; // a new size makes a step of its own, that was no stall
    }
    if (this.#stalled) this.stalls++;
    this.backlog = Math.max(this.backlog, size + this.#stalled);
    this.#stalled = 0;
  }

  sample() {
    const ctx = this.#ctx;
    const ts = ctx.getOutputTimestamp?.();
    const t = performance.now(), cur = ctx.currentTime;
    if (!cur) return;
    this.stamp = { contextTime: ts?.contextTime, performanceTime: ts?.performanceTime, currentTime: cur, now: t };
    if (ts && (!(ts.contextTime > 0) || !(ts.performanceTime > 0))) return;
    const said = ts ? ts.contextTime : cur;
    if (ts && !this.#nonsense) {
      // Does it run at all, and as fast as the context does? Before Safari 17.5 it did not.
      const f = this.#first ??= { x: said, cur };
      if (cur - f.cur > 0.15 && Math.abs((said - f.x) / (cur - f.cur) - 1) > 0.6) { this.#nonsense = true; this.#reset(); return; }
      if (cur - f.cur > 2) this.#first = null;
      if (Math.abs(ts.performanceTime - t) > 2000 || Math.abs(cur - said) > 2) return;
    }
    if (said === this.#last) return;
    this.#last = said;

    const rule = this.#judge(ts, cur, t);
    if (rule !== this.rule && (rule === 'safari' || this.rule === 'safari')) this.#reset(); // it has its own x
    this.rule = rule;
    const x = rule === 'safari' ? this.#endOfCallback(cur) : rule === 'none' ? cur : said;
    const at = rule === 'none' ? t : ts.performanceTime;
    this.#add(x, at + origin - x * 1000);
    this.#missing();
    // Silence is better than sound at a guessed time. Once ready it stays so: after a step the first new value is already
    // better than the old line.
    this.ready ||= this.#xs.length >= 8 && (this.#size > 0 || rule === 'chrome');
    const lead = this.localAt(cur) - origin - t;
    this.lead = Math.abs(lead - this.lead) < 5 ? this.lead + (lead - this.lead) * 0.1 : lead;
  }

  // Which browser answers like that? It gives itself away: right after a callback the end of what was rendered lies at most
  // one callback ahead of now, or the output latency on top if that is in it. How long the callbacks are has no say here:
  // for a context that is resampled Chrome's vary, and the answer must never flip.
  // Safari's long callbacks can look like a latency. It cuts its time to whole ms, but where callbacks last whole ms
  // Chrome's stamps are whole for seconds as well, so that alone proves nothing. Only WebKit has an audioSession.
  #judge(ts, cur, t) {
    if (!ts) return 'none';
    const at = ts.performanceTime, told = this.#ctx.outputLatency, known = told >= 0 && told < 1;
    const whole = Math.abs(at - Math.round(at)) < 1e-4 ? 1 : 0;
    this.#whole = this.#whole < 0 ? whole * 0.85 : this.#whole + (whole - this.#whole) * 0.1;
    const webkit = !!navigator.audioSession && this.#whole > 0.8;
    if (this.#nonsense) return webkit ? 'safari' : 'none';
    this.#leads.push(at + (cur - ts.contextTime) * 1000 - t);
    if (this.#leads.length > 32) this.#leads.shift();
    const ahead = [...this.#leads].sort((a, b) => a - b)[this.#leads.length >> 1];
    if (known && !webkit && ahead >= 256000 / this.#ctx.sampleRate + Math.max(1.5, told * 500)) return 'chrome';
    if (told > 0 && Math.abs(cur - ts.contextTime - told) < 0.0005 && t - at > told * 500) return 'firefox';
    return webkit ? 'safari' : 'other';
  }

  #callbackMs() { return (this.#size || 256) / this.#ctx.sampleRate * 1000; }

  // A look in the middle of a callback finds only a part of it rendered.
  #endOfCallback(cur) {
    if (this.#size <= 128) return cur;
    const rate = this.#ctx.sampleRate, rest = (this.#callAt - Math.round(cur * rate)) % this.#size;
    return cur + (rest < 0 ? rest + this.#size : rest) / rate;
  }

  #missing() {
    const told = this.#ctx.outputLatency, latency = told >= 0 && told < 1 ? told * 1000 : TYPICAL_MS;
    if (this.rule === 'safari') {
      const size = this.#size || 256, first = navigator.maxTouchPoints > 1 ? 256 : size;
      this.extra = (latency || TYPICAL_MS) + (3 * size + Math.max(first, this.backlog)) / this.#ctx.sampleRate * 1000;
      return;
    }
    const callbacks = { chrome: 0, firefox: 1, other: 3, none: 4 }[this.rule];
    const extra = callbacks ? latency + callbacks * this.#callbackMs() : 0;
    this.extra = Math.abs(extra - this.extra) > 5 ? extra : this.extra + (extra - this.extra) * 0.05;
  }

  #add(x, y) {
    const xs = this.#xs, ys = this.#ys;
    const f = this.#fit;
    if (f && xs.length >= 12) {
      const off = y - f.y - f.slope * (x - f.x);
      if (Math.abs(off) > Math.max(0.4, 4 * f.spread)) {
        // One odd value is noise. Eight in a row on the same side: another speaker, or the browser dropped a buffer.
        this.#suspects = Math.sign(this.#suspects) === Math.sign(off) ? this.#suspects + Math.sign(off) : Math.sign(off);
        if (Math.abs(this.#suspects) >= 8) {
          if (off > 0 && off < LONGEST_STALL && !this.#paused) this.#stalled = Math.max(this.#stalled, this.#callbacksIn(off));
          this.#paused = false;
          this.#reset();
          this.#push(x, y);
        }
        return;
      }
      this.#suspects = 0;
      this.#paused = false;
    }
    this.#push(x, y);
  }

  // ms in frames, whole callbacks of them
  #callbacksIn(ms) { const size = this.#size || 256; return size * Math.round(ms * this.#ctx.sampleRate / 1000 / size); }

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

// ---- resampler ---------------------------------------------------------------------------------------------------

const PHASES = 256; // as in the worklet
// Windowed sinc, one row per fraction of a sample. Below 48 kHz the cut-off moves down with the context's rate. Made here
// and not in the worklet: it takes several ms, and a stall of the audio thread makes Safari late for good.
function kernel(ratio) {
  const taps = 4 * Math.ceil(8 / ratio);
  const cut = 0.94 * ratio;
  const beta = 7.5;
  const bessel = x => { let s = 1, t = 1; for (let k = 1; k < 30; k++) { t *= (x / (2 * k)) ** 2; s += t; } return s; };
  const table = new Float32Array((PHASES + 1) * taps);
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0;
    for (let t = 0; t < taps; t++) {
      const x = t - (taps / 2 - 1) - p / PHASES;
      const w = Math.abs(x) >= taps / 2 ? 0 : bessel(beta * Math.sqrt(1 - (2 * x / taps) ** 2));
      const v = w * (x ? Math.sin(Math.PI * cut * x) / (Math.PI * x) : cut);
      table[p * taps + t] = v;
      sum += v;
    }
    for (let t = 0; t < taps; t++) table[p * taps + t] /= sum;
  }
  return { taps, table };
}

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
