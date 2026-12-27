// The device that plays: captures, encodes, sends to everybody, and plays along itself. The shape of `state` and the
// actions is documented in mock.js.
//
// Nothing about the sound hangs on a timer here: this page usually sits behind the tab with the music.
import { COLORS, OWN_RELAY, RATE, VERSION, newCode, isCode } from '../config.js';
import { now } from '../time.js';
import { createStore, remember, newId } from './store.js';
import { DelayKeeper, roomNeed } from './delay.js';
import { packSamples } from './samples.js';
import { openSignal } from '../net/signal.js';
import { HostHub } from '../net/link.js';
import { Clock } from '../sync/clock.js';
import { createSource } from '../audio/source.js';
import { Encoder } from '../audio/encoder.js';
import { Listener } from '../audio/listener.js';
import { Player } from '../audio/player.js';
import { audibleRoles, createMixNode, mixFor, roleForPosition } from '../audio/mix.js';
import { deviceKind, suggestName, unlockAudio, playThroughSilentSwitch, keepAwake } from '../ui/platform.js';
import { freeSpot } from '../ui/room-map.js';

const AWAY_KEEP = 10 * 60_000; // a phone that left keeps its place this long
const SILENT_AFTER = 1500;
const SILENCE = { rms: 0, peak: 0, low: 0 };
const BITRATE = { near: 160_000, far: 96_000 }; // mobile data costs money, and uplinks are thin

