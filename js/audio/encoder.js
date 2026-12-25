// Turns whatever plays into the context into packets that carry the time they were captured at.
//
// Everything is driven by the capture worklet's messages, never by a timer: the page is usually in a background tab.
//
// Two timelines meet here. The context counts samples, perfectly even; the page's clock tells real time, and messages
// reach the page with some delay each. CaptureClock joins them: the even count, laid on real time.
import { RATE, FRAME } from '../config.js';
import { now } from '../time.js';
import { encodePacket, CODEC_OPUS, CODEC_PCM, FLAG_START } from '../net/packet.js';

const PER_MS = RATE / 1000;
const SILENT_PEAK = 1e-4;   // -80 dB: below this nobody hears anything
const SILENT_AFTER = 100;   // frames, one second
const LEVEL_EVERY = 3;      // frames per level report
const STUCK = 30;           // frames waiting for the Opus encoder before it is given up and started anew
const WARM = 10;            // frames a new Opus encoder runs along before it takes over

const OPUS = {
  codec: 'opus', sampleRate: RATE, numberOfChannels: 2, bitrate: 160_000, bitrateMode: 'variable', latencyMode: 'realtime',
  // At this rate Opus codes music the same way in both modes; 'lowdelay' only leaves out 4 ms of looking ahead.
  opus: { application: 'lowdelay', signal: 'music', frameDuration: FRAME / PER_MS * 1000, format: 'opus', complexity: 10 },
};

// Sample count → host ms.
//
// The browser says which sample leaves the speaker when (getOutputTimestamp): steady to a tenth of a millisecond, but
// ahead of the capture by the output's own delay, 30 ms on this Mac and 200 with a Bluetooth speaker. The arrival of our
// messages has no such offset but jitters. So the first gives the shape, the quickest messages give the offset.
export class CaptureClock {
  #late = []; #out = [];      // of the present window
  #lags = [];                 // how far the output was ahead, per window; empty = the browser does not say
  #points = [];               // [t, ms at which sample 0 would have been], what the line is drawn through
  #slope = 0; #offset = null; #last = 0; #suspect = 0;

