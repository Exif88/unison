// The audio thread of the player. It knows nothing about hosts, clocks or packets: the page tells it which sample of the
// stream belongs to which context frame (the "line"), and it keeps to that.
//
// The stream is counted in samples at 48 kHz and cut into slots of 480 (10 ms). The ring below holds the slots around
// the reading head. Whatever the head is about to read is made ready first, so the reader itself never meets a hole.
//
// Messages in:   { t: 'line', frame, pos, rate, host, msPerFrame, lead, total, jump }
//                { t: 'data', slot, pcm: Float32Array(960) left then right, or null if it came too late, held }
//                { t: 'floor', slot, line }   { t: 'vol', gain, muted }   { t: 'shot', samples, at }   { t: 'stop' }
// Message out:   about 30 a second, see report().
const RATE = 48000;
const FRAME = 480;
const SLOTS = 288;               // 2.88 s: the longest delay (2 s), and enough of the past to go back into
const SIZE = SLOTS * FRAME;

const STEER = 0.003;             // at most 5 cents of pitch
const STEER_TIME = 0.3;          // s in which an error melts away
const JUMP = 0.025 * RATE;       // beyond this it would take too long
const FADE = 0.01;               // s, from the old place to the new one
const JOIN = 240;                // samples, from a made-up slot back into real sound
const FAKES = 4;                 // slots a hole is bridged for, fading out on the way
const PHASES = 256;

const RAW = 1, READY = 2, FAKE = 3, SILENT = 4;
const NEEDS = 3000;              // packets remembered for needMs: 30 s
const SECONDS = 30;

const mod = (a, b) => ((a % b) + b) % b;

class UnisonPlayer extends AudioWorkletProcessor {
  constructor({ processorOptions: { taps, table } }) {
    super();
    this.taps = taps;            // the resampler, see kernel() in player.js
    this.table = table;

    this.left = new Float32Array(SIZE);
    this.right = new Float32Array(SIZE);
    this.slotOf = new Float64Array(SLOTS).fill(-1);
    this.state = new Uint8Array(SLOTS);
    this.run = new Uint8Array(SLOTS);
    this.newest = -1;
    this.floor = -Infinity;      // slots before this one belong to a stream that is over
    this.oldFloor = -Infinity;
    this.past = null;            // { line, floor }: that stream, while it is still heard, see playOut()

    this.loopL = new Float32Array(960); // what a hole is filled with
    this.loopR = new Float32Array(960);
    this.loopLen = 0;
    this.offL = this.offR = 0;
    this.mono = new Float32Array(1440);

    const room = 128 * Math.ceil(RATE / sampleRate + 1) + taps * 2;
    this.srcL = new Float32Array(room);
    this.srcR = new Float32Array(room);
    this.oldL = new Float32Array(128);
    this.oldR = new Float32Array(128);

    this.frame = 0;              // context frame of the block being made, see process()
    this.next = 0;               // and of the one after it
    this.skipped = 0;
    this.missed = 0;             // frames the browser never asked for, ever
    this.wall = 0;               // ms at the last block
    this.callAt = -1;            // frame at which the browser's latest callback began, see pace()
    this.calls = this.called = 0;
    this.pause = 0.6 * 128000 / sampleRate; // ms between two blocks that belong to different callbacks, at least
    this.line = null;
    this.head = 0;
    this.rate = 1;
    this.playing = false;
    this.jump = false;
    this.fadeLen = Math.round(FADE * sampleRate);
    this.fadeAt = -1;            // frames into the running crossfade, -1 = none
    this.oldHead = 0;            // where the crossfade comes from
    this.oldRate = 1;
    this.oldKind = SILENT;       // SILENT: from nothing. READY: from sound. RAW: from a stream that is over

    this.gain = this.vol = 1;
    this.mute = this.muteTo = 1;
    this.duck = 1;
    this.smooth = 1 - Math.exp(-1 / (0.012 * sampleRate));
    this.shots = [];
    this.duckUntil = -1;

    // Loudness is measured when a sample is written and reported when it leaves the speaker.
    this.every = Math.round(sampleRate / 30 / 128) | 1; // odd: the page looks at every part of a callback in turn
    this.levels = { rms: new Float32Array(128), peak: new Float32Array(128), low: new Float32Array(128) };
    this.levelAt = 0;
    this.quanta = 0;
    this.sum = this.lowSum = this.peak = 0;
    this.lp1 = this.lp2 = 0;
    this.lp = 1 - Math.exp(-2 * Math.PI * 150 / sampleRate);

    this.needs = new Float32Array(NEEDS);
    this.needCount = 0;
    this.worst = new Float32Array(1 + Math.ceil(NEEDS * 0.005));
    this.second = new Float64Array(SECONDS).fill(-1); // the worst of each second
    this.peakNeed = new Float32Array(SECONDS);
    this.late = 0;
    this.errSum = this.errCount = 0;
    this.out = {
      frame: 0, rms: 0, peak: 0, low: 0, full: false, state: 'empty', errorMs: 0, late: 0, needMs: 0, ratePpm: 0,
      missed: 0, calls: 0, called: 0, callAt: 0,
    };

    this.alive = true;
    this.port.onmessage = e => this.take(e.data);
  }

