// A sound address as a source: a song, a podcast, a radio station. Any device can play it, phones too.
//
//   const source = await createLinkSource({ ctx, link, title, onended });      same shape as in source.js
//
// Call it straight from the tap: on a phone that is what allows the sound. `controls` are those of a file. For a station
// `controls.live` is true, its duration is 0, and play() after pause() joins again where the station is now.
//
// Errors carry a `code`:
//   'link-closed'       there is sound, but its server does not allow other pages to use it (CORS). Browsers then play on
//                       and hand us silence without a word, so this is found out beforehand
//   'link-broken'       nobody answers there, or it is no sound: a web page, for instance
//   'link-unsupported'  this browser cannot play it, or not in a way we can send on
//
// Two ways, because of Safari (measured in WebKit 26.6 on a Mac, which has the same engine as an iPhone):
//   Songs, with a length    a media element into Web Audio. Works everywhere.
//   Endless streams         the element plays them, but Web Audio gets nothing from it but silence, for HLS as well. And by
//                           its source WebKit silences an element's own way to the speaker only where Web Audio takes the
//                           sound over: the station would be heard here, early, and nowhere else. So we fetch and decode
//                           streams ourselves (mp3 and AAC, that is nearly every station). Needs AudioDecoder, Safari 26.
import { FrameCutter } from './link-frames.js';
import { Resampler } from './link-resampler.js';

const ANSWER_MS = 9000;          // a server that has not answered by then is not there
const READY_MS = 25_000;         // … and a song has to have begun by then. The Internet Archive sometimes takes 20 s
const SILENT_MS = 8000;          // a stream that has not sent anything for so long is dead
const PLENTY = 20;               // s decoded and waiting: stop reading for a while
const AGAIN_MS = [500, 1000, 2000, 4000, 8000, 15000]; // a phone changes from Wi-Fi to mobile, a station restarts

const fail = (code, message) => Object.assign(new Error(message), { code });
const closed = () => fail('link-closed', 'The server of this link does not allow other pages to play it.');
const broken = why => fail('link-broken', why || 'There is no sound at this address.');
const unsupported = () => fail('link-unsupported', 'This browser cannot send this kind of link to the others.');

const base = { kind: 'link', surface: null, videoTrack: null, hasVideo: false, media: null, file: null, oncontrols: null, localMuted: true };

export async function createLinkSource({ ctx, link, title, onended = () => {} }) {
  // Before the first await: phones allow sound only to an element that was touched during the tap.
  const el = new Audio();
  el.crossOrigin = 'anonymous';  // without permission this fails, instead of giving silence
  el.preload = 'auto';
  el.load();

  let url = addressOf(link), answer = await open(url);
  for (let hops = 0; isPlaylist(answer); hops++) {
    const next = hops < 3 && firstIn(await answer.text(), answer.url || url);
    if (!next) throw broken();
    url = next;
    answer = await open(url);
  }
  const type = typeOf(answer);
  const drop = () => answer.body?.cancel().catch(() => {});
  if (!answer.ok) { drop(); throw broken(`The server says ${answer.status}.`); }
  if (/^(text\/html|application\/(xhtml|json))/.test(type)) { drop(); throw broken('This is a web page, not a sound.'); }

  const name = title || nameFrom(url);
  const isHls = /mpegurl/.test(type) || /\.m3u8$/i.test(new URL(url).pathname);
  const isEndless = !isHls && !answer.headers.get('content-length') && !answer.headers.get('content-encoding');
  if (isEndless && typeof AudioDecoder === 'function' && /mpeg|mp3|aac|octet-stream|^$/.test(type)) {
    return streamSource({ ctx, url, answer, title: name, onended });
  }
  drop();
  return elementSource({ ctx, el, url, title: name, onended, prove: isHls || isEndless });
}

// ---- finding out ---------------------------------------------------------------------------------------------------

