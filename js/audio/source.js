// Where the sound comes from: a link (YouTube and the like in the player window, or a sound address), a tab, files, a
// microphone or line-in, or the built-in beat.
//
// Every source has `node` (stereo, ready to connect), `title`, `localMuted` (is the original silent on this device?) and
// `stop()`. What can change while it runs (track, play state, shared tab) is a getter; `oncontrols` says that it did.
// A source that ends by itself (sharing stopped, cable pulled) calls `onended`.
//
// Kinds and what they take: 'stage' { link }, see js/stage/stage.js · 'link' { link, title }, see link-source.js · 'tab'
// { title } or { link }, only to give it a name · 'file' { file, files } · 'mic' { deviceId } · 'test'.
//
// Errors carry a `code`. Those of the first two are listed in their own files, the others: 'capture-unsupported',
// 'capture-denied', 'no-audio', 'mic-denied', 'mic-missing', 'file-unsupported', 'not-a-tab'. `system: true` on one means macOS or Windows refused, not the person in the browser's dialog.
import { RATE } from '../config.js';
import { createLinkSource } from './link-source.js';
import { parseLink } from '../stage/link.js';
import { createStageSource } from '../stage/stage.js';

const makers = { stage: createStageSource, link: createLinkSource, tab: tabSource, file: fileSource, mic: micSource, test: testSource };

export async function createSource(kind, { ctx, onended = () => {}, ...options }) {
  if (!makers[kind]) throw new Error(`Unknown source: ${kind}`);
  return makers[kind]({ ctx, onended, ...options });
}

const fail = (code, message, more) => Object.assign(new Error(message), { code, ...more });

const base = { surface: null, videoTrack: null, hasVideo: false, media: null, file: null, controls: null, oncontrols: null };

// ---- a browser tab -----------------------------------------------------------------------------------------------
// Only a tab, never a window or the whole computer: the browser can hold a tab back, so this device plays the same
// delayed copy as everybody else. Anything else would be heard here at once and from the others later.
//
// This is the way for everything that cannot be embedded, and for Spotify with one's own account. Chrome's list has the
// tab somebody came from at the top, and only tabs in it. Which one was chosen it does not say, so the name comes from us.

async function tabSource({ ctx, title, link, onended }) {
  const devices = navigator.mediaDevices;
  if (!devices?.getDisplayMedia) throw fail('capture-unsupported', 'This browser cannot share the sound of a tab.');

  const options = {
    video: {
      width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: 30 },
      displaySurface: 'browser',
    },
    audio: {
      suppressLocalAudioPlayback: true, // a tab: silent here, because it comes back delayed from our own player
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      channelCount: 2, sampleRate: RATE,
    },
    systemAudio: 'exclude', windowAudio: 'exclude', monitorTypeSurfaces: 'exclude', selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    audioSelection: 'preferred', // the switch for the sound starts out on
  };
  // Stay on this page after the choice: the code for the other devices is here.
  if (typeof CaptureController === 'function' && 'setFocusBehavior' in CaptureController.prototype) {
    options.controller = new CaptureController();
    try { options.controller.setFocusBehavior('no-focus-change'); } catch {}
  }

  let stream;
  try {
    stream = await devices.getDisplayMedia(options);
  } catch (e) {
    if (e.name === 'NotAllowedError') {
      const system = /system/i.test(e.message);
      throw fail('capture-denied', system ? 'The computer does not let the browser record.' : 'Nothing was shared.', { system });
    }
    if (e.name === 'NotSupportedError' || e instanceof TypeError) {
      throw fail('capture-unsupported', 'This browser cannot share the sound of a tab.');
    }
    throw fail('capture-denied', e.message);
  }

  const audio = stream.getAudioTracks()[0];
  const video = stream.getVideoTracks()[0] || null;
  const isTab = video?.getSettings().displaySurface === 'browser';
  // Chrome's window still offers windows. Those cannot be held back, whatever Chrome says about them.
  if (video && !isTab) {
    for (const t of stream.getTracks()) t.stop();
    throw fail('not-a-tab', 'That was not a browser tab.');
  }
  if (!audio || audio.readyState === 'ended') {
    for (const t of stream.getTracks()) t.stop();
    // Safari and Firefox share pictures only, whatever is ticked.
    if (!audio && !devices.getSupportedConstraints().suppressLocalAudioPlayback) {
      throw fail('capture-unsupported', 'This browser shares the picture of a tab, but not its sound.');
    }
    throw fail('no-audio', 'The sound was not shared.', { system: !!audio });
  }

  if (!isTab || audio.getSettings().suppressLocalAudioPlayback !== true) {
    for (const t of stream.getTracks()) t.stop();
    throw fail('capture-unsupported', 'This browser cannot hold a tab back.');
  }

  const node = ctx.createMediaStreamSource(new MediaStream([audio]));
  audio.addEventListener('ended', () => onended());
  return {
    ...base, kind: 'tab', node,
    title: title || (link && parseLink(link)?.name) || 'A tab', surface: 'browser', localMuted: true,
    videoTrack: video, hasVideo: !!video,
    stop() {
      node.disconnect();
      for (const t of stream.getTracks()) t.stop();
    },
  };
}