  // end = sample count at the end of a message's frame, arrival = when the message came, out = host ms at which sample 0
  // would have left the speaker, or null. Returns true when the timeline had to be set anew.
  add(end, arrival, out) {
    const t = end / PER_MS;
    if (this.#offset === null) this.#offset = arrival - t;
    this.#late.push(arrival - t);
    if (Number.isFinite(out)) this.#out.push(out);
    this.#follow(t);
    if (this.#late.length < CaptureClock.WINDOW) return false;
    const anew = this.#measure(t);
    this.#late.length = this.#out.length = 0;
    return anew;
  }

  at(sample) { return this.#offset + sample / PER_MS; }

  // Straight to the best estimate. Only while nothing is being sent.
  snap() { if (this.#points.length) this.#offset = this.#line(this.#last); }

  get driftPpm() { return this.#slope * 1e6; }

  // Creeps towards the line, so slowly that nobody hears the pitch move.
  #follow(t) {
    const dt = t - this.#last;
    this.#last = t;
    if (!this.#points.length) return;
    const error = this.#line(t) - this.#offset;
    const most = dt * CaptureClock.SLEW;
    this.#offset += this.#slope * dt + Math.max(-most, Math.min(most, error * dt / 1000));
  }

  #measure(t) {
    const late = Math.min(...this.#late);
    const steady = this.#out.length === this.#late.length && Math.max(...this.#out) - Math.min(...this.#out) < 3;
    const out = steady ? [...this.#out].sort((a, b) => a - b)[this.#out.length >> 1] : null;
    if (!this.#points.length) { this.#restart(t, late, out); this.#offset = late; return true; }

    const told = this.#lags.length > 0;
    const off = told && out === null ? Infinity : (told ? out - this.#lag : late) - this.#line(t);
    if (Math.abs(off) > (told ? 1 : 6)) {
      // The context stood still, or only the output changed (headphones plugged in), or the page was too busy to take
      // its messages. The window it happened in mixes before and after, so the next ones decide.
      if (++this.#suspect < (told && out !== null ? 2 : 5)) return false;
      this.#restart(t, late, out);
      if (Math.abs(late - this.#offset) < CaptureClock.JUMP) return false;
      this.#offset = late;
      return true;
    }
    this.#suspect = 0;
    if (told) {
      this.#lags.push(out - late);
      if (this.#lags.length > CaptureClock.LAGS) this.#lags.shift();
    }
    this.#points.push([t, told ? out : late]);
    if (this.#points.length > CaptureClock.KEEP) this.#points.shift();
    if (this.#points.length >= CaptureClock.ENOUGH) this.#slope = this.#fit();
    return false;
  }

  #restart(t, late, out) {
    this.#lags = out === null ? [] : [out - late];
    this.#points = [[t, out ?? late]];
    this.#suspect = 0;
  }

  // A late message makes the output's lead look smaller than it is, never larger: the largest one seen is right.
  get #lag() { return this.#lags.length ? Math.max(...this.#lags) : 0; }

  #line(t) {
    const base = this.#points[0][1], n = this.#points.length;
    let st = 0, sv = 0;
    for (const [pt, v] of this.#points) { st += pt; sv += v - base; }
    return base + sv / n + this.#slope * (t - st / n) - this.#lag;
  }

  #fit() {
    const [[t0, v0]] = this.#points, n = this.#points.length;
    let st = 0, sv = 0, stt = 0, stv = 0;
    for (const [pt, pv] of this.#points) { const t = pt - t0, v = pv - v0; st += t; sv += v; stt += t * t; stv += t * v; }
    const slope = (n * stv - st * sv) / (n * stt - st * st);
    return Math.max(-CaptureClock.MOST, Math.min(CaptureClock.MOST, slope));
  }

  static WINDOW = 20;    // messages per measurement: 200 ms
  static KEEP = 150;     // measurements the line is drawn through: 30 s
  static ENOUGH = 25;    // before the drift is believed: 5 s
  static LAGS = 50;      // measurements the output's lead is remembered: 10 s
  static JUMP = 20;      // ms; less (one missed buffer of the sound card is 5) is caught up quietly
  static SLEW = 3e-4;    // catching up changes the speed by at most this much, half a hundredth of a semitone
  static MOST = 1e-3;    // no sound card runs further off than this
}

// Runs a few frames with one click through encoder and decoder. Says whether this browser really gives one packet per
// frame (some take the settings and then do as they like), and how many samples later the click comes out: what the
// encoder looks ahead.
async function tryOpus() {
  if (typeof AudioEncoder !== 'function' || typeof AudioDecoder !== 'function') return null;
  const { supported } = await AudioEncoder.isConfigSupported(OPUS);
  if (!supported) return null;
  const FRAMES = 12, CLICK = FRAME * 6 + 100;
  const chunks = [], out = [];
  let failed = null;
  const encoder = new AudioEncoder({ output: c => chunks.push(c), error: e => { failed = e; } });
  const decoder = new AudioDecoder({
    output: d => {
      const plane = new Float32Array(d.numberOfFrames);
      d.copyTo(plane, { planeIndex: 0, format: 'f32-planar' });
      out.push(...plane);
      d.close();
    },
    error: e => { failed = e; },
  });
  try {
    encoder.configure(OPUS);
    for (let i = 0; i < FRAMES; i++) {
      const data = new Float32Array(FRAME * 2);
      // A soft bump instead of one sample: it survives the coding with its middle in place.
      for (let k = 0; k < FRAME; k++) {
        const x = (i * FRAME + k - CLICK) / 12;
        data[k] = data[FRAME + k] = 0.7 * Math.exp(-x * x);
      }
      const frame = audioData(data, i);
      encoder.encode(frame);
      frame.close();
    }
    await encoder.flush();
    // Flushing pads the end, so there may be one more than went in.
    if (failed || chunks.length < FRAMES || chunks.length > FRAMES + 1) return null;
    decoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 2 });
    for (const c of chunks) decoder.decode(c);
    await decoder.flush();
    let best = -1, lead = -1;
    for (let shift = 0; shift < FRAME * 2; shift++) {
      let match = 0;
      for (let k = -36; k <= 36; k++) match += (out[CLICK + shift + k] || 0) * Math.exp(-(k * k) / 144);
      if (match > best) { best = match; lead = shift; }
    }
    return failed || best < 1 ? null : { lead };
  } catch {
    return null;
  } finally {
    for (const codec of [encoder, decoder]) if (codec.state !== 'closed') codec.close();
  }
}
let opusTrial = null;
const opusHere = () => opusTrial ||= tryOpus().catch(() => null);

const audioData = (samples, index) => new AudioData({
  format: 'f32-planar', sampleRate: RATE, numberOfFrames: FRAME, numberOfChannels: 2,
  timestamp: index * FRAME / PER_MS * 1000, data: samples,
});

// 16 bits, left and right in turn. The dither turns the rounding error, which follows the music and is heard as grit in
// quiet passages, into an even hiss far below hearing. Digital silence stays silent.
function toPcm(samples, peak) {
  const out = new Int16Array(FRAME * 2);
  if (!peak) return out;
  for (let i = 0; i < FRAME; i++) {
    for (let c = 0; c < 2; c++) {
      const v = Math.round(samples[c * FRAME + i] * 32767 + Math.random() - Math.random());
      out[i * 2 + c] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
    }
  }
  return out;
}

export class Encoder {
  onpacket = () => {};
  onlevel = () => {};

  #ctx; #node = null; #input = null; #epoch = 0;
  #clock = new CaptureClock();
  #want = { opus: false, pcm: false };
  #seq = 0; #fresh = true; #quiet = 0;
  #level = { n: 0, sum: 0, peak: 0 };
  #opus = null; #coming = null; #bitrate = OPUS.bitrate; #lead = null; #prev = null;
  #queue = []; // frames in order, some still waiting for their Opus half

  constructor({ ctx }) { this.#ctx = ctx; }

  static async canOpus() { return !!await opusHere(); }

  async init() {
    const ctx = this.#ctx;
    if (ctx.sampleRate !== RATE) throw new Error(`The host's AudioContext has to run at ${RATE}, not ${ctx.sampleRate}`);
    const [trial] = await Promise.all([
      opusHere(), ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url)),
    ]);
    this.#lead = trial ? trial.lead / PER_MS : null;
    this.#node = new AudioWorkletNode(ctx, 'unison-capture', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers', // mono doubled, 5.1 folded down
    });
    this.#node.port.onmessage = ({ data }) => this.#frame(data, now());
    this.#node.connect(ctx.destination); // it puts out nothing; without a way to the output it would not run at all
  }

  setInput(node) {
    if (this.#input) { try { this.#input.disconnect(this.#node); } catch {} } // it may have taken itself apart already
    this.#input = node || null;
    if (node) node.connect(this.#node);
    this.#clock.snap();
    this.#fresh = true;
    this.#quiet = 0;
    this.#node.port.postMessage({ epoch: node ? ++this.#epoch : 0 });
  }

  want({ opus = false, pcm = false }) {
    this.#want = { opus: !!opus && this.#lead !== null, pcm: !!pcm };
    if (!this.#want.opus && !this.#queue.length) this.#closeOpus();
  }

  // Bits per second for Opus, changeable at any moment. A running encoder cannot be told: setting it up again makes it
  // forget the sound so far, which is heard. So a second one listens along for a moment and takes over between two frames.
  get bitrate() { return this.#bitrate; }
  set bitrate(bits) {
    bits = Math.round(Math.max(24_000, Math.min(256_000, bits)));
    if (!bits || bits === this.#bitrate) return;
    this.#bitrate = bits;
    this.#shut(this.#coming);
    this.#coming = this.#opus ? this.#open(WARM) : null;
  }

  close() {
    if (!this.#node) return;
    this.setInput(null);
    this.#node.port.onmessage = null;
    this.#node.disconnect();
    this.#queue.length = 0;
    this.#closeOpus();
  }

  get stats() { return { driftPpm: this.#clock.driftPpm, opusLeadMs: this.#lead, waiting: this.#queue.length }; }

  #frame({ end, epoch, data, sum, peak }, arrival) {
    const s = this.#ctx.getOutputTimestamp?.();
    const out = s?.performanceTime > 0 ? performance.timeOrigin + s.performanceTime - s.contextTime * 1000 : null;
    if (this.#clock.add(end, arrival, out)) this.#fresh = true;
    if (!data) return;
    if (epoch === this.#epoch && this.#input) this.#take(new Float32Array(data), end - FRAME, sum, peak);
    this.#node.port.postMessage(data, [data]);
  }

  #take(samples, first, sum, peak) {
    const l = this.#level;
    l.sum += sum;
    l.peak = Math.max(l.peak, peak);
    if (++l.n === LEVEL_EVERY) {
      this.onlevel({ rms: Math.sqrt(l.sum / (FRAME * 2 * l.n)), peak: l.peak });
      l.n = l.sum = l.peak = 0;
    }
    this.#quiet = peak < SILENT_PEAK ? this.#quiet + 1 : 0;

    const { opus, pcm } = this.#want;
    if (!opus && !pcm) { this.#fresh = true; return; }
    const entry = {
      seq: this.#seq++, pts: this.#clock.at(first), flags: this.#fresh ? FLAG_START : 0, frames: FRAME,
      silent: this.#quiet >= SILENT_AFTER, pcm: null, opus: null, waitsFor: null,
    };
    this.#fresh = false;
    if (pcm) entry.pcm = encodePacket({ ...entry, data: toPcm(samples, peak) }, { codec: CODEC_PCM });
    if (this.#queue.length > STUCK) this.#giveUpOpus();
    this.#queue.push(entry);
    if (opus) this.#encode(samples, entry);
    this.#drain();
  }

  // skip = how many of its first packets nobody needs
  #open(skip) {
    const one = { codec: null, fed: 0, skip };
    const lives = () => one === this.#opus || one === this.#coming || this.#queue.some(e => e.waitsFor === one);
    one.codec = new AudioEncoder({
      output: chunk => { if (one.skip > 0) one.skip--; else if (lives()) this.#encoded(one, chunk); },
      error: () => { if (lives()) this.#giveUpOpus(); },
    });
    one.codec.configure({ ...OPUS, bitrate: this.#bitrate });
    return one;
  }

  #encode(samples, entry) {
    if (!this.#opus) {
      this.#opus = this.#open(0);
      this.#prev = null;
    }
    if (this.#coming?.fed === WARM) {
      const old = this.#opus;
      this.#opus = this.#coming;
      this.#coming = null;
      if (!this.#queue.some(e => e.waitsFor === old)) this.#shut(old);
    }
    entry.waitsFor = this.#opus;
    for (const one of [this.#opus, this.#coming]) {
      if (!one) continue;
      const frame = audioData(samples, one.fed++);
      one.codec.encode(frame);
      frame.close();
    }
  }

  // One packet per frame, in order (tried in tryOpus), so the first frame waiting for this encoder is the one.
  #encoded(one, chunk) {
    const entry = this.#queue.find(e => e.waitsFor === one);
    if (!entry) return;
    const payload = new Uint8Array(chunk.byteLength);
    chunk.copyTo(payload);
    // The decoder gives the sound back later by what the encoder looked ahead, so its first sample is that much older.
    entry.opus = encodePacket({ ...entry, pts: entry.pts - this.#lead, data: payload },
      { codec: CODEC_OPUS, prev: entry.flags & FLAG_START ? null : this.#prev });
    entry.waitsFor = null;
    this.#prev = payload;
    if (one !== this.#opus && !this.#queue.some(e => e.waitsFor === one)) this.#shut(one);
    this.#drain();
  }

  #drain() {
    while (this.#queue.length && !this.#queue[0].waitsFor) {
      const { opus, pcm, seq, pts, silent } = this.#queue.shift();
      if (opus || pcm) this.onpacket({ opus, pcm, seq, pts, silent });
    }
    if (!this.#want.opus && !this.#queue.length) this.#closeOpus();
  }

  // Lets the frames that were waiting go without their Opus half; the next one starts a new encoder.
  #giveUpOpus() {
    const waiting = this.#queue.filter(e => e.waitsFor);
    for (const e of waiting) { this.#shut(e.waitsFor); e.waitsFor = null; }
    this.#closeOpus();
    this.#drain();
  }

  #closeOpus() {
    this.#shut(this.#opus);
    this.#shut(this.#coming);
    this.#opus = this.#coming = null;
  }

  #shut(one) { if (one && one.codec.state !== 'closed') one.codec.close(); }
}
