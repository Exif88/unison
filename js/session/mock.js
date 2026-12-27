// The shape the views are built against, with data that moves. The real sessions (host.js, sat.js) match it exactly.
//
// HOST state
//   phase     'idle' (no sound chosen yet) | 'live' | 'paused' (source is silent or stopped sending)
//   room      'K7MX2P'            link  'https://…/unison/#K7MX2P'
//   signal    { up: 2, total: 3 } // meeting points reachable; 0 = nobody new can attach right now
//   source    null | { kind: 'tab'|'file'|'mic'|'test', title, surface, localMuted, hasVideo, helper, controls }
//             helper: the Mac helper (mac/) holds every app on this Mac back, so this Mac plays along like all others
//             controls: null or { play(), pause(), seek(ms), next(), prev(), paused, position, duration, title, index, count }
//   level     0..1
//   delay     { mode: 'auto'|'music'|'film'|'manual', ms: 350, needMs: 62 }   // needMs = the smallest that would work now
//   layout    'party' | 'surround'
//   devices   [ device ]          // the host itself is always first, self: true
//   tuning    null | { step: 'listening'|'playing'|'done'|'failed', id, done, total, results, message }
//   check     null | { step: 'listening'|'done'|'failed', spreadMs, parts: [{ ms, level }], message }
//             the microphone listens while the music plays: how far apart does it really arrive? parts = every copy it
//             hears, ms after the first one, level 0..1 against the loudest; spreadMs = first to last. message when it
//             failed: 'mic-denied' | 'mic-missing' | 'too-quiet' (no music heard) | other words.
//             A result is true only for what it heard: null again when devices, trims, the delay or the source change.
//   error     null | { code, message }        // e.g. 'capture-denied', 'no-audio', 'mic-denied', 'capture-unsupported',
//             'helper-missing' (does not run), 'helper-denied' (by macOS), 'helper-blocked' (by the browser), 'helper-failed'
//   can       { tab: true, tabMute: true, mic: true }
//
// device
//   { id, self, name, kind: 'phone'|'tablet'|'laptop'|'desktop', color: '#FF6B57', colorId: 'coral',
//     state: 'joining'|'syncing'|'ok'|'late'|'away'|'waiting', // ok = keeps to the clock, no more: how late its speaker
//                                                              // is, only tuning knows; late = cannot keep up with the
//                                                              // delay; away = lost, may come back; waiting = needs a
//                                                              // tap on that device
//     role: 'all'|'left'|'right'|'center'|'rear-left'|'rear-right'|'sub', x: -1..1, y: -1..1,
//     gain: 0..1, muted, trim: ms, tuned: boolean (the microphone measured it in this room, trim makes up for it),
//     level: 0..1, how loud it really was on that device in the last second (after its mute; 0 = nothing came out),
//     original: boolean, only the host: it plays the source itself (a whole computer), so our copy is off here and it is
//               delay.ms ahead of everybody else,
//     errorMs (the player's own view against the clock, not what is heard), rtt, jitter, bufferMs, outLatencyMs, needMs, lost, codec: 'opus'|'pcm',
//     path: 'direct' (same network) | 'internet' (straight, over the internet) | 'relay' (through our own relay) }
//
// HOST actions
//   start()                                  // call from a click
//   chooseSource(kind, { file, files, deviceId, surface: 'browser'|'monitor', helper })   stopSource()
//             surface 'monitor' with helper: true = the whole Mac through the helper; without it, Chrome's own sharing
//   setDelay(mode, ms?)   setLayout(layout)
//   setDevice(id, { name?, gain?, muted?, trim?, role?, x?, y? })
//   identify(id)          kick(id)
//   tune()                cancelTuning()      dismissTuning()      checkByEar()
//   dismissError()        newRoom()
//
// SATELLITE state
//   phase     'ready' (tap to attach) | 'searching' | 'connecting' | 'syncing' | 'playing' | 'quiet' (attached, nothing
//             is playing) | 'lost' (trying to come back) | 'blocked' (the two networks do not let the devices reach each
//             other and there is no relay: join the same Wi-Fi or one phone's hotspot; it keeps trying) | 'detached' |
//             'kicked' | 'error'
//   room, name, kind, color, colorId, hostName, role, layout
//   gain, muted, trim, delay
//   inSync    boolean: it keeps to the clock. Heard as one only when also
//   tuned     boolean, as in device, and not
//   hostOriginal  boolean: the host plays the source itself, delay ms ahead of this device (device.original over there)
//   errorMs, rtt, bufferMs, outLatencyMs, needMs, lost, codec, path
//   others    3                   // devices attached besides this one, the host included
//   identify  0                   // counts up when the host asks this device to show itself
//   error     null | { code, message }
// SATELLITE actions
//   attach({ name? })               // call from a tap: it unlocks the sound
//   detach()   setGain(0..1)   setMuted(bool)   setTrim(ms)   setName(name)
//
// Both also have levels(): { rms, peak, low } for the present moment, meant for requestAnimationFrame (not in state).
// HOST also bands(out: Float32Array) → out: the outgoing sound from bass to treble, 0..1 each, as many as out has places.
import { COLORS } from '../config.js';
import { roleForPosition } from '../audio/mix.js';