  take(m) {
    if (m.t === 'data') this.write(m.slot, m.pcm, m.held);
    else if (m.t === 'line') { this.line = m; if (m.jump) this.jump = true; }
    else if (m.t === 'vol') { this.gain = m.gain; this.muteTo = m.muted ? 0 : 1; }
    else if (m.t === 'shot') this.shots.push({ samples: m.samples, at: m.at, pos: 0, on: false });
    else if (m.t === 'floor') {
      // Its first sound is due later, by most of the delay. Until then the one before plays on.
      if (!this.past) this.past = { line: this.line, floor: this.floor };
      this.floor = m.slot;
      this.newest = -1;
      this.line = m.line;
      // In a pause the head runs on and leaves silent slots with higher numbers than the new stream has. They are in its way.
      for (let i = 0; i < SLOTS; i++) if (this.slotOf[i] >= m.slot) this.slotOf[i] = -1;
      if (!m.line) this.turnOver();
    } else if (m.t === 'stop') this.alive = false;
  }

  // From now on the new stream alone.
  turnOver() {
    this.oldFloor = this.past.floor;
    this.past = null;
    if (!this.playing) return;
    this.oldKind = RAW;
    this.oldHead = this.head;
    this.oldRate = this.rate;
    this.fadeAt = 0;
    this.playing = false;
  }

  // What is left of the stream before, by its own line. The two lie in the ring side by side.
  playOut(n, L, R) {
    const { line, floor } = this;
    this.line = this.past.line;
    this.floor = this.past.floor;
    const want = this.target(this.frame);
    if (want === want) this.music(want, n, L, R);
    this.line = line;
    this.floor = floor;
  }

  // Where the stream should be at a context frame.
  target(frame) {
    const l = this.line;
    return l && l.pos === l.pos ? l.pos + (frame - l.frame) * l.rate : NaN;
  }

  write(slot, pcm, held) {
    if (slot < this.floor) return;
    const want = this.target(this.next);
    if (want === want) {
      // Had the delay been this short, the packet would have come just in time.
      const spare = (slot * FRAME - this.taps / 2 - want) / 48 + held;
      const need = this.line.total - spare;
      this.needs[this.needCount++ % NEEDS] = need;
      const s = Math.floor(this.next / sampleRate), k = s % SECONDS;
      if (this.second[k] !== s) { this.second[k] = s; this.peakNeed[k] = need; }
      else if (need > this.peakNeed[k]) this.peakNeed[k] = need;
      if (slot * FRAME > want + SIZE - 8 * FRAME) return;
    }
    if (!pcm) { this.late++; return; }
    const i = mod(slot, SLOTS);
    if (this.slotOf[i] >= slot) {
      if (this.slotOf[i] > slot || this.state[i] >= FAKE) this.late++;
      return;
    }
    this.left.set(pcm.subarray(0, FRAME), i * FRAME);
    this.right.set(pcm.subarray(FRAME), i * FRAME);
    this.slotOf[i] = slot;
    this.state[i] = RAW;
    if (slot > this.newest) this.newest = slot;
  }

