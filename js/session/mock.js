// The shape the views are built against, with data that moves. The real sessions (host.js, sat.js) match it exactly.
//
// Anybody in the room can be the one that plays. One device holds the room together, the hub; people never read that word.
//
// BOTH SESSIONS, exactly the same on both
//   playing   null | { id, name, color, self: boolean, title, kind, controls }     whose sound everybody hears now
//             kind      as in source
//             controls  null (nothing to press, like a tab) | { paused, position, duration, index, count, preview }: a plain copy
//                       of the playing device's controls, new on every change. ms; position as it was then, it does not
//                       tick. preview = the service gives only a part of the song (Spotify without an account: 30 s)
//   source    null | { kind: 'tab'|'file'|'mic'|'test'|'stage'|…, title, surface, localMuted, hasVideo, controls }
//             what this device itself puts on; null when nobody or somebody else plays
//             controls: null or { play(), pause(), seek(ms), next(), prev(), paused, position, duration, title, index, count }
//   can       { tab, tabMute, mic, stage }     booleans. stage = this device could play links in a player window, the stage
//             (Chrome or Edge on a computer)
//   stage     'closed' | 'opening' | 'open'    the player window of this device. It takes one click here and one "Allow" in the
//             browser to open; from then on every link plays without a question, also with the window minimised
//   wish      null | { link, by, on, state: 'sent'|'asks'|'playing'|'nobody'|'failed' }   somebody asked for a link to be played.
//             by = name of who asked, on = name of the device it went to ('' for 'nobody': no such device in the room).
//             'sent'  = to a device whose stage is open: it starts there by itself
//             'asks'  = no stage is open. That computer shows the question (asked), a click there is needed
//             The same on every device. null again when something else is put on or it stops; 'nobody' and 'failed' go by
//             themselves after 10 seconds, 'asks' becomes 'failed' after 2 minutes without an answer
//   asked     null | { link, by, title }       only on the computer the wish asks: "Mia wants to play … : Play". The click there
//             calls chooseSource('stage', { link }). title = '' when nobody knows it. null again when it was answered, when
//             somebody wishes for something else or puts something on, or after 2 minutes
//   error     null | { code, message, system }  // 'capture-denied', 'no-audio', 'mic-denied', 'mic-missing', 'not-a-tab',
//             'capture-unsupported', 'file-unsupported', …: what source.js says. It belongs to this device alone
//   devices   [ device ]     this device first (self: true), the others in the order they came. On a satellite each one has
//             only { id, self, name, kind, color, colorId, state, stage }
//             stage: 'none' (it could not) | 'closed' | 'open'
//   hub       boolean: this device holds the room together (always true on the host session)
//   home      boolean: whoever holds the room is always there, its code stays for good (see WHO IS ALWAYS THERE)
//   offers    null | { spotify: 'Web Player (Chrome)', search: '…' }   search: it finds songs on the services named there, see askHome.
//             spotify: what the device that holds the room plays when somebody starts it in the
//             service's own app: name of the service → name of that device over there
//   finds     boolean: some device in the room has a key to search YouTube (finding.js), so nearly every song can be found
//   lineup    null | { step: 'listening'|'moving'|'checking'|'done'|'failed', done, total, spreadMs, beforeMs, why }
//             the microphone of this device hears the music and lines everybody up, about 15 s, while the music goes on; one
//             device after the other is silent for a moment. done, total in ms. spreadMs = how far apart they are now, beforeMs
//             = before; null when that could not be heard. why = '' or what is missing: 'silent' | 'unheard' | 'noisy' |
//             'repeats' | 'echo' | 'worse' (everybody was put back) | 'alone' | 'busy' (somebody else is at it) | 'mic-denied' |
//             'mic-missing' | other words. Only on the device that listens. `tuned` of the devices says who is lined up
//
//   start()                                  // call from a click: unlocks the sound
//   chooseSource(kind, { file, files, deviceId, link, … })   stopSource()
//             Whoever starts something is the one that plays from then on, the one before stops by itself: its source turns
//             null, its playing names the new one. stopSource() stops only what this device plays
//   wish(link)                               // call from a click: somebody please play this link. It goes to a device with an
//             open stage (the one that plays already, else the hub, else the first). None open: a computer that could plays it
//             itself, the click counts for that; from a phone it asks a computer (same order); none there: 'nobody'
//   findVideo(song) → Promise of video ids   // for js/find/find.js: asks that device. song = { title, artist, ms }
//   askHome(text) → Promise of { spotify, soundcloud, youtube }: lists of songs. Only where offers.search is set (js/session/asking.js)
//   openStage()                              // from a click: opens the stage without a link, to be ready for what comes
//   transport('play'|'pause'|'next'|'prev'|'seek', ms?)      // reaches whoever plays; nothing happens without controls
//   setName(name)         dismissError()
//   lineUp()              cancelLineUp()      dismissLineUp()     // call lineUp() from a click: it opens the microphone
//   levels() → { rms, peak, low } for the present moment, meant for requestAnimationFrame (not in state)
//   bands(out: Float32Array) → out: the sound of the room from bass to treble, 0..1 each, as many as out has places
//
// HOST state, besides
//   phase     'idle' (nobody plays) | 'live' | 'paused' (what plays is silent or stopped sending), whoever plays
//   room      'K7MX2P'            link  'https://…/unison/#K7MX2P'
//   signal    { up: 2, total: 3 } // meeting points reachable; 0 = nobody new can attach right now
//   level     0..1
//   delay     { mode: 'auto'|'music'|'film'|'manual', ms: 350, needMs: 62 }   // needMs = the smallest that would work now
//   layout    'party' | 'surround'
//   tuning    null | { step: 'listening'|'playing'|'done'|'failed', id, done, total, results, message }
//
// device, on the host
//   { id, self, name, kind: 'phone'|'tablet'|'laptop'|'desktop', color: '#FF6B57', colorId: 'coral', stage: 'none'|'closed'|'open',
//     state: 'joining'|'syncing'|'ok'|'late'|'away'|'waiting', // ok = keeps to the clock, no more: how late its speaker
//                                                              // is, only tuning knows; late = cannot keep up with the
//                                                              // delay; away = lost, may come back; waiting = needs a
//                                                              // tap on that device
//     role: 'all'|'left'|'right'|'center'|'rear-left'|'rear-right'|'sub', x: -1..1, y: -1..1,
//     gain: 0..1, muted, trim: ms, tuned: boolean (the microphone measured it in this room, trim makes up for it),
//     level: 0..1, how loud it really was on that device in the last second (after its mute; 0 = nothing came out),
//     errorMs (the player's own view against the clock, not what is heard), rtt, jitter, bufferMs, outLatencyMs, needMs, lost, codec: 'opus'|'pcm',
//     path: 'direct' (same network) | 'internet' (straight, over the internet) | 'relay' (through our own relay) }
//
// HOST actions, besides
//   setDelay(mode, ms?)   setLayout(layout)
//   setDevice(id, { name?, gain?, muted?, trim?, role?, x?, y? })
//   identify(id)          kick(id)
//   tune()                cancelTuning()      dismissTuning()      // with clicks, for when nothing plays. message 'alone' with
//                         fewer than two devices that can be heard
//   newRoom()
//   setOffers(offers)                        // see offers. null = nothing. Everybody in the room learns it at once
//   setDesk(fn)   deskSays(answer)           // whoever looks after this page from outside finds songs and starts them (js/session/asking.js)
//   setControls({ paused, position, duration } | null)     // buttons for the tab it plays; pressing one tells the desk
//   setTitle(text)                           // for the source this device plays now: what a tab plays only somebody who sees into
//                                            // it can know. '' = as before. A new source begins without it
//
// SATELLITE state, besides
//   phase     'ready' (tap to attach) | 'searching' | 'connecting' | 'syncing' | 'playing' (also when it is this device's own
//             sound) | 'quiet' (attached, nothing is playing) | 'lost' (trying to come back) | 'blocked' (the two networks
//             do not let the devices reach each other and there is no relay: join the same Wi-Fi or one phone's hotspot; it
//             keeps trying) | 'detached' | 'kicked' | 'error'
//   room, name, kind, color, colorId, role, layout
//   hostName  the device that holds the room together, '' until it was found. Not the one that plays: that is playing.name
//   gain, muted, trim, delay
//   inSync    boolean: it keeps to the clock. Heard as one only when also
//   tuned     boolean, as in device
//   errorMs, rtt, bufferMs, outLatencyMs, needMs, lost, codec, path
//   others    3                   // devices attached besides this one, the host included
//   identify  0                   // counts up when the host asks this device to show itself
// SATELLITE actions, besides
//   attach({ name? })               // call from a tap: it unlocks the sound. chooseSource() before that attaches as well
//   detach()   setGain(0..1)   setMuted(bool)   setTrim(ms)
//
// WHEN THE DEVICE THAT HOLDS THE ROOM TOGETHER IS GONE. Nothing happens by itself. On a satellite
//   orphan    boolean: the room has nobody any more who holds it together. Only together with phase 'lost', about 5 seconds after
//             that. Never when it is only this device that is cut off. False again by itself when somebody else carries on or
//             the device comes back. True also after a reload of a page that was in the room before
//   silent    boolean: nobody answers in this room, for about 5 seconds, though the way to the meeting points works. Also in a
//             room this device was never in, and in one with `home`, where nobody else can carry on (orphan stays false)
//   carryOn() // call from a tap ("Carry on from here"): this device holds the room together from then on, under the same
//             code; places, names, colours, trims, layout and delay are kept. The others find it by themselves within about a
//             second. What a satellite plays goes on. When two tap, the first one wins and the other one simply joins
// The page and its session stay as they are: `hub` turns true, hostName is its own name, everything else goes on, also the
// actions. Those who were there before are in devices as 'away' until they are back. A device that comes back later joins like
// any other: its host page turns into the satellite page (app.js: session.onmoved), attached at once or with phase 'ready' when
// the browser wants a tap first.
//
// WHO IS ALWAYS THERE. A computer that nobody looks at opens the page with ?host&home. Its room is kept in localStorage (not in the
// tab), so the code, the places and the name are the same after every restart. localStorage['unison.room'] = '"……"' before the page is
// opened gives it a code (one that stands nowhere in here: whoever knows it can come in), setName('Home') its name. Every device remembers the rooms it was in, on that device only
// (js/session/rooms.js): the ones with `home` for good, others for a day, three at most. Its NAME stands in config.js (HOME) and on the
// start page of every device; the code never does.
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