function store(initial) {
  let state = initial;
  const subs = new Set();
  return {
    get state() { return state; },
    set(patch) { state = { ...state, ...patch }; for (const fn of subs) fn(state); },
    subscribe(fn) { subs.add(fn); fn(state); return () => subs.delete(fn); },
  };
}

// A fake song: a beat at 112 bpm with a slow swell, so anything that breathes has something to breathe to.
function levels() {
  const t = performance.now() / 1000;
  const beat = (t * 112 / 60) % 1;
  const kick = Math.exp(-beat * 6);
  const swell = 0.5 + 0.5 * Math.sin(t * 0.7);
  return { rms: 0.18 + 0.3 * kick + 0.12 * swell, peak: 0.35 + 0.5 * kick, low: kick };
}

function bands(out) {
  const t = performance.now() / 1000, { low } = levels();
  for (let i = 0; i < out.length; i++) {
    const x = i / out.length;
    const tune = 0.5 + 0.5 * Math.sin(t * (2 + 5 * x) + x * 40) * Math.sin(t * 1.3 + x * 9);
    out[i] = Math.max(0, Math.min(1, 0.75 * low * Math.exp(-x * 7) + (0.62 - 0.4 * x) * tune + 0.1 * low));
  }
  return out;
}

const seat = [[0, -0.75], [-0.7, -0.55], [0.72, -0.5], [-0.68, 0.62], [0.7, 0.66], [0, 0.85]];
const people = [
  ['Notebook', 'laptop', 'ok'], ['Mia’s iPhone', 'phone', 'ok'], ['Pixel 9', 'phone', 'ok'],
  ['iPad kitchen', 'tablet', 'late'], ['Jonas', 'phone', 'syncing'], ['Old Galaxy', 'phone', 'away'],
];