  has(slot) {
    const i = mod(slot, SLOTS);
    return slot >= this.floor && this.slotOf[i] === slot && this.state[i] <= READY;
  }

  // Makes a slot fit to be read: joins it to what was made up before it, or makes something up.
  prepare(slot) {
    const i = mod(slot, SLOTS), p = mod(slot - 1, SLOTS);
    const known = this.slotOf[p] === slot - 1;
    const L = this.left, R = this.right, at = i * FRAME;
    if (this.slotOf[i] === slot && slot >= this.floor) {
      if (this.state[i] !== RAW) return;
      this.state[i] = READY;
      if (!known || this.state[p] < FAKE) return;
      const from = this.state[p] === FAKE ? this.run[p] * FRAME : -1;
      for (let j = 0; j < JOIN; j++) {
        const w = 0.5 - 0.5 * Math.cos(Math.PI * (j + 0.5) / JOIN);
        L[at + j] *= w;
        R[at + j] *= w;
        if (from >= 0) {
          const k = (from + j) % this.loopLen;
          const g = Math.max(0, 1 - (from + j) / (FAKES * FRAME)) * (1 - w);
          L[at + j] += this.loopL[k] * g;
          R[at + j] += this.loopR[k] * g;
        }
      }
      return;
    }
    const run = !known || slot - 1 < this.floor || slot < this.floor ? 0
      : this.state[p] === FAKE ? this.run[p] + 1 : this.state[p] === SILENT ? 0 : 1;
    this.slotOf[i] = slot;
    if (!run || run > FAKES) {
      this.state[i] = SILENT;
      L.fill(0, at, at + FRAME);
      R.fill(0, at, at + FRAME);
      return;
    }
    if (run === 1) this.findLoop(slot);
    this.state[i] = FAKE;
    this.run[i] = run;
    for (let j = 0; j < FRAME; j++) {
      const k = (run - 1) * FRAME + j;
      const g = 1 - k / (FAKES * FRAME);
      const o = k < 64 ? 1 - k / 64 : 0;
      L[at + j] = (this.loopL[k % this.loopLen] + this.offL * o) * g;
      R[at + j] = (this.loopR[k % this.loopLen] + this.offR * o) * g;
    }
  }

  // Finds the piece of the last 20 ms that continues the sound best when it is repeated.
  findLoop(slot) {
    const L = this.left, R = this.right, m = this.mono;
    const end = mod(slot, SLOTS) * FRAME;
    const before = n => mod(end - n, SIZE);
    const soft = 64;
    let len = FRAME - soft; // all that surely is there: the slot before
    const sounded = s => this.slotOf[mod(s, SLOTS)] === s && this.state[mod(s, SLOTS)] !== SILENT; // made up is fine too
    if (sounded(slot - 2) && sounded(slot - 3)) {
      for (let j = 0; j < 1440; j++) { const k = before(1440 - j); m[j] = L[k] + R[k]; }
      len = this.bestLag(4, 240, 960, 0);
      len = len ? this.bestLag(1, Math.max(240, len - 4), Math.min(960, len + 4), len) : 960;
    }
    // The loop's own end runs into the sample before its beginning, so going round makes no tick.
    for (let j = 0; j < len; j++) {
      const w = j < len - soft ? 0 : (j - (len - soft) + 1) / soft;
      const a = before(len - j), b = w ? before(2 * len - j) : a;
      this.loopL[j] = L[a] * (1 - w) + L[b] * w;
      this.loopR[j] = R[a] * (1 - w) + R[b] * w;
    }
    this.loopLen = len;
    this.offL = L[before(1)] - L[before(len + 1)];
    this.offR = R[before(1)] - R[before(len + 1)];
  }

  // `best` stays as it is if nothing resembles the end of the sound: then the longest loop buzzes least.
  bestLag(step, from, to, best) {
    const m = this.mono;
    let top = 0;
    for (let j = 960; j < 1440; j += step) top += m[j] * m[j];
    top = Math.sqrt(top) * 0.5;
    for (let lag = from; lag <= to; lag += step) {
      let xy = 0, yy = 1e-9;
      for (let j = 960; j < 1440; j += step) { const y = m[j - lag]; xy += m[j] * y; yy += y * y; }
      const score = xy / Math.sqrt(yy);
      if (score > top) { top = score; best = lag; }
    }
    return best;
  }

