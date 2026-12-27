// A device that attaches: finds the host, learns its clock, and plays what it sends at exactly the time it says. The shape
// of `state` and the actions is documented in mock.js.
import { VERSION } from '../config.js';
import { now } from '../time.js';
import { createStore, createLevels, remember, newId } from './store.js';
import { unpackSamples } from './samples.js';
import { openSignal } from '../net/signal.js';
import { SatLink } from '../net/link.js';
import { Clock } from '../sync/clock.js';
import { Player } from '../audio/player.js';
import { createMixNode } from '../audio/mix.js';
import { deviceKind, suggestName, unlockAudio, playThroughSilentSwitch, keepAwake, onReturn } from '../ui/platform.js';

// The same device keeps the same id, so it gets its old place, colour and timing back. Two tabs on one device must not
// share it: whoever holds the lock has the id, a second tab takes a new one.
async function claimId() {
  const mine = remember.get('id', 'tab') || remember.get('sat-id') || newId();
  const free = !navigator.locks || await new Promise(done => {
    navigator.locks.request('unison-' + mine, { ifAvailable: true }, lock => {
      done(!!lock);
      return lock ? new Promise(() => {}) : undefined; // held until the page closes
    }).catch(() => done(true));
  });
  const id = free ? mine : newId();
  remember.set('id', id, 'tab');
  if (free) remember.set('sat-id', id);
  return id;
}