const wait = ms => new Promise(r => setTimeout(r, ms));
const seat = [[0, -0.75], [-0.7, -0.55], [0.72, -0.5], [-0.68, 0.62], [0.7, 0.66], [0, 0.85]];
const people = [
  ['Notebook', 'laptop', 'ok'], ['Mia’s iPhone', 'phone', 'ok'], ['Pixel 9', 'phone', 'ok'],
  ['iPad kitchen', 'tablet', 'late'], ['Jonas', 'phone', 'syncing'], ['Old Galaxy', 'phone', 'away'],
];
const small = ({ id, self, name, kind, color, colorId, state, stage }) => ({ id, self, name, kind, color, colorId, state, stage });
const isComputer = kind => kind === 'laptop' || kind === 'desktop';
const TITLES = { tab: 'Spotify – Web Player', mic: 'Microphone', test: 'Test beat' };

// What is the same on both. `lead` = what goes along with a change of the sound (phase).
function common(s, { onsource }) {
  let lineups = 0;
  const me = () => s.state.devices.find(d => d.self);
  const plain = c => c && { paused: c.paused, position: c.position, duration: c.duration, index: c.index, count: c.count, preview: !!c.preview };
  const put = (device, { title, kind, controls = null }) => {
    s.set({ playing: { id: device.id, name: device.name, color: device.color, self: device.self, title, kind, controls: plain(controls) } });
  };

  // A list of files that can be paused and stepped through.
  function controlsFor(names) {
    const change = p => {
      const { source } = s.state;
      if (!source) return;
      const controls = { ...source.controls, ...p };
      controls.title = names[controls.index];
      const next = { ...source, title: controls.title, controls };
      s.set({ source: next });
      put(me(), next);
    };
    const step = by => change({ index: Math.max(0, Math.min(names.length - 1, s.state.source.controls.index + by)), position: 0 });
    return {
      paused: false, position: 0, duration: 214_000, title: names[0], index: 0, count: names.length,
      play: () => change({ paused: false }), pause: () => change({ paused: true }), seek: position => change({ position }),
      next: () => step(1), prev: () => step(-1),
    };
  }

  const actions = {
    get state() { return s.state; }, subscribe: s.subscribe, levels, bands,
    async start() {},
    async chooseSource(kind, o = {}) {
      const names = [...(o.files || (o.file ? [o.file] : []))].map(f => f.name.replace(/\.[^.]+$/, ''));
      const controls = kind === 'file' ? controlsFor(names.length ? names : ['Song']) : null;
      const title = kind === 'file' ? controls.title : kind === 'stage' ? o.link : TITLES[kind] || kind;
      const source = { kind, title, surface: kind === 'tab' ? 'browser' : null, localMuted: kind !== 'mic', hasVideo: kind === 'tab', controls };
      onsource(true);
      if (kind === 'stage' && s.state.stage !== 'open') await actions.openStage();
      s.set({ source, error: null, asked: null, wish: kind === 'stage' && s.state.wish ? { ...s.state.wish, state: 'playing' } : null });
      put(me(), source);
    },
    stopSource() { if (s.state.source) { onsource(false); s.set({ source: null, playing: null, wish: null }); } },
    async wish(link) {
      const could = s.state.devices.filter(d => d.stage !== 'none'), open = could.find(d => d.stage === 'open');
      if (!open && s.state.can.stage) { await actions.openStage(); await actions.chooseSource('stage', { link }); return; }
      const on = open || could[0];
      const say = state => s.set({ wish: { link, by: me().name, on: on?.name || '', state } });
      if (!on) { say('nobody'); await wait(10_000); s.set({ wish: null }); return; }
      say(open ? 'sent' : 'asks');
      await wait(open ? 1200 : 5000); // or until somebody has clicked there
      if (s.state.wish?.link !== link) return;
      if (on.self) await actions.chooseSource('stage', { link });
      else { onsource(true); s.set({ source: null }); put(on, { title: link, kind: 'stage' }); }
      say('playing');
    },
    async openStage() {
      if (s.state.stage !== 'closed') return;
      s.set({ stage: 'opening' });
      await wait(1200);
      s.set({ stage: 'open', devices: s.state.devices.map(d => d.self ? { ...d, stage: 'open' } : d) });
    },
    // Only here: somebody on a phone wishes for a link, and this computer is asked.
    mockAsk(asked = { link: 'https://youtu.be/dQw4w9WgXcQ', by: 'Mia’s iPhone', title: 'Never Gonna Give You Up' }) {
      s.set({ asked, wish: { link: asked.link, by: asked.by, on: me().name, state: 'asks' } });
    },
    transport(action, value) {
      const { source, playing } = s.state;
      if (source?.controls) { source.controls[action]?.(value); return; }
      if (!playing?.controls) return;
      const c = { ...playing.controls };
      if (action === 'play' || action === 'pause') c.paused = action === 'pause';
      if (action === 'seek') c.position = value;
      if (action === 'next') c.index = Math.min(c.count - 1, c.index + 1);
      if (action === 'prev') c.index = Math.max(0, c.index - 1);
      s.set({ playing: { ...playing, controls: c } });
    },
    async lineUp() {
      const mine = ++lineups, total = 15_000, show = p => s.set({ lineup: { ...s.state.lineup, ...p } });
      s.set({ lineup: { step: 'listening', done: 0, total, spreadMs: null, beforeMs: null, why: '' } });
      for (let done = 0; done < total; done += 500) {
        await wait(150);
        if (mine !== lineups) return;
        show({ done, step: done < 9000 ? 'listening' : done < 11_000 ? 'moving' : 'checking' });
      }
      show({ step: 'done', done: total, spreadMs: 0.8, beforeMs: 46 });
      s.set({ devices: s.state.devices.map(d => 'tuned' in d ? { ...d, tuned: true } : d), ...('tuned' in s.state ? { tuned: true } : {}) });
    },
    cancelLineUp() { lineups++; s.set({ lineup: null }); }, dismissLineUp() { s.set({ lineup: null }); },
    dismissError() { s.set({ error: null }); },
    mockSet: s.set, // only here: lets a test page show any state
    // Only here: somebody else puts something on, and this device stops.
    mockTakeover(id, what = { title: 'Holiday mix', kind: 'file', controls: { paused: false, position: 0, duration: 214_000, index: 0, count: 12 } }) {
      const device = s.state.devices.find(d => d.id === id);
      onsource(true);
      s.set({ source: null, wish: null, asked: null });
      put(device, what);
    },
  };
  return actions;
}