  // n output frames from the stream at `pos`, moving on by `rate` per frame.
  read(pos, rate, n, dstL, dstR, prepare) {
    const { taps, srcL, srcR } = this;
    const whole = Math.floor(pos);
    const first = whole - (taps / 2 - 1);
    const count = Math.floor(pos - whole + (n - 1) * rate) + taps;
    for (let done = 0; done < count;) {
      const slot = Math.floor((first + done) / FRAME);
      const off = first + done - slot * FRAME;
      const len = Math.min(FRAME - off, count - done);
      if (prepare) this.prepare(slot);
      const i = mod(slot, SLOTS), at = i * FRAME + off;
      if (this.slotOf[i] === slot) {
        for (let j = 0; j < len; j++) { srcL[done + j] = this.left[at + j]; srcR[done + j] = this.right[at + j]; }
      } else { srcL.fill(0, done, done + len); srcR.fill(0, done, done + len); }
      done += len;
    }
    this.resample(pos - whole, rate, n, dstL, dstR);
  }

  resample(frac, rate, n, dstL, dstR) {
    const { taps, table, srcL, srcR } = this;
    for (let j = 0; j < n; j++) {
      const x = frac + j * rate;
      const k = Math.floor(x);
      const phase = (x - k) * PHASES;
      const row = Math.floor(phase), f = phase - row, a = row * taps, b = a + taps;
      let l = 0, r = 0;
      for (let t = 0; t < taps; t++) {
        const c = table[a + t] + f * (table[b + t] - table[a + t]);
        l += c * srcL[k + t];
        r += c * srcR[k + t];
      }
      dstL[j] = l;
      dstR[j] = r;
    }
  }

  process(_, outputs) {
    const [L, R] = outputs[0];
    if (!R) return this.alive;
    const n = L.length;
    if (this.oldL.length < n) this.grow(n);

    // Chrome repeats a frame number for one block when the page touches the context at that moment, and leaves some out
    // while a context starts. So: never back, and forward only together with the browser.
    this.frame = Math.max(currentFrame, this.next);
    this.skipped = this.frame - this.next;
    if (this.next) this.missed += this.skipped;
    this.next = this.frame + n;
    this.pace();

    const want = this.target(this.frame);
    if (this.past && !(this.playing && want + n * this.line?.rate + this.taps / 2 < this.floor * FRAME)) this.turnOver();
    if (this.past) this.playOut(n, L, R);
    else if (want === want) this.music(want, n, L, R);
    if (this.fadeAt >= 0) this.crossfade(n, L, R);
    // The second output: the music alone, as it is due here, whatever this device's volume, mute and tuning sounds are.
    if (outputs[1]?.[1]) { outputs[1][0].set(L); outputs[1][1].set(R); }
    this.finish(n, L, R);
    if (++this.quanta % this.every === 0) this.report(this.every * n);
    return this.alive;
  }

  // The sound card asks for several blocks at once, and how many is a part of the way to the speaker that Safari does not
  // tell. Blocks of one callback follow each other at once, the next callback takes its time. Whole ms are all there is.
  pace() {
    const wall = Date.now();
    if (wall - this.wall > this.pause) {
      if (this.callAt >= 0) { this.calls++; this.called += this.frame - this.callAt; }
      this.callAt = this.frame;
    }
    this.wall = wall;
  }

  // Only a browser with another block size than 128 ever comes here, and only once.
  grow(n) {
    const room = n * Math.ceil(RATE / sampleRate + 1) + this.taps * 2;
    this.srcL = new Float32Array(room);
    this.srcR = new Float32Array(room);
    this.oldL = new Float32Array(n);
    this.oldR = new Float32Array(n);
  }