// ---- files -------------------------------------------------------------------------------------------------------

// Two players take turns: while one plays, the other already holds the next file, so there is no gap worth hearing.
async function fileSource({ ctx, file, files }) {
  const list = [...(files || (file instanceof File ? [file] : file || []))]
    .filter(f => !f.type || /^(audio|video)\//.test(f.type));
  if (!list.length) throw fail('file-unsupported', 'There is nothing to play in this file.');
  const titles = list.map(f => f.name.replace(/\.[^.]+$/, ''));
  const tag = list.some(f => f.type.startsWith('video/')) ? 'video' : 'audio';

  const node = new GainNode(ctx);
  const broken = new Set();
  const players = list.length > 1 ? [makePlayer(), makePlayer()] : [makePlayer()];
  let current = players[0], index = 0, stopped = false, turn = 0;
  const changed = () => { if (!stopped) source.oncontrols?.(); };

  function makePlayer() {
    const el = document.createElement(tag);
    el.preload = 'auto';
    el.playsInline = true;
    ctx.createMediaElementSource(el).connect(node);
    const p = { el, index: -1, url: null, ready: null };
    const over = () => {
      if (p !== current || stopped || p.index !== index) return;
      if (index + 1 < list.length) go(index + 1, true); else changed();
    };
    el.addEventListener('ended', over);
    // A file that breaks off in the middle must not end the evening. (One that never began is go()'s business.)
    el.addEventListener('error', () => { if (el.currentTime > 0) over(); });
    for (const type of ['play', 'pause', 'durationchange']) el.addEventListener(type, () => { if (p === current) changed(); });
    return p;
  }

  function load(p, i) {
    if (p.index === i) return;
    if (p.url) URL.revokeObjectURL(p.url);
    p.index = i;
    p.url = i < 0 ? null : URL.createObjectURL(list[i]);
    if (!p.url) { p.el.removeAttribute('src'); p.el.load(); return; }
    p.ready = new Promise(done => {
      p.el.addEventListener('loadedmetadata', () => done(true), { once: true });
      p.el.addEventListener('error', () => done(false), { once: true });
    });
    p.el.src = p.url;
  }

  // Plays file i, or the first one after it that this browser can play. False when there is none.
  async function go(i, play) {
    const mine = ++turn;
    current.el.pause();
    for (; i < list.length; i++) {
      const p = players.find(x => x.index === i) || players.find(x => x !== current) || current;
      load(p, i);
      if (p.el.currentTime) p.el.currentTime = 0;
      // Before waiting for it to load, so that a tap on "next" still counts as the tap that allows the sound. Without
      // one, phones refuse: then it stays paused, and the play button is the tap.
      if (play) p.el.play().catch(changed);
      const ok = await p.ready;
      if (mine !== turn || stopped) return true;
      if (!ok) { broken.add(i); continue; }
      current = p;
      index = i;
      const other = players.find(x => x !== p);
      if (other) { other.el.pause(); load(other, i + 1 < list.length ? i + 1 : -1); }
      changed();
      return true;
    }
    return false;
  }

  const controls = {
    play() {
      if (current.el.ended && list.length > 1) go(0, true);
      else current.el.play().catch(changed);
    },
    pause() { current.el.pause(); },
    seek(ms) { current.el.currentTime = Math.max(0, ms / 1000); changed(); },
    next() { if (index + 1 < list.length) go(index + 1, !controls.paused); },
    prev() {
      let i = index - 1;
      while (broken.has(i)) i--;
      if (i < 0 || current.el.currentTime > 3) controls.seek(0);
      else go(i, !controls.paused);
    },
    get paused() { const { el } = current; return el.paused || el.ended || !!el.error; },
    get position() { return current.el.currentTime * 1000; },
    get duration() { return Number.isFinite(current.el.duration) ? current.el.duration * 1000 : 0; },
    get title() { return titles[index]; },
    get index() { return index; },
    count: list.length,
    list: titles.map(title => ({ title })),
  };

  const source = {
    ...base, kind: 'file', node, controls,
    localMuted: true, // the players feed the context only, never the speaker
    get title() { return titles[index]; },
    get media() { return current.el; },
    get file() { return list[index]; },
    get hasVideo() { return current.el.videoWidth > 0; },
    stop() {
      stopped = true;
      for (const p of players) { p.el.pause(); load(p, -1); }
      node.disconnect();
    },
  };
  if (!await go(0, true)) {
    source.stop();
    throw fail('file-unsupported', 'This browser cannot play this file.');
  }
  return source;
}

// ---- microphone, line-in, turntable ------------------------------------------------------------------------------

async function micSource({ ctx, deviceId, onended }) {
  if (!navigator.mediaDevices?.getUserMedia) throw fail('mic-missing', 'This browser has no microphone.');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        // Made for speech, all of it: on music it pumps, dulls and cuts out.
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: { ideal: 2 }, sampleRate: { ideal: RATE }, latency: { ideal: 0 },
      },
    });
  } catch (e) {
    if (e.name === 'NotAllowedError') throw fail('mic-denied', 'The microphone is not allowed.', { system: /system/i.test(e.message) });
    throw fail('mic-missing', e.message);
  }
  const [track] = stream.getAudioTracks();
  const node = ctx.createMediaStreamSource(stream);
  track.addEventListener('ended', () => onended());
  return {
    ...base, kind: 'mic', node, title: track.label || 'Microphone', localMuted: false,
    stop() { node.disconnect(); track.stop(); },
  };
}

