// What this device itself puts on: the source, its encoder, and its packets as part of the room's stream. The same on the
// device all others are connected to and on every other one.
//
//   const studio = new Studio({ ctx, toRoom, high })    ctx = the context this device plays in
//                                                       toRoom(localMs) → room time;  high() → the newest number heard
//   await studio.open(kind, options) → started?         false: something else was opened in the meantime. Throws like
//                                                       createSource; what played before then goes on
//   studio.onpacket = ({ opus, pcm, silent }) => {}     ready for the room, from the first one on
//   studio.onchange = () => {}                          title, controls: ask describe() and offer() again
//   studio.onend = () => {}                             the source is over by itself (sharing stopped, cable pulled)
//   studio.want(formats), studio.bitrate                as on the encoder
//   studio.source, studio.turn, studio.listener
//   studio.close()
//
// Every source gets an encoder of its own, and one that starts makes nobody wait: until its first packet the room plays on.
import { RATE } from '../config.js';
import { createSource } from '../audio/source.js';
import { Encoder } from '../audio/encoder.js';
import { Listener } from '../audio/listener.js';
import { unlockAudio } from '../ui/platform.js';
import { Stamp, firstTurn, nextTurn } from './turns.js';

const SETTLE_S = 0.25;        // sound a new encoder needs to tie the sound card's clock to ours (encoder.js, WINDOW)
const REWIND_MS = 3000;       // a file that has only played for so long starts from its beginning when the encoder is ready
const SILENT_AFTER = 1500;

const wait = ms => new Promise(done => setTimeout(done, ms));

// A place to work at: the encoder counts in 48000 a second. Many devices play at another rate, their own, because their time
// stamps are better then (player.js). Those get a second context, so the one that plays goes on untouched.
class Desk {
  constructor(ctx) {
    this.isOwn = ctx.sampleRate !== RATE;
    this.ctx = this.isOwn ? new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' }) : ctx;
    this.encoder = new Encoder({ ctx: this.ctx });
    this.listener = new Listener(this.ctx);
    this.ready = this.#prepare();
    this.ready.catch(() => {}); // whoever waits for it hears about it
  }

  async #prepare() {
    const { ctx } = this;
    const [runs] = await Promise.all([ctx.state === 'running' || unlockAudio(ctx), this.encoder.init()]);
    if (!runs) throw Object.assign(new Error('The browser does not let the sound start.'), { code: 'needs-tap' });
    for (const from = ctx.currentTime; ctx.currentTime - from < SETTLE_S && ctx.state === 'running';) await wait(20);
  }

  close() {
    this.ready.catch(() => {}).then(() => {
      this.encoder.close();
      this.listener.setInput(null);
      if (this.isOwn) this.ctx.close().catch(() => {});
    });
  }
}

export class Studio {
  source = null;
  turn = firstTurn();
  onpacket = null; onchange = null; onend = null;
  #ctx; #toRoom; #high; #desk = null; #tries = 0; #delay = 0;
  #formats = { opus: true, pcm: false }; #bitrate = 160_000;
  #silentSince = 0; silent = false;
  #name = ''; #buttons = null;