  music(want, n, L, R) {
    const { rate: base } = this.line;
    const half = this.taps / 2;
    if (!this.playing) {
      // Silent: nothing can be heard of a jump, so the head simply sits where it belongs.
      this.head = want;
      this.rate = base;
      this.jump = false;
      const a = Math.floor((want - half) / FRAME), b = Math.floor((want + n * base + half) / FRAME);
      if (!this.has(a) && !this.has(b)) {
        this.prepare(a);
        if (b !== a) this.prepare(b);
        return;
      }
      this.playing = true;
      if (this.has(a) && this.fadeAt < 0) { this.oldKind = SILENT; this.fadeAt = 0; } // into the middle of a sound
    }
    else this.head += this.skipped * this.rate; // that sound is gone, what follows still belongs where it does
    const err = this.head - want;
    const still = this.fadeAt < 0;
    if (still && (Math.abs(err) > JUMP || (this.jump && Math.abs(err) > 12))) {
      this.oldKind = READY;
      this.oldHead = this.head;
      this.oldRate = this.rate;
      this.fadeAt = 0;
      this.head = want;
      this.rate = base;
    } else {
      this.rate = base * (1 - Math.max(-STEER, Math.min(STEER, err / (STEER_TIME * RATE))));
      this.errSum += Math.abs(err);
      this.errCount++;
    }
    if (still) this.jump = false; // one asked for during a crossfade waits for its end
    this.read(this.head, this.rate, n, L, R, true);
    this.head += n * this.rate;
    const last = mod(Math.floor((this.head + half) / FRAME), SLOTS);
    const now = mod(Math.floor((this.head - half) / FRAME), SLOTS);
    if (this.fadeAt < 0 && this.state[last] === SILENT && this.state[now] === SILENT) this.playing = false;
  }