export function createHostSession() {
  const selfId = remember.get('id', 'tab') || newId();
  remember.set('id', selfId, 'tab');
  // The room outlives a reload, so everybody attached comes back by themselves.
  let room = remember.get('room', 'tab');
  if (!room || !isCode(room)) room = newCode();
  remember.set('room', room, 'tab');

  const query = OWN_RELAY ? '?relay=' + encodeURIComponent(OWN_RELAY) : '';
  const linkFor = code => `${location.origin}${location.pathname.replace(/index\.html$/, '')}${query}#${code}`;
  const seats = remember.get('seats', 'tab') || {}; // id → what the host decided about that device
  const place = { x: 0, y: -0.8, ...seats[selfId] };
  const self = {
    id: selfId, self: true, name: remember.get('name') || suggestName(), kind: deviceKind(), state: 'ok',
    color: COLORS[0].hex, colorId: COLORS[0].id, role: place.role || roleForPosition(place), x: place.x, y: place.y, gain: 1, muted: false,
    trim: remember.get('trim') || 0, tuned: remember.get('tunedIn') === room, original: false, level: 0, errorMs: 0, rtt: 0, jitter: 0, bufferMs: 0, outLatencyMs: 0, needMs: 0, lost: 0,
    codec: 'pcm', path: 'direct',
  };
  const media = navigator.mediaDevices;
  const supported = media?.getSupportedConstraints?.() || {};
  const store = createStore({
    phase: 'idle', room, link: linkFor(room), signal: { up: 0, total: 0 }, source: null, level: 0,
    delay: { mode: 'auto', ms: 350, needMs: 0 }, layout: 'party', devices: [self], tuning: null, error: null,
    can: { tab: !!media?.getDisplayMedia, tabMute: !!supported.suppressLocalAudioPlayback, mic: !!media?.getUserMedia },
  });
  const keeper = new DelayKeeper();
  const peers = new Map();   // id → { link, codec }
  let engine = null, starting = null, source = null, signal = null, hub = null;
  let tuneAbort = null, silentSince = 0, awake = null, mutedBefore = false, mixed = '';

  const device = id => store.state.devices.find(d => d.id === id);
  function patch(id, p) {
    let changed = false;
    const devices = store.state.devices.map(d => {
      if (d.id !== id) return d;
      for (const k in p) if (!Object.is(p[k], d[k])) { changed = true; return { ...d, ...p }; }
      return d;
    });
    if (changed) store.set({ devices });
  }
  const fail = e => store.set({ error: { code: e.code || 'failed', message: e.message, system: !!e.system } });

  // ---- sound ---------------------------------------------------------------------------------------------------

  // Safe to call as often as wanted, best from a click.
  async function start() {
    starting ||= (async () => {
      const ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
      playThroughSilentSwitch(ctx);
      const clock = Clock.identity();
      const mixNode = createMixNode(ctx);
      const player = new Player({ ctx, clock, mixNode });
      const encoder = new Encoder({ ctx });
      await Promise.all([player.init(), encoder.init()]);
      const me = device(selfId);
      Object.assign(player, { trim: me.trim, gain: me.gain, muted: me.muted });
      player.onstats = s => {
        patch(selfId, { errorMs: s.errorMs, bufferMs: s.bufferMs, outLatencyMs: s.outLatencyMs, needMs: s.needMs, lost: s.lost });
        steer();
      };
      encoder.onpacket = send;
      const listener = new Listener(ctx);
      listener.delay = keeper.ms;
      engine = { ctx, clock, player, encoder, listener, mixNode, now, delayNow: () => keeper.ms, get source() { return source; } };
      player.delay = hub.delay = keeper.ms;
      applyMixes(true);
      wantFormats();
    })().catch(e => { starting = null; throw e; });
    await starting;
    await unlockAudio(engine.ctx);
  }

  let opusOk = null;
  function wantFormats() {
    if (!engine) return;
    // The host itself plays the untouched samples: nothing to decode, nothing lost.
    engine.encoder.want({ opus: listeners('opus').length > 0, pcm: true });
    const isFar = [...peers.values()].some(p => p.link.path === 'relay' || p.link.path === 'internet');
    const bitrate = isFar ? BITRATE.far : BITRATE.near;
    if (engine.encoder.bitrate !== bitrate) engine.encoder.bitrate = bitrate;
  }
  const listeners = codec => [...peers].filter(([, p]) => p.codec === codec).map(([id]) => id);

  function send(packet) {
    if (tuneAbort) return; // the room has to be quiet while the microphone listens
    if (packet.opus) hub.sendAudio(packet.opus, listeners('opus'));
    if (packet.pcm) {
      hub.sendAudio(packet.pcm, listeners('pcm')); // before the player gets it: it may keep the buffer
      engine.player.push(packet.pcm, now());
    }

    const t = now();
    if (packet.silent) silentSince ||= t; else silentSince = 0;
    const phase = silentSince && t - silentSince > SILENT_AFTER ? 'paused' : 'live';
    if (store.state.phase !== phase && source) {
      store.set({ phase });
      broadcast({ t: 'set', live: phase === 'live' });
    }
  }

  // One delay for everybody. Runs on every statistics report, which the audio thread drives.
  function steer() {
    const need = roomNeed(store.state.devices);
    const ms = keeper.update(need, now());
    const { delay } = store.state;
    if (ms !== delay.ms || keeper.mode !== delay.mode || Math.abs(need - delay.needMs) > 2) {
      store.set({ delay: { mode: keeper.mode, ms, needMs: Math.round(need) } });
    }
    if (engine && engine.player.delay !== ms) {
      engine.player.delay = engine.listener.delay = hub.delay = ms;
      broadcast({ t: 'set', delay: ms });
    }
  }

  async function chooseSource(kind, opts = {}) {
    store.set({ error: null });
    try {
      await start();
      const next = await createSource(kind, { ctx: engine.ctx, ...opts, onended: () => { if (source === next) stopSource(); } });
      source?.stop();
      source = next;
      silentSince = 0;
      engine.encoder.setInput(source.node);
      engine.listener.setInput(source.node);
      store.set({ phase: 'live', source: describe(source) });
      source.oncontrols = () => { if (source === next) store.set({ source: describe(next) }); };
      awake ||= keepAwake();
      playsOriginal(!!source.surface && !source.localMuted);
      broadcast({ t: 'set', live: true });
    } catch (e) {
      fail(e);
    }
  }
  // A whole computer cannot be silenced from here: it plays the original, and playing along would be a second, late copy.
  // `original` says so, because "muted" would sound as if nothing was sent.
  function playsOriginal(is) {
    const me = device(selfId);
    if (is === me.original) return;
    if (is) mutedBefore = me.muted;
    setDevice(selfId, { original: is, muted: is || mutedBefore });
  }
  const describe = s => ({
    kind: s.kind, title: s.title, surface: s.surface || null, localMuted: !!s.localMuted,
    hasVideo: !!s.videoTrack || !!s.hasVideo, controls: s.controls || null,
  });

  function stopSource() {
    source?.stop();
    source = null;
    engine?.encoder.setInput(null);
    engine?.listener.setInput(null);
    playsOriginal(false);
    store.set({ phase: 'idle', source: null });
    broadcast({ t: 'set', live: false });
  }

  // ---- devices -------------------------------------------------------------------------------------------------

  function openRoom() {
    signal = openSignal({ room, role: 'host', id: selfId });
    signal.onstate = s => store.set({ signal: { up: s.up, total: s.total } });
    hub = new HostHub({ signal, room, id: selfId });
    hub.delay = keeper.ms;
    hub.onjoin = link => { link.oncontrol = msg => receive(link, msg); };
    hub.onleave = link => {
      if (peers.get(link.id)?.link !== link) return;
      peers.delete(link.id);
      wantFormats();
      patch(link.id, { state: 'away' });
      const left = now();
      seatOf(link.id).leftAt = left;
      setTimeout(() => {
        if (!peers.has(link.id) && seatOf(link.id).leftAt === left) removeDevice(link.id);
      }, AWAY_KEEP);
      applyMixes();
      count();
    };
  }

  const seatOf = id => seats[id] ||= {};
  function saveSeat(id, p) { Object.assign(seatOf(id), p); remember.set('seats', seats, 'tab'); }

  function freeColor() {
    const used = new Set(store.state.devices.map(d => d.colorId));
    return COLORS.slice(1).find(c => !used.has(c.id)) || COLORS[1 + (store.state.devices.length - 1) % (COLORS.length - 1)];
  }

  function hello(link, m) {
    const seat = seatOf(link.id);
    const old = device(link.id);
    const c = COLORS.find(k => k.id === (old?.colorId || seat.colorId)) || freeColor();
    const { x, y } = old || (seat.x != null ? seat : freeSpot(store.state.devices));
    const d = {
      id: link.id, self: false, name: seat.name || m.name || 'Device', kind: m.kind || 'phone', state: 'syncing',
      color: c.hex, colorId: c.id, x, y, role: seat.role || roleForPosition({ x, y }),
      gain: m.gain ?? 1, muted: !!m.muted, trim: m.trim || 0, tuned: !!m.tuned, original: false, level: 0,
      errorMs: 0, rtt: 0, jitter: 0, bufferMs: 0, outLatencyMs: 0, needMs: 0, lost: 0,
      codec: m.opus && opusOk !== false ? 'opus' : 'pcm', path: link.path,
    };
    peers.set(link.id, { link, codec: d.codec });
    saveSeat(link.id, { colorId: c.id, x, y });
    store.set({ devices: old ? store.state.devices.map(o => o.id === d.id ? d : o) : [...store.state.devices, d] });
    wantFormats();
    link.send({
      t: 'set', v: VERSION, name: d.name, color: d.color, colorId: d.colorId, hostName: device(selfId).name, codec: d.codec,
      delay: keeper.ms, layout: store.state.layout, role: d.role, gain: d.gain, muted: d.muted, trim: d.trim,
      hostOriginal: device(selfId).original, live: store.state.phase === 'live',
    });
    applyMixes(true);
    count();
  }

  function receive(link, m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hello') { hello(link, m); return; }
    if (peers.get(link.id)?.link !== link) return;
    if (m.t === 'stats') {
      const d = device(link.id);
      const { errorMs, rtt, jitter, bufferMs, outLatencyMs, needMs, lost, level = 0 } = m;
      patch(link.id, { errorMs, rtt, jitter, bufferMs, outLatencyMs, needMs, lost, level, path: link.path, state: judge(m) });
      if (link.path !== d.path) wantFormats();
      applyMixes();
    } else if (m.t === 'mine') { // changed on the device itself
      const p = {};
      if (typeof m.gain === 'number') p.gain = m.gain;
      if (typeof m.muted === 'boolean') p.muted = m.muted;
      if (typeof m.trim === 'number') { p.trim = m.trim; p.tuned = false; }
      if (typeof m.name === 'string' && m.name.trim()) { p.name = m.name.trim().slice(0, 40); saveSeat(link.id, { name: p.name }); }
      patch(link.id, p);
      applyMixes();
    }
  }

  function judge(m) {
    if (m.waiting) return 'waiting';
    if (!m.clockReady) return 'syncing';
    if (store.state.phase !== 'live') return 'ok';
    if (m.needMs > keeper.ms + 3 || m.starved) return 'late';
    return m.playing && Math.abs(m.errorMs) < 4 ? 'ok' : 'syncing';
  }

  function broadcast(msg) { for (const p of peers.values()) p.link.send(msg); }
  function count() { broadcast({ t: 'set', others: peers.size }); }

  // What each device plays depends on who else is there: a missing speaker's part goes to the others.
  function applyMixes(force = false) {
    const { layout, devices } = store.state;
    const isSurround = layout === 'surround' && !tuneAbort; // a chirp has to come through whole
    const roles = isSurround ? audibleRoles(devices) : [];
    // Called on every report, so only when something really is different.
    const key = JSON.stringify([isSurround, layout, roles, devices.map(d => [d.id, d.role])]);
    if (key === mixed && !force) return;
    mixed = key;
    for (const d of devices) {
      const mix = mixFor(isSurround ? d.role : 'all', { roles });
      if (d.self) engine?.mixNode.set(mix, { rampMs: 80 });
      else peers.get(d.id)?.link.send({ t: 'set', mix, role: d.role, layout });
    }
  }

  function setDevice(id, p) {
    const d = device(id);
    if (!d) return;
    const next = { ...p };
    // Tuned means measured: whoever shifts it by hand afterwards knows better, but nobody has heard it.
    if ('trim' in next && !next.tuned) next.tuned = false;
    // Our copy beside the original on the same speakers is an echo, never what somebody wants.
    if ((next.original ?? d.original) && next.muted === false) delete next.muted;
    // The bass stays the bass wherever it stands.
    if (('x' in p || 'y' in p) && !p.role && d.role !== 'sub') next.role = roleForPosition({ x: p.x ?? d.x, y: p.y ?? d.y });
    patch(id, next);
    const { x, y, role, name } = device(id);
    if ('x' in next || 'y' in next || 'role' in next) saveSeat(id, { x, y, role });
    if ('name' in next) saveSeat(id, { name });
    if (d.self) {
      if ('name' in next) { remember.set('name', name); broadcast({ t: 'set', hostName: name }); }
      if ('trim' in next) { remember.set('trim', next.trim); remember.set('tunedIn', next.tuned ? room : null); }
      if ('original' in next) broadcast({ t: 'set', hostOriginal: next.original });
      if (engine) {
        if ('gain' in next) engine.player.gain = next.gain;
        if ('muted' in next) engine.player.muted = next.muted;
        if ('trim' in next) engine.player.trim = next.trim;
      }
    } else {
      const { gain, muted, trim, tuned } = next;
      const out = Object.fromEntries(Object.entries({ gain, muted, trim, tuned, name: next.name }).filter(([, v]) => v !== undefined));
      if (Object.keys(out).length) peers.get(id)?.link.send({ t: 'set', ...out });
    }
    applyMixes();
    if ('trim' in next) steer();
  }

  function removeDevice(id) {
    store.set({ devices: store.state.devices.filter(d => d.id !== id) });
    applyMixes();
  }

  // ---- tuning --------------------------------------------------------------------------------------------------

  async function tune() {
    if (tuneAbort) return;
    const { tune: run, trimsFrom } = await import('../sync/tuning.js');
    await start();
    const abort = tuneAbort = new AbortController();
    applyMixes();
    // An iPhone that plays like a music app does not open its microphone.
    const phone = navigator.audioSession, before = phone?.type;
    if (phone) phone.type = 'play-and-record';
    const list = store.state.devices.filter(d => d.self ? !d.muted : peers.has(d.id) && d.state !== 'waiting');
    const show = t => { if (tuneAbort === abort) store.set({ tuning: { ...store.state.tuning, ...t } }); };
    store.set({ tuning: { step: 'listening', id: null, done: 0, total: list.length, results: {}, message: '' } });
    try {
      const results = await run({
        ctx: engine.ctx, now, signal: abort.signal, onprogress: show,
        devices: list.map(d => ({
          id: d.id, name: d.name,
          play: (samples, hostMs) => d.self
            ? engine.player.playAt(samples, hostMs)
            : peers.get(d.id)?.link.send({ t: 'chirp', at: hostMs, pcm: packSamples(samples) }),
        })),
      });
      if (abort.signal.aborted) return;
      const trims = trimsFrom(results, Object.fromEntries(list.map(d => [d.id, d.trim])));
      for (const [id, trim] of Object.entries(trims)) {
        if (results[id]?.heard) setDevice(id, { trim: Math.round(trim * 10) / 10, tuned: true });
      }
      show({ step: 'done', id: null, done: list.length, results });
    } catch (e) {
      if (!abort.signal.aborted) show({ step: 'failed', id: null, message: e.code || e.message });
    } finally {
      if (phone) phone.type = before;
      if (tuneAbort === abort) tuneAbort = null;
      applyMixes();
    }
  }

  openRoom();
  wantOpus();
  async function wantOpus() { opusOk = await Encoder.canOpus().catch(() => false); }

  addEventListener('pagehide', e => { if (!e.persisted) { hub?.close(); signal?.close(); } });

  return {
    get state() { return store.state; },
    subscribe: store.subscribe,
    levels: () => engine?.listener.levels() || SILENCE,
    bands: out => engine ? engine.listener.bands(out) : out.fill(0),
    get engine() { return engine; },
    start, chooseSource, stopSource, setDevice, tune,
    setDelay(mode, ms) {
      keeper.set(mode, ms);
      steer();
    },
    setLayout(layout) { store.set({ layout }); applyMixes(); },
    identify(id) { peers.get(id)?.link.send({ t: 'identify' }); },
    kick(id) {
      const p = peers.get(id);
      peers.delete(id);
      p?.link.close();
      wantFormats();
      removeDevice(id);
      count();
    },
    cancelTuning() { tuneAbort?.abort(); tuneAbort = null; store.set({ tuning: null }); },
    dismissTuning() { store.set({ tuning: null }); },
    dismissError() { store.set({ error: null }); },
    newRoom() {
      const all = [...peers.values()];
      peers.clear();
      for (const p of all) p.link.close();
      hub.close(); signal.close();
      room = newCode();
      remember.set('room', room, 'tab');
      store.set({ room, link: linkFor(room), devices: store.state.devices.filter(d => d.self).map(d => ({ ...d, tuned: false })) });
      openRoom();
      wantFormats();
    },
    destroy() {
      tuneAbort?.abort();
      stopSource();
      hub?.close(); signal?.close();
      awake?.release?.();
      engine?.player.stop();
      engine?.ctx.close();
    },
  };
}