const can = { tab: true, tabMute: true, mic: true, stage: true };
const tabOf = d => ({ id: d.id, name: d.name, color: d.color, self: d.self, title: 'Spotify – Web Player', kind: 'tab', controls: null });

export function mockHostSession({ devices = 5, live = true } = {}) {
  const make = (i) => ({
    id: 'd' + i, self: i === 0, name: people[i][0], kind: people[i][1], state: people[i][2],
    color: COLORS[i].hex, colorId: COLORS[i].id, role: roleForPosition({ x: seat[i][0], y: seat[i][1] }), x: seat[i][0], y: seat[i][1],
    gain: 0.8, muted: false, trim: i === 3 ? -140 : 0, tuned: i > 0 && i < 4, stage: isComputer(people[i][1]) ? 'closed' : 'none',
    level: ['ok', 'late'].includes(people[i][2]) && i ? 0.2 : 0,
    errorMs: 0.3 * i, rtt: i ? 3 + i : 0, jitter: 1.2, bufferMs: 280, outLatencyMs: i === 3 ? 180 : 24,
    needMs: i === 3 ? 390 : 55, lost: 0, codec: 'opus', path: 'direct',
  });
  const source = { kind: 'tab', title: 'Spotify – Web Player', surface: 'browser', localMuted: true, hasVideo: true, controls: null };
  const all = Array.from({ length: Math.min(devices, people.length) }, (_, i) => make(i));
  const s = store({
    phase: live ? 'live' : 'idle', room: 'K7MX2P', link: 'https://exif88.github.io/unison/#K7MX2P', hub: true,
    signal: { up: 2, total: 3 }, source: live ? source : null, playing: live ? tabOf(all[0]) : null, wish: null, asked: null, stage: 'closed', level: 0.4, home: false, offers: null,
    delay: { mode: 'auto', ms: 350, needMs: 62 }, layout: 'party', devices: all,
    tuning: null, lineup: null, error: null, can,
  });
  const patchDevice = (id, p) => s.set({ devices: s.state.devices.map(d => d.id === id ? { ...d, ...p } : d) });
  setInterval(() => s.set({
    devices: s.state.devices.map(d => d.state === 'ok' && !d.self
      ? { ...d, errorMs: +(Math.random() * 1.4 - 0.7).toFixed(2), rtt: +(3 + Math.random() * 3).toFixed(1) } : d),
  }), 1000);
  let run = 0;
  return Object.defineProperties({
    setName(name) { patchDevice(s.state.devices[0].id, { name }); },
    setDelay(mode, ms) {
      s.set({ delay: { ...s.state.delay, mode, ms: ms ?? { auto: 120, music: 350, film: 90 }[mode] ?? s.state.delay.ms } });
    },
    setLayout(layout) { s.set({ layout }); },
    setDevice(id, p) { patchDevice(id, 'x' in p && !p.role ? { ...p, role: roleForPosition(p) } : p); },
    identify() {}, kick(id) { s.set({ devices: s.state.devices.filter(d => d.id !== id) }); },
    async tune() {
      const mine = ++run;
      const ds = s.state.devices.filter(d => d.state === 'ok' || d.state === 'late');
      s.set({ tuning: { step: 'listening', id: null, done: 0, total: ds.length, results: {}, message: '' } });
      for (let i = 0; i < ds.length; i++) {
        await wait(900);
        if (mine !== run) return;
        s.set({ tuning: { ...s.state.tuning, step: 'playing', id: ds[i].id, done: i } });
      }
      await wait(900);
      if (mine !== run) return;
      const results = Object.fromEntries(ds.map((d, i) => [d.id, { offsetMs: i * 7.3, confidence: 0.9, heard: true }]));
      s.set({
        tuning: { step: 'done', id: null, done: ds.length, total: ds.length, results, message: '' },
        devices: s.state.devices.map(d => results[d.id] ? { ...d, tuned: true } : d),
      });
    },
    cancelTuning() { run++; s.set({ tuning: null }); }, dismissTuning() { s.set({ tuning: null }); },
    newRoom() { s.set({ room: 'P4RTY9', link: 'https://exif88.github.io/unison/#P4RTY9' }); },
  }, Object.getOwnPropertyDescriptors(common(s, { onsource: is => s.set({ phase: is ? 'live' : 'idle' }) })));
}