// ---- the built-in beat -------------------------------------------------------------------------------------------

async function testSource({ ctx }) {
  const { left, right } = makeBeat();
  const buffer = new AudioBuffer({ length: left.length, numberOfChannels: 2, sampleRate: RATE });
  buffer.copyToChannel(left, 0);
  buffer.copyToChannel(right, 1);
  const node = new AudioBufferSourceNode(ctx, { buffer, loop: true });
  node.start();
  return {
    ...base, kind: 'test', node, title: 'Test beat', localMuted: true,
    stop() { node.stop(); node.disconnect(); },
  };
}

export const BEAT = 25600; // samples: 112.5 beats a minute, and every sixteenth falls on a whole sample
const BEATS = 32;

// Eight bars that loop without a seam. On every beat sits a dry wooden knock with a hard edge: two speakers that are
// 15 ms apart turn it into a stutter, 5 ms make it hollow. Around it a small groove, so that a room can stand it.
export function makeBeat() {
  const length = BEAT * BEATS, step = BEAT / 4, bar = BEAT * 4;
  const left = new Float32Array(length), right = new Float32Array(length);
  const hz = note => 440 * 2 ** ((note - 69) / 12);
  let seed = 7;
  const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; };

  // Tails run over the end into the beginning; that is what makes the loop seamless.
  const add = (at, seconds, gain, pan, wave) => {
    const n = Math.round(seconds * RATE), gl = gain * Math.cos((pan + 1) * Math.PI / 4) * Math.SQRT2;
    const gr = gain * Math.sin((pan + 1) * Math.PI / 4) * Math.SQRT2;
    for (let i = 0; i < n; i++) {
      const t = i / RATE, fade = Math.min(1, (n - i) / 240), v = wave(t, i) * fade, k = (at + i) % length;
      left[k] += v * gl;
      right[k] += v * gr;
    }
  };
  const TAU = 2 * Math.PI;

  // Chords first, so the ducking under each beat touches only them.
  const chords = [[57, 60, 64, 67], [53, 57, 60, 64], [48, 55, 59, 64], [55, 59, 62, 69]]; // Am7 Fmaj7 Cmaj7 G(9)
  for (let b = 0; b < 8; b++) {
    const chord = chords[b % 4];
    for (const [s, long] of [[2, .3], [5, .22], [10, .3], [13, .22]]) {
      chord.forEach((note, i) => {
        const f = hz(note + 12);
        add(b * bar + s * step, long + .25, .055, (i - 1.5) * .45, t => {
          const body = Math.exp(-t * 5) * Math.min(1, t * 300);
          return body * Math.sin(TAU * f * t + 1.4 * Math.exp(-t * 14) * Math.sin(TAU * f * 2 * t));
        });
      });
    }
  }
  // The second half answers with a tune, wandering from side to side.
  const tune = [[0, 76], [3, 79], [6, 76], [8, 74], [11, 72], [14, 69], [16, 72], [19, 76], [22, 72], [24, 69], [27, 67], [30, 69],
    [32, 71], [35, 74], [38, 79], [40, 76], [43, 74], [46, 71], [48, 74], [51, 76], [54, 79], [56, 81], [59, 79], [62, 76]];
  for (const [s, note] of tune) {
    const f = hz(note + 12);
    add(4 * bar + s * step, .5, .075, Math.sin(s * .7) * .7, t =>
      Math.exp(-t * 9) * Math.min(1, t * 500) * (Math.sin(TAU * f * t) + .35 * Math.exp(-t * 20) * Math.sin(TAU * f * 3 * t)));
  }
  for (let i = 0; i < length; i++) {
    const duck = 1 - .55 * Math.exp(-(i % BEAT) / RATE * 11);
    left[i] *= duck;
    right[i] *= duck;
  }

  const roots = [45, 41, 48, 43];
  for (let b = 0; b < 8; b++) {
    const root = roots[b % 4];
    for (const [s, up, long] of [[0, 0, .2], [3, 0, .12], [6, 12, .14], [7, 0, .1], [10, 0, .18], [11, 7, .1], [14, 12, .12], [15, 10, .1]]) {
      const f = hz(root + up);
      // Enough overtones that a phone, which has no bass, still plays the line.
      add(b * bar + s * step, long + .05, .2, 0, t => {
        const open = Math.exp(-t * 16);
        let v = 0;
        for (let h = 1; h <= 7; h++) v += Math.sin(TAU * f * h * t) / h * (h < 3 ? 1 : open);
        return v * Math.min(1, t * 400) * Math.exp(-t * 4);
      });
    }
  }

  for (let beat = 0; beat < BEATS; beat++) {
    const at = beat * BEAT, first = beat % 4 === 0;
    add(at, .28, .5, 0, t => Math.sin(TAU * (48 * t + 5.5 * (1 - Math.exp(-t * 32)))) * Math.exp(-t * 11));
    // The knock: no fade-in at all, gone after 40 ms.
    const f = first ? 2350 : 1760;
    add(at, .06, .55, 0, t => Math.exp(-t * 130) * Math.cos(TAU * f * t) + .5 * Math.exp(-t * 200) * Math.cos(TAU * f * 1.51 * t));
    if (beat % 2) {
      let low = 0;
      add(at + 96, .2, .3, .1, t => { const n = noise(); low += .35 * (n - low); return (n - low) * Math.exp(-t * 24); });
    }
    for (const [s, gain] of [[1, .035], [2, .1], [3, .05]]) {
      let last = 0;
      add(at + s * step, .05, gain, s === 2 ? -.35 : .35, t => { const n = noise(), v = n - last; last = n; return v * Math.exp(-t * 90); });
    }
  }
  // A small fill leads back to the top.
  [13, 14, 15].forEach((s, i) => add(7 * bar + s * step, .12, .22, (i - 1) * .6, t =>
    Math.sin(TAU * (150 + 60 * i) * t * (1 + .6 * Math.exp(-t * 40))) * Math.exp(-t * 22)));

  for (let i = 0; i < length; i++) {
    left[i] = Math.tanh(left[i] * .95) * .9;
    right[i] = Math.tanh(right[i] * .95) * .9;
  }
  return { left, right };
}