export function mockHostSession({ devices = 5, live = true } = {}) {
  const make = (i) => ({
    id: 'd' + i, self: i === 0, name: people[i][0], kind: people[i][1], state: people[i][2],
    color: COLORS[i].hex, colorId: COLORS[i].id, role: roleForPosition({ x: seat[i][0], y: seat[i][1] }), x: seat[i][0], y: seat[i][1],
    gain: 0.8, muted: false, trim: i === 3 ? -140 : 0, tuned: i > 0 && i < 4, original: false,
    level: ['ok', 'late'].includes(people[i][2]) && i ? 0.2 : 0,
    errorMs: 0.3 * i, rtt: i ? 3 + i : 0, jitter: 1.2, bufferMs: 280, outLatencyMs: i === 3 ? 180 : 24,
    needMs: i === 3 ? 390 : 55, lost: 0, codec: 'opus', path: 'direct',
  });
  const source = { kind: 'tab', title: 'Spotify – Web Player', surface: 'browser', localMuted: true, hasVideo: true, helper: false, controls: null };
  const s = store({
    phase: live ? 'live' : 'idle', room: 'K7MX2P', link: 'https://exif88.github.io/unison/#K7MX2P',
    signal: { up: 2, total: 3 }, source: live ? source : null, level: 0.4,
    delay: { mode: 'auto', ms: 350, needMs: 62 }, layout: 'party',
    devices: Array.from({ length: Math.min(devices, people.length) }, (_, i) => make(i)),
    tuning: null, check: null, error: null, can: { tab: true, tabMute: true, mic: true },
  });
  const patchDevice = (id, p) => s.set({ devices: s.state.devices.map(d => d.id === id ? { ...d, ...p } : d) });
  setInterval(() => s.set({
    devices: s.state.devices.map(d => d.state === 'ok' && !d.self
      ? { ...d, errorMs: +(Math.random() * 1.4 - 0.7).toFixed(2), rtt: +(3 + Math.random() * 3).toFixed(1) } : d),
  }), 1000);
  let run = 0, checks = 0;
  const original = is => {
    s.set({ check: null, devices: s.state.devices.map(d => d.self && d.original !== is ? { ...d, original: is, muted: is } : d) });
  };
  return {
    get state() { return s.state; }, subscribe: s.subscribe, levels, bands,
    async start() {},
    async chooseSource(kind, o = {}) {
      const computer = kind === 'tab' && o.surface === 'monitor';
      const title = computer ? 'This computer' : kind === 'tab' ? 'Spotify – Web Player' : kind === 'file' ? (o.files?.[0]?.name || 'Song.mp3')
        : kind === 'mic' ? 'Microphone' : 'Test beat';
      const helper = computer && !!o.helper;
      s.set({ phase: 'live', source: {
        ...source, kind, title, helper, hasVideo: kind === 'tab' && !helper, surface: computer ? 'monitor' : source.surface, localMuted: !computer || helper,
      } });
      original(computer && !helper);
    },
    stopSource() { s.set({ phase: 'idle', source: null }); original(false); },
    setDelay(mode, ms) {
      s.set({ delay: { ...s.state.delay, mode, ms: ms ?? { auto: 120, music: 350, film: 90 }[mode] ?? s.state.delay.ms } });
    },
    setLayout(layout) { s.set({ layout }); },
    setDevice(id, p) {
      const next = 'x' in p && !p.role ? { ...p, role: roleForPosition(p) } : { ...p };
      // Like the real one: our copy beside the original would be an echo.
      if ((p.original ?? s.state.devices.find(d => d.id === id)?.original) && p.muted === false) delete next.muted;
      patchDevice(id, next);
    },
    identify() {}, kick(id) { s.set({ devices: s.state.devices.filter(d => d.id !== id) }); },
    async tune() {
      const mine = ++run;
      const ds = s.state.devices.filter(d => (d.state === 'ok' || d.state === 'late') && !d.original);
      s.set({ check: null, tuning: { step: 'listening', id: null, done: 0, total: ds.length, results: {}, message: '' } });
      for (let i = 0; i < ds.length; i++) {
        await new Promise(r => setTimeout(r, 900));
        if (mine !== run) return;
        s.set({ tuning: { ...s.state.tuning, step: 'playing', id: ds[i].id, done: i } });
      }
      await new Promise(r => setTimeout(r, 900));
      if (mine !== run) return;
      const results = Object.fromEntries(ds.map((d, i) => [d.id, { offsetMs: i * 7.3, confidence: 0.9, heard: true }]));
      s.set({
        tuning: { step: 'done', id: null, done: ds.length, total: ds.length, results, message: '' },
        devices: s.state.devices.map(d => results[d.id] ? { ...d, tuned: true } : d),
      });
    },
    async checkByEar() {
      const mine = ++checks;
      s.set({ check: { step: 'listening', spreadMs: 0, parts: [], message: '' } });
      await new Promise(r => setTimeout(r, 1800));
      if (mine !== checks || s.state.check?.step !== 'listening') return;
      const ds = s.state.devices.filter(d => d.state === 'ok');
      const parts = ds.map((d, i) => ({ ms: d.original || !i ? 0 : ds[0].original ? s.state.delay.ms + i : d.tuned ? 1.4 * i : 11 * i, level: 1 - 0.2 * i }));
      s.set({ check: { step: 'done', spreadMs: Math.max(...parts.map(p => p.ms)), parts, message: '' } });
    },
    cancelTuning() { run++; s.set({ tuning: null }); }, dismissTuning() { s.set({ tuning: null }); },
    dismissError() { s.set({ error: null }); }, newRoom() { s.set({ room: 'P4RTY9', link: 'https://exif88.github.io/unison/#P4RTY9' }); },
    mockSet: s.set, // only here: lets a test page show any state
  };
}

export function mockSatSession({ room = 'K7MX2P', phase = 'ready' } = {}) {
  const s = store({
    phase, room, name: 'Mia’s iPhone', kind: 'phone', color: COLORS[1].hex, colorId: COLORS[1].id, hostName: 'Notebook',
    role: 'all', layout: 'party', gain: 0.8, muted: false, trim: 0, delay: 350, inSync: phase === 'playing',
    errorMs: 0.4, rtt: 4.1, bufferMs: 290, outLatencyMs: 22, needMs: 51, lost: 0, codec: 'opus', path: 'direct',
    others: 4, identify: 0, error: null, tuned: false, hostOriginal: false,
  });
  return {
    get state() { return s.state; }, subscribe: s.subscribe, levels,
    async attach({ name } = {}) {
      if (name) s.set({ name });
      for (const p of ['searching', 'connecting', 'syncing', 'playing']) {
        s.set({ phase: p, inSync: p === 'playing' });
        await new Promise(r => setTimeout(r, 900));
      }
    },
    detach() { s.set({ phase: 'detached' }); }, setGain(gain) { s.set({ gain }); }, setMuted(muted) { s.set({ muted }); },
    setTrim(trim) { s.set({ trim }); }, setName(name) { s.set({ name }); },
    mockSet: s.set,
  };
}