export function createSatSession({ room }) {
  const saved = remember.get('sat') || {};
  const store = createStore({
    phase: 'ready', room, name: saved.name || suggestName(), kind: deviceKind(), color: '#E9E6DF', colorId: 'chalk',
    hostName: '', role: 'all', layout: 'party', gain: saved.gain ?? 1, muted: false, trim: saved.trim || 0, delay: 350,
    inSync: false, errorMs: 0, rtt: 0, bufferMs: 0, outLatencyMs: 0, needMs: 0, lost: 0, codec: 'opus', path: 'direct',
    others: 0, identify: 0, dataMB: 0, error: null, hostOriginal: false,
    tuned: saved.tunedIn === room, // how late a speaker is stays the same, but against whom was measured only there
  });
  const levels = createLevels();
  const save = () => {
    const { name, gain, trim, tuned } = store.state;
    remember.set('sat', { name, gain, trim, tunedIn: tuned ? room : null });
  };
  let engine = null, signal = null, link = null, linkState = 'closed', live = false, stats = {}, attaching = null;
  let awake = null, stopReturn = null, reports = 0, lostBefore = 0, over = null;
  let path = 'unknown', bytes = 0, loudest = 0;

  // One place decides what the person sees, from everything that is known.
  function judge() {
    if (over) { store.set({ phase: over, inSync: false }); return; }
    if (!engine) return;
    let phase;
    const running = engine.ctx.state === 'running';
    if (!running) phase = 'ready'; // a call, Siri, or a page that came back from sleep: one tap brings the sound back
    else if (linkState === 'searching') phase = store.state.hostName ? 'lost' : 'searching';
    else if (linkState === 'connecting') phase = store.state.hostName ? 'lost' : 'connecting';
    else if (linkState === 'lost' || linkState === 'blocked') phase = linkState;
    else if (!engine.clock.ready) phase = 'syncing';
    else if (!live) phase = 'quiet';
    else phase = stats.state === 'playing' ? 'playing' : 'syncing';
    store.set({ phase, inSync: phase === 'playing' && Math.abs(stats.errorMs) < 4 });
  }

  function report() {
    if (linkState !== 'open' || !engine) return;
    const c = engine.clock.stats || {};
    link.send({
      t: 'stats', errorMs: round(stats.errorMs), rtt: round(c.rtt), jitter: round(c.jitter), bufferMs: round(stats.bufferMs),
      outLatencyMs: round(stats.outLatencyMs), needMs: round(stats.needMs), lost: stats.lost || 0,
      playing: stats.state === 'playing', starved: (stats.lost || 0) - lostBefore > 20, clockReady: engine.clock.ready,
      waiting: engine.ctx.state !== 'running', level: Math.round(loudest * 1e4) / 1e4,
    });
    lostBefore = stats.lost || 0;
    loudest = 0;
  }

  async function build() {
    // At the sound card's own rate: its time stamps are cleaner then, and the player converts anyway.
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    playThroughSilentSwitch(ctx);
    await unlockAudio(ctx);
    const clock = new Clock({ send: buf => link?.sendClock(buf) });
    const mixNode = createMixNode(ctx);
    const player = new Player({ ctx, clock, mixNode });
    await player.init();
    player.gain = store.state.gain;
    player.trim = store.state.trim;
    player.onlevel = l => { levels.put(l); loudest = Math.max(loudest, l.rms); };
    player.onstats = s => {
      stats = s;
      const c = clock.stats || {};
      store.set({
        errorMs: round(s.errorMs), bufferMs: round(s.bufferMs), outLatencyMs: round(s.outLatencyMs),
        needMs: round(s.needMs), lost: s.lost, rtt: round(c.rtt), dataMB: Math.round(bytes / 1e5) / 10,
      });
      if (link.path !== path) {
        // The same two clocks, but the packets take another way now.
        if (path !== 'unknown' && link.path !== 'unknown') clock.pathChanged();
        path = link.path;
        store.set({ path });
      }
      judge();
      if (++reports % 4 === 0) report();
    };
    ctx.onstatechange = () => { judge(); report(); };
    engine = { ctx, clock, player, mixNode };

    const [id, opus] = await Promise.all([claimId(), Player.canOpus().catch(() => false)]);
    signal = openSignal({ room, role: 'sat', id });
    signal.onstate = s => { if (s.up === 0 && linkState === 'searching') judge(); };
    link = new SatLink({ signal, room, id });
    linkState = link.state;
    link.onclock = (buf, at) => clock.handle(buf, at);
    link.onaudio = (buf, at) => { bytes += buf.byteLength; player.push(buf, at); };
    link.oncontrol = receive;
    link.onstate = state => {
      linkState = state;
      // Sent away by the host, or another tab of this device took over.
      if (state === 'closed') { close(link.why === 'kicked' ? 'kicked' : 'detached'); return; }
      if (state === 'open') {
        const { name, kind, gain, muted, trim, tuned } = store.state;
        link.send({ t: 'hello', v: VERSION, name, kind, opus, gain, muted, trim, tuned });
        clock.start();
      } else clock.stop();
      judge();
    };
    awake = keepAwake();
    stopReturn = onReturn(async () => {
      await unlockAudio(ctx).catch(() => {});
      if (linkState === 'open') clock.start(); // asks at once: this device's clock may have stood still while it slept
      judge();
    });
  }

  function receive(m) {
    if (!m || typeof m !== 'object' || !engine) return;
    const { player, mixNode, clock } = engine;
    if (m.t === 'set') {
      const p = {};
      for (const k of ['name', 'color', 'colorId', 'hostName', 'codec', 'layout', 'role', 'others', 'delay', 'gain', 'muted', 'trim', 'tuned', 'hostOriginal']) {
        if (m[k] !== undefined) p[k] = m[k];
      }
      if ('delay' in p) player.delay = p.delay;
      if ('gain' in p) player.gain = p.gain;
      if ('muted' in p) player.muted = p.muted;
      if ('trim' in p) player.trim = p.trim;
      if (m.mix) mixNode.set(m.mix, { rampMs: 80 });
      if (m.live !== undefined) live = m.live;
      store.set(p);
      if ('trim' in p || 'gain' in p || 'name' in p) save();
      judge();
    } else if (m.t === 'chirp') {
      player.playAt(unpackSamples(m.pcm), m.at);
    } else if (m.t === 'identify') {
      store.set({ identify: store.state.identify + 1 });
    }
  }

  function close(phase) {
    over = phase;
    if (link) link.onstate = null; // it reports its own end
    link?.close(); signal?.close();
    engine?.clock.stop();
    engine?.player.stop();
    engine?.ctx.close().catch(() => {});
    awake?.release?.(); stopReturn?.();
    engine = signal = link = awake = stopReturn = null;
    linkState = 'closed'; live = false; stats = {};
    judge();
  }

  const mine = p => { store.set(p); save(); link?.send({ t: 'mine', ...p }); };

  return {
    get state() { return store.state; },
    subscribe: store.subscribe,
    levels: levels.read,
    get engine() { return engine; },
    async attach({ name } = {}) {
      if (name?.trim() && name !== store.state.name) mine({ name: name.trim().slice(0, 40) });
      over = null;
      store.set({ error: null });
      if (engine) { await unlockAudio(engine.ctx).catch(() => {}); judge(); return; }
      store.set({ phase: 'searching' });
      attaching ||= build().catch(e => {
        close('error');
        store.set({ error: { code: e.code || 'failed', message: e.message } });
      }).finally(() => { attaching = null; });
      await attaching;
    },
    detach() { close('detached'); },
    setGain(gain) { if (engine) engine.player.gain = gain; mine({ gain }); },
    setMuted(muted) { if (engine) engine.player.muted = muted; mine({ muted }); },
    setTrim(trim) { if (engine) engine.player.trim = trim; mine({ trim, tuned: false }); },
    setName(name) { if (name.trim()) mine({ name: name.trim().slice(0, 40) }); },
    destroy() { close('detached'); },
  };
}

const round = v => Math.round((v || 0) * 100) / 100;