function addressOf(link) {
  let u;
  try { u = new URL(String(link).trim()); } catch { throw broken('This is not an address.'); }
  // From a safe page a browser asks only safe addresses. Many servers answer to both.
  if (u.protocol === 'http:' && location.protocol === 'https:') u.protocol = 'https:';
  if (!/^https?:$/.test(u.protocol)) throw broken('This is not an address on the web.');
  return u.href;
}

async function open(url, signal) {
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), ANSWER_MS);
  signal?.addEventListener('abort', () => abort.abort(), { once: true });
  try {
    // Nothing about this page goes along: no cookies, no address with the relay in it.
    const res = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: abort.signal });
    res.abort = () => abort.abort();
    return res;
  } catch (e) {
    if (signal) throw e;         // a station that played before: the caller tries again
    // The browser does not say why. A silent element that asks for no permission does: if it could play, we may not.
    throw !abort.signal.aborted && await couldPlay(url) ? closed() : broken();
  } finally { clearTimeout(timer); }
}

function couldPlay(url) {
  const el = new Audio();
  el.muted = true;               // and it is never told to play
  el.preload = 'auto';
  return new Promise(done => {
    const end = is => { clearTimeout(timer); el.removeAttribute('src'); el.load(); done(is); };
    const timer = setTimeout(() => end(false), 6000);
    el.oncanplay = () => end(true);
    // Safari calls even a web page a sound of endless length, but not one with a real length.
    el.onloadedmetadata = () => { if (el.duration > 0 && el.duration < Infinity) end(true); };
    el.onerror = () => end(false);
    el.src = url;
    el.load();
  });
}

const typeOf = res => (res.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();

// .pls and plain .m3u: small texts with the real address in them. HLS has the same ending as .m3u, but is something else.
function isPlaylist(res) {
  const path = new URL(res.url || 'http://x/').pathname;
  return res.ok && !/\.m3u8$/i.test(path) && (/x-scpls|audio\/(x-)?mpegurl/.test(typeOf(res)) || /\.(pls|m3u)$/i.test(path));
}
function firstIn(text, from) {
  const line = /^File\d+=(.+)$/im.exec(text)?.[1] ?? text.split(/\r?\n/).find(l => l.trim() && !l.startsWith('#') && !l.startsWith('['));
  try { return addressOf(new URL(line.trim(), from).href); } catch { return null; }
}

function nameFrom(url) {
  const u = new URL(url), last = u.pathname.split('/').filter(Boolean).pop() || '';
  let name = last;
  try { name = decodeURIComponent(last); } catch {}
  name = name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[_+]+/g, ' ').trim();
  return /[a-z]{3}/i.test(name) && name.length < 80 ? name : u.hostname.replace(/^www\./, '');
}

// ---- songs ---------------------------------------------------------------------------------------------------------

async function elementSource({ ctx, el, url, title, onended, prove }) {
  // Can an element be turned down here? Not on an iPhone. There it cannot be tried out without being heard.
  el.volume = 0.5;
  const canWhisper = el.volume === 0.5;
  el.volume = 1;
  if (prove && !canWhisper) throw unsupported();

  const node = ctx.createMediaElementSource(el);
  let stopped = false, played = false;
  const changed = () => { if (!stopped) source.oncontrols?.(); };
  const controls = {
    play() { el.play().catch(changed); },
    pause() { el.pause(); },
    seek(ms) { el.currentTime = Math.max(0, ms / 1000); changed(); },
    next() {}, prev() { controls.seek(0); },
    get paused() { return el.paused || el.ended || !!el.error; },
    get position() { return el.currentTime * 1000; },
    get duration() { return Number.isFinite(el.duration) ? el.duration * 1000 : 0; },
    get live() { return el.duration === Infinity; },
    title, index: 0, count: 1, list: [{ title }],
  };
  const source = {
    ...base, node, title, controls,
    get media() { return el; },
    stop() {
      stopped = true;
      el.pause();
      el.removeAttribute('src');
      el.load();
      node.disconnect();
    },
  };
  const ready = new Promise(done => {
    const timer = setTimeout(() => done('late'), READY_MS);
    el.addEventListener('loadedmetadata', () => { clearTimeout(timer); done('yes'); }, { once: true });
    el.addEventListener('error', () => { clearTimeout(timer); done('no'); }, { once: true });
  });
  if (prove) el.volume = 0.0001;
  el.src = url;
  // A phone that does not count this as the tap any more refuses: then it stays paused, and the play button is the tap.
  el.play().catch(() => {});
  const is = await ready;
  if (is === 'late') { source.stop(); throw broken('The server takes too long.'); }
  if (is === 'no' || (prove && !await isHeardIn(ctx, node, el))) { source.stop(); throw unsupported(); }
  el.volume = 1;
  for (const type of ['play', 'pause', 'durationchange', 'ended']) el.addEventListener(type, changed);
  el.addEventListener('playing', () => { played = true; });
  // The connection broke in the middle and the browser gave up.
  el.addEventListener('error', () => { if (!stopped) { if (played || el.currentTime > 0) onended(); else changed(); } });
  return source;
}