export function mockSatSession({ room = 'K7MX2P', phase = 'ready', kind = 'phone' } = {}) {
  const all = people.slice(0, 5).map(([name, k, state], i) => ({
    id: 'd' + i, self: i === 1, name, kind: i === 1 ? kind : k, color: COLORS[i].hex, colorId: COLORS[i].id, state, stage: isComputer(i === 1 ? kind : k) ? 'closed' : 'none',
  }));
  const devices = [all[1], all[0], ...all.slice(2)].map(small);
  const attached = phase === 'playing' || phase === 'quiet';
  const here = isComputer(kind);
  const s = store({
    phase, room, name: 'Mia’s iPhone', kind, color: COLORS[1].hex, colorId: COLORS[1].id, hostName: 'Notebook', hub: false,
    role: 'all', layout: 'party', gain: 0.8, muted: false, trim: 0, delay: 350, inSync: phase === 'playing',
    errorMs: 0.4, rtt: 4.1, bufferMs: 290, outLatencyMs: 22, needMs: 51, lost: 0, codec: 'opus', path: 'direct',
    others: 4, identify: 0, dataMB: 0, error: null, tuned: false, lineup: null, orphan: false, silent: false, home: false, offers: null,
    devices: attached ? devices : devices.slice(0, 1), playing: phase === 'playing' ? tabOf(devices[1]) : null, source: null, wish: null, asked: null, stage: 'closed',
    can: { tab: here, tabMute: here, mic: true, stage: here },
  });
  return Object.defineProperties({
    async attach({ name } = {}) {
      if (name) s.set({ name });
      for (const p of ['searching', 'connecting', 'syncing', 'playing']) {
        s.set({ phase: p, inSync: p === 'playing' });
        if (p === 'syncing') s.set({ devices, playing: tabOf(devices[1]) });
        await wait(900);
      }
    },
    // Only here: the device that holds the room together is gone.
    // Only here: the room of a device that is always there.
    mockHome({ playing = null } = {}) {
      const devices = s.state.devices.map((d, i) => (i === 1 ? { ...d, name: 'Home', kind: 'desktop', stage: 'open' } : d));
      s.set({ home: true, offers: { spotify: 'Web Player (Chrome)', search: 'Spotify, SoundCloud, YouTube' }, hostName: 'Home', devices, phase: playing ? 'playing' : 'quiet', inSync: !!playing, playing: playing && { ...tabOf(devices[1]), title: playing } });
    },
    async askHome(text) {
      await wait(300);
      const { combineDemo } = await import('../../dev/lab/home-songs.js');
      return combineDemo(text);
    },
    mockOrphan() {
      s.set({ phase: 'lost', orphan: !s.state.home, silent: true, inSync: false, source: null, playing: null, wish: null, devices: s.state.devices.map(d => d.self ? d : { ...d, state: 'away' }) });
    },
    async carryOn() {
      if (!s.state.orphan) return;
      s.set({ phase: 'quiet', orphan: false, silent: false, hub: true, hostName: s.state.name });
      await wait(900);
      s.set({ devices: s.state.devices.map((d, i) => i > 1 ? { ...d, state: 'ok' } : d) }); // the first one stays away
    },
    detach() { s.set({ phase: 'detached', source: null, playing: null, wish: null, devices: s.state.devices.slice(0, 1) }); },
    setGain(gain) { s.set({ gain }); }, setMuted(muted) { s.set({ muted }); },
    setTrim(trim) { s.set({ trim }); },
    setName(name) { s.set({ name, devices: s.state.devices.map(d => d.self ? { ...d, name } : d) }); },
  }, Object.getOwnPropertyDescriptors(common(s, { onsource: is => s.set({ phase: is ? 'playing' : 'quiet', inSync: is }) })));
}