  constructor({ ctx, toRoom, high }) { this.#ctx = ctx; this.#toRoom = toRoom; this.#high = high; }

  get isOpen() { return !!this.source; }
  get listener() { return this.#desk?.listener ?? null; }
  get encoder() { return this.#desk?.encoder ?? null; }

  // Up to createSource nothing is awaited: on a phone the tap allows a file to play only at once.
  async open(kind, options = {}) {
    const mine = ++this.#tries;
    const desk = new Desk(this.#ctx);
    let source = null;
    try {
      source = await createSource(kind, {
        ctx: desk.ctx, ...options, onended: () => { if (source && this.source === source) this.onend?.(); },
      });
      await desk.ready;
      if (mine !== this.#tries) { source.stop(); desk.close(); return false; }
    } catch (e) {
      source?.stop();
      desk.close();
      if (mine !== this.#tries) return false;
      throw e;
    }
    const rawOnly = !await Encoder.canOpus();
    if (mine !== this.#tries) { source.stop(); desk.close(); return false; }

    this.#drop();
    this.#desk = desk;
    this.source = source;
    this.#name = '';
    this.#buttons = null;
    this.turn = nextTurn(this.turn);
    this.silent = false;
    this.#silentSince = 0;
    const stamp = new Stamp({ toRoom: this.#toRoom, turn: this.turn, high: this.#high(), rawOnly });
    desk.encoder.onpacket = ({ opus, pcm, seq, pts, silent }) => {
      const number = stamp.put(seq, pts, [opus, pcm]);
      this.#hush(silent, pts);
      this.onpacket?.({ opus, pcm, number, turn: this.turn });
    };
    desk.listener.delay = this.#delay;
    this.#tell();
    if (source.kind === 'file' && !source.controls.paused && source.controls.position < REWIND_MS) source.controls.seek(0);
    source.oncontrols = () => { if (this.source === source) this.onchange?.(); };
    desk.listener.setInput(source.node);
    desk.encoder.setInput(source.node);
    return true;
  }

  close() {
    this.#tries++; // also whatever is still being opened
    this.#drop();
  }

  #drop() {
    const { source } = this, desk = this.#desk;
    this.source = this.#desk = null;
    if (desk) { desk.encoder.onpacket = () => {}; desk.close(); }
    source?.stop();
  }

  // This device itself plays the untouched samples: nothing to decode, nothing lost.
  want(formats) { this.#formats = formats; this.#tell(); }
  set bitrate(bits) { this.#bitrate = bits; this.#tell(); }
  get bitrate() { return this.#bitrate; }
  #tell() {
    const e = this.encoder;
    if (!e) return;
    e.want({ opus: this.#formats.opus, pcm: true });
    if (e.bitrate !== this.#bitrate) e.bitrate = this.#bitrate;
  }

  // The lights move together with what comes out of the speakers.
  set delay(ms) { this.#delay = ms; if (this.listener) this.listener.delay = ms; }

  #hush(isSilent, at) {
    if (!isSilent) this.#silentSince = 0; else this.#silentSince ||= at;
    const silent = !!this.#silentSince && at - this.#silentSince > SILENT_AFTER;
    if (silent === this.silent) return;
    this.silent = silent;
    this.onchange?.();
  }

  // Somebody who can see into the tab knows better what plays there. '' = as the source says. Gone with the source.
  set title(text) {
    if (!this.source || text === this.#name) return;
    this.#name = text;
    this.onchange?.();
  }
  get title() { return this.#name || this.source?.title || ''; }

  // The same for buttons, in the shape of a source's own controls. null = none.
  set controls(c) {
    const told = o => o && [o.paused, o.duration, Math.round((o.position - (o.paused ? 0 : performance.now())) / 1500)].join();
    if (!this.source || told(c) === told(this.#buttons)) return;
    this.#buttons = c;
    this.onchange?.();
  }
  get controls() { return this.#buttons || this.source?.controls || null; }

  // For the views of this device: the real thing, with its buttons.
  describe() {
    const s = this.source;
    return s && {
      kind: s.kind, title: this.title, surface: s.surface || null, localMuted: !!s.localMuted,
      hasVideo: !!s.videoTrack || !!s.hasVideo, controls: this.controls,
    };
  }

  // For everybody else, as plain data.
  offer() {
    const s = this.source, c = this.controls;
    return s && {
      n: this.turn, kind: s.kind, title: this.title, silent: this.silent,
      controls: c ? {
        paused: c.paused, position: Math.round(c.position || 0), duration: Math.round(c.duration || 0),
        index: c.index ?? 0, count: c.count ?? 1, preview: !!c.preview,
      } : null,
    };
  }

  press(action, value) {
    const c = this.controls;
    if (['play', 'pause', 'seek', 'next', 'prev'].includes(action)) c?.[action]?.(value);
  }
}