  crossfade(n, L, R) {
    const { oldL, oldR, fadeLen } = this;
    if (this.oldKind !== SILENT) {
      const { floor } = this;
      if (this.oldKind === RAW) this.floor = this.oldFloor; // its end may be near, and is bridged like any hole
      this.read(this.oldHead, this.oldRate, n, oldL, oldR, true);
      this.floor = floor;
      this.oldHead += n * this.oldRate;
    }
    for (let j = 0; j < n; j++) {
      const w = this.fadeAt >= fadeLen ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * (this.fadeAt + 0.5) / fadeLen);
      this.fadeAt++;
      L[j] *= w;
      R[j] *= w;
      if (this.oldKind !== SILENT) { L[j] += oldL[j] * (1 - w); R[j] += oldR[j] * (1 - w); }
    }
    if (this.fadeAt >= fadeLen) this.fadeAt = -1;
  }

  finish(n, L, R) {
    const { smooth, lp } = this;
    let { vol, mute, duck, lp1, lp2, sum, lowSum, peak } = this;
    const duckTo = this.shots.length && this.shotNear() || this.frame < this.duckUntil ? 0 : 1;
    for (let j = 0; j < n; j++) {
      vol += (this.gain - vol) * smooth;
      mute += (this.muteTo - mute) * smooth;
      duck += (duckTo - duck) * smooth;
      // The light follows the music, not the volume knob: a quiet phone glows like the others.
      const l = L[j] * mute * duck, r = R[j] * mute * duck;
      sum += l * l + r * r;
      const a = Math.max(Math.abs(l), Math.abs(r));
      if (a > peak) peak = a;
      lp1 += ((l + r) * 0.5 - lp1) * lp;
      lp2 += (lp1 - lp2) * lp;
      lowSum += lp2 * lp2;
      L[j] = l * vol;
      R[j] = r * vol;
    }
    if (Math.abs(lp2) < 1e-12) lp1 = lp2 = 0;
    this.vol = vol; this.mute = mute; this.duck = duck;
    this.lp1 = lp1; this.lp2 = lp2;
    this.sum = sum; this.lowSum = lowSum; this.peak = peak;
    if (this.shots.length) this.playShots(n, L, R);
  }

  shotNear() {
    const l = this.line;
    if (!l) return false;
    const soon = l.host + (this.frame - l.frame) * l.msPerFrame + 80;
    for (const s of this.shots) if (s.at < soon) return true;
    return false;
  }

  // Tuning sounds: placed by host time alone, at their own loudness, on top of the ducked music.
  playShots(n, L, R) {
    const l = this.line;
    if (!l) return;
    const { oldL, oldR, taps, srcL, srcR } = this;
    const begin = l.host + (this.frame - l.frame) * l.msPerFrame;
    const rate = l.msPerFrame * 48;
    for (let q = this.shots.length - 1; q >= 0; q--) {
      const s = this.shots[q];
      if (!s.on) {
        const pos = (begin - s.at) * 48;
        if (pos < -n * rate - taps) continue;
        s.on = true;
        s.pos = pos;
      }
      if (s.pos > s.samples.length + taps) { this.shots.splice(q, 1); this.duckUntil = this.frame + 0.2 * sampleRate; continue; }
      const whole = Math.floor(s.pos), first = whole - (taps / 2 - 1);
      const count = Math.floor(s.pos - whole + (n - 1) * rate) + taps;
      for (let j = 0; j < count; j++) srcL[j] = srcR[j] = s.samples[first + j] || 0;
      this.resample(s.pos - whole, rate, n, oldL, oldR);
      for (let j = 0; j < n; j++) { L[j] += oldL[j]; R[j] += oldR[j]; }
      s.pos += n * rate;
    }
  }

  report(frames) {
    const { out, levels } = this;
    const i = this.levelAt++ % 128;
    levels.rms[i] = Math.sqrt(this.sum / (2 * frames));
    levels.peak[i] = this.peak;
    levels.low[i] = Math.min(1, 2.5 * Math.sqrt(this.lowSum / frames));
    this.sum = this.lowSum = this.peak = 0;
    const back = Math.min(127, Math.floor((this.line ? this.line.lead : 0) / frames)); // rather early: a screen is slow too
    const k = mod(i - back, 128);
    out.frame = this.frame;
    out.rms = levels.rms[k];
    out.peak = levels.peak[k];
    out.low = levels.low[k];
    out.calls = this.calls;
    out.called = this.called;
    out.callAt = this.callAt;
    this.calls = this.called = 0;
    out.full = this.levelAt % 8 === 0;
    if (out.full) {
      const ahead = this.newest * FRAME + FRAME - this.head;
      out.state = this.playing ? 'playing' : this.newest >= 0 && (!this.line || ahead > 0) ? 'filling' : 'empty';
      out.errorMs = this.errCount ? this.errSum / this.errCount / 48 : 0;
      out.late = this.late;
      out.needMs = this.need();
      out.ratePpm = this.playing ? (this.rate * sampleRate / RATE - 1) * 1e6 : 0;
      this.errSum = this.errCount = 0;
      out.missed = this.missed;
    }
    this.port.postMessage(out);
  }

  // The delay that would have been enough lately. Two views, the milder one counts:
  // - 99.5 % of the packets of the last 30 s were in time. Forgives single late packets, however often.
  // - Every second of the last 30 was fine, except for one incident. A stall delays dozens of packets at once, so counting
  //   packets would let one stall a minute hold the whole room back. Two within 30 s are a pattern, and count in full.
  need() {
    const n = Math.min(this.needCount, NEEDS);
    if (n < 30) return 0;
    const { worst, needs } = this;
    const k = 1 + Math.floor(n * 0.005);
    worst.fill(-Infinity);
    for (let i = 0; i < n; i++) {
      let v = needs[i];
      if (v > worst[k - 1]) for (let j = 0; j < k; j++) if (v > worst[j]) { const w = worst[j]; worst[j] = v; v = w; }
    }
    const last = Math.floor(this.frame / sampleRate);
    let best = Infinity, seconds = 0;
    for (let skip = 0; skip < SECONDS; skip++) {
      let top = -Infinity;
      seconds = 0;
      for (let ago = 0; ago < SECONDS; ago++) {
        const i = (last - ago + SECONDS) % SECONDS;
        if (this.second[i] !== last - ago) continue;
        seconds++;
        if (ago !== skip && ago !== skip + 1 && this.peakNeed[i] > top) top = this.peakNeed[i]; // one may straddle two
      }
      if (top > -Infinity && top < best) best = top;
    }
    return seconds > 4 ? Math.min(best, worst[k - 1]) : worst[k - 1];
  }
}

registerProcessor('unison-player', UnisonPlayer);