// Real sound in what Web Audio gets? Two seconds of nothing at all, down to the last bit, is no music.
async function isHeardIn(ctx, node, el) {
  const ear = new AnalyserNode(ctx, { fftSize: 2048 }), x = new Float32Array(2048);
  node.connect(ear);
  try {
    for (const until = performance.now() + 8000; performance.now() < until && el.currentTime < 2;) {
      await new Promise(r => setTimeout(r, 50));
      ear.getFloatTimeDomainData(x);
      if (x.some(v => v !== 0)) return true;
      if (el.error) return false;
    }
    return false;
  } finally { node.disconnect(ear); }
}

// ---- stations ------------------------------------------------------------------------------------------------------

async function streamSource({ ctx, url, answer, title, onended }) {
  await ctx.audioWorklet.addModule(new URL('./link-worklet.js', import.meta.url));
  const node = new AudioWorkletNode(ctx, 'unison-link', { numberOfInputs: 0, outputChannelCount: [2] });
  let stopped = false, paused = false, isOver = false;
  let run = null;                // { abort }: the connection that counts
  let waiting = 0, room = null;  // frames decoded and not played yet; resolves when there is room again
  const changed = () => { if (!stopped) source.oncontrols?.(); };

  node.port.onmessage = ({ data }) => {
    waiting = data.queued;
    if (waiting < (PLENTY - 5) * ctx.sampleRate) { room?.(); room = null; }
    if (data.over && !isOver) { isOver = true; run = null; changed(); }
  };

  const controls = {
    play() {
      if (stopped || (!paused && !isOver)) return;
      paused = isOver = false;
      node.port.postMessage({ t: 'clear' });
      keepPlaying();
      changed();
    },
    pause() {
      if (paused) return;
      paused = true;
      leave();
      changed();
    },
    seek() {}, next() {}, prev() {},
    get paused() { return paused || isOver; },
    position: 0, duration: 0, live: true,
    title, index: 0, count: 1, list: [{ title }],
  };
  const source = {
    ...base, node, title, controls,
    stop() { stopped = true; leave(); node.port.onmessage = null; node.disconnect(); },
  };

  function leave() {
    run?.abort();
    run = null;
    room?.(); room = null;
    node.port.postMessage({ t: 'clear' });
  }

  // Joins, and joins again whenever the line breaks. `first` is the connection that is open already.
  async function keepPlaying(first) {
    const abort = new AbortController(), me = run = { abort: () => { abort.abort(); first?.abort(); } };
    for (let tries = 0; run === me; tries++) {
      try {
        const res = tries || !first ? await open(url, abort.signal) : first;
        if (!res.ok) throw new Error('status ' + res.status);
        const since = performance.now();
        const heard = await listen(res, () => run === me, () => { tries = 0; });
        if (run !== me) return;
        // It ended by itself, and what came was sent faster than it plays: a song without a length, no station.
        const took = (performance.now() - since) / 1000;
        if (heard && (took < 3 || heard > took + 12)) { node.port.postMessage({ t: 'last' }); return; }
      } catch (e) {
        if (run !== me) return;
        if (typeof e.code === 'string') { onended(); return; } // ours. An aborted fetch has a code too, but a number
      }
      if (tries >= AGAIN_MS.length) { onended(); return; }
      await new Promise(r => setTimeout(r, AGAIN_MS[tries]));
    }
  }

  // Reads one connection to its end. Resolves to the seconds of sound in it.
  async function listen(res, isMine, onsound) {
    const reader = res.body.getReader(), cutter = new FrameCutter();
    let decoder = null, format = '', frames = 0, seconds = 0, sampler = null, sounds = false, error = null;
    let runUp = 0, joint = true;
    let last = performance.now();
    const watch = setInterval(() => { if (performance.now() - last > SILENT_MS && !room) res.abort?.(); }, 1000);
    const got = data => {
      const n = data.numberOfFrames, l = new Float32Array(n), r = new Float32Array(n);
      data.copyTo(l, { planeIndex: 0, format: 'f32-planar' });
      data.copyTo(r, { planeIndex: data.numberOfChannels > 1 ? 1 : 0, format: 'f32-planar' });
      const rate = data.sampleRate; // not always what the stream says: HE-AAC comes out twice as fast
      data.close();
      if (!isMine()) return;
      // The first two frames of a new decoder are its run-up, partly silence: they would be a hole at every joint.
      const drop = Math.min(n, Math.round(runUp * rate));
      runUp = Math.max(0, runUp - n / rate);
      if (drop === n) return;
      if (sampler?.from !== rate) sampler = new Resampler(rate, ctx.sampleRate);
      const [ol, or] = sampler.push(l.subarray(drop), r.subarray(drop));
      if (!ol.length) return;
      waiting += ol.length;
      node.port.postMessage({ l: ol, r: or, joint }, [ol.buffer, or.buffer]);
      joint = false;
      if (!sounds) { sounds = true; onsound(); }
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || !isMine()) break;
        last = performance.now();
        for (const f of cutter.push(value)) {
          if (f.format !== format) { // also in the middle: some stations send their advertisements in another format
            await decoder?.flush().catch(() => {});
            decoder?.close();
            const { supported } = await AudioDecoder.isConfigSupported(f.config).catch(() => ({}));
            if (!supported) throw unsupported();
            decoder = new AudioDecoder({ output: got, error: e => { error = e; } });
            decoder.configure(f.config);
            format = f.format;
            runUp = 2 * f.frames / f.rate;
            joint = true;
          }
          if (error) throw error;
          decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(frames / f.rate * 1e6), data: f.data }));
          frames += f.frames;
          seconds += f.frames / f.rate;
        }
        // Nothing that could be cut out of this much is no mp3 and no AAC.
        if (!format && cutter.skipped > 200_000) throw unsupported();
        while (isMine() && waiting > PLENTY * ctx.sampleRate) await new Promise(r => { room = r; });
        last = performance.now();
      }
      if (decoder?.state === 'configured') await decoder.flush();
      return sounds ? seconds : 0;
    } finally {
      clearInterval(watch);
      reader.cancel().catch(() => {});
      if (decoder && decoder.state !== 'closed') decoder.close();
    }
  }

  // The first sound decides whether this works at all.
  await new Promise((done, no) => {
    const giveUp = e => { stopped = true; leave(); node.disconnect(); no(e); };
    const timer = setTimeout(() => giveUp(broken('The station does not send anything.')), ANSWER_MS);
    const { onmessage } = node.port;
    node.port.onmessage = m => {
      onmessage(m);
      if (!m.data.queued) return;
      clearTimeout(timer);
      node.port.onmessage = onmessage;
      onended = ended;
      done();
    };
    const ended = onended;
    onended = () => { clearTimeout(timer); giveUp(unsupported()); };
    keepPlaying(answer);
  });
  return source;
}
