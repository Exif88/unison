// A device that attaches: finds the room, learns its clock, and plays what comes at exactly the time it says. It can also be
// the one that plays: then its sound goes up to the device all are connected to, which passes it on to everybody else. The
// shape of `state` and the actions is documented in mock.js.
//
// When that device is gone, this one can take its place (carryOn): then a host session (host.js) runs in here, with the same
// sound and signal, and this one only shows what it says.
import { VERSION } from '../config.js';
import { now } from '../time.js';
import { createStore, createLevels, remember, newId } from './store.js';
import { abilities, buildEngine } from './engine.js';
import { FAR, Rate } from './rate.js';
import { createAsking } from './asking.js';
import { createFinding } from './finding.js';
import { share } from './holder.js';
import { rooms, takeContext } from './rooms.js';
import { createHostSession } from './host.js';
import { createLineUp } from './lineup.js';
import { RoomClock } from './roomclock.js';
import { unpackSamples } from './samples.js';
import { readTurn } from './turns.js';
import { watchStage } from './stage.js';
import { openSignal } from '../net/signal.js';
import { SatLink } from '../net/link.js';
import { chirp } from '../sync/chirp.js';
import { Player } from '../audio/player.js';
import { deviceKind, suggestName, unlockAudio, playThroughSilentSwitch, keepAwake, onReturn } from '../ui/platform.js';

const ANSWER_MS = 5000;
const ORPHAN_MS = 5000;  // lost, and nobody says that they hold the room: a reload is back long before
const ASK_MS = [1500, 5000];
const UNHEARD_MS = 6000; // attached, playing, and still nobody hears it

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
  const kind = deviceKind(), can = abilities(kind), boot = newId();
  const store = createStore({
    phase: 'ready', room, name: saved.name || suggestName(), kind, color: '#E9E6DF', colorId: 'chalk', hub: false,
    hostName: '', role: 'all', layout: 'party', gain: saved.gain ?? 1, muted: false, trim: saved.trim || 0, delay: 350,
    inSync: false, errorMs: 0, rtt: 0, bufferMs: 0, outLatencyMs: 0, needMs: 0, lost: 0, codec: 'opus', path: 'direct',
    others: 0, identify: 0, dataMB: 0, error: null, lineup: null, playing: null, source: null, wish: null, asked: null, stage: 'closed', devices: [], can, orphan: false, silent: false, finds: false,
    home: !!rooms.list().find(r => r.code === room)?.home, offers: null,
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
  let id = remember.get('id', 'tab') || remember.get('sat-id') || 'me', list = [];
  let high = -1;             // the newest packet of the room's stream heard here
  let hostVersion = 0, hush = false, heardBy = null, unheardSince = 0; // heardBy = who everybody hears, says the host
  let formats = { opus: true, pcm: false };
  let rate = new Rate(), roomRate = FAR;
  let start = 0, begins = null, turn = null; // the delay to begin with when this device plays; { turn, ms } that wait for the
                                             // first packet of that turn; the turn heard now

  // One place decides what the person sees, from everything that is known.
  function judge() {
    if (host) { mirror(host.state); return; }
    if (over) { store.set({ phase: over, inSync: false }); return; }
    if (!engine) return;
    let phase;
    const running = engine.ctx.state === 'running';
    if (!running) phase = 'ready'; // a call, Siri, or a page that came back from sleep: one tap brings the sound back
    else if (linkState === 'searching') phase = store.state.hostName ? 'lost' : 'searching';
    else if (linkState === 'connecting') phase = store.state.hostName ? 'lost' : 'connecting';
    else if (linkState === 'lost' || linkState === 'blocked') phase = linkState;
    else if (!engine.clock.ready) phase = 'syncing';
    else if (engine.studio.isOpen ? engine.studio.silent : !live) phase = 'quiet';
    else phase = stats.state === 'playing' ? 'playing' : 'syncing';
    store.set({ phase, inSync: phase === 'playing' && Math.abs(stats.errorMs) < 4 });
  }

  function report() {
    if (host || linkState !== 'open' || !engine) return;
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
    const ctx = takeContext(room) || new AudioContext({ latencyHint: 'interactive' });
    playThroughSilentSwitch(ctx);
    await unlockAudio(ctx);
    const clock = new RoomClock({ send: sendPing });
    const made = await buildEngine({ ctx, clock, high: () => high });
    const { player } = made;
    player.gain = store.state.gain;
    player.trim = store.state.trim;
    made.muted = store.state.muted;
    made.delay = store.state.delay;
    ctx.onstatechange = () => { judge(); report(); };
    engine = made;
    wire();

    const [mine, opus] = await Promise.all([claimId(), Player.canOpus().catch(() => false)]);
    id = mine;
    canOpus = opus;
    showDevices();
    signal = openSignal({ room, role: 'sat', id });
    connect();
    awake = keepAwake();
    stopReturn = onReturn(async () => {
      await unlockAudio(ctx).catch(() => {});
      if (linkState === 'open') clock.start(); // asks at once: this device's clock may have stood still while it slept
      judge();
    });
  }

  const sendPing = buf => link?.sendClock(buf);

  // What the sound of this device says, and what it puts on.
  function wire() {
    const { player, studio, clock } = engine;
    player.onlevel = l => { engine.tick(); putLevel(l); };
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
      if (studio.isOpen) watchWay();
      judge();
      if (++reports % 4 === 0) report();
    };
    studio.onpacket = putOwn;
    studio.onchange = () => { store.set({ source: studio.describe() }); offer(); showPlaying(); };
    studio.onend = () => stopSource();
    studio.want(formats);
  }
  const putLevel = l => { levels.put(l); loudest = Math.max(loudest, l.rms); };

  function connect() {
    const { clock, studio } = engine;
    signal.onstate = s => { signalUp = s.up; if (s.up === 0 && linkState === 'searching') judge(); };
    link = new SatLink({ signal: share(signal, hearHolder), room, id });
    link.delay = store.state.delay;
    linkState = link.state;
    link.onclock = (buf, at) => clock.handle(buf, at);
    link.onaudio = buf => {
      bytes += buf.byteLength;
      if (studio.isOpen) return; // everybody hears this device, or will in a moment
      high = Math.max(high, new DataView(buf).getUint32(4, true));
      play(buf);
    };
    link.oncontrol = receive;
    link.onstate = state => {
      linkState = state;
      // Sent away by the host, or another tab of this device took over.
      if (state === 'closed') { close(link.why === 'kicked' ? 'kicked' : 'detached'); return; }
      if (state === 'open') {
        const { name, gain, muted, trim, tuned } = store.state;
        unheardSince = 0;
        link.send({ t: 'hello', v: VERSION, boot, name, kind, opus: canOpus, stage: stageWord(), finds: finding.here, gain, muted, trim, tuned, play: studio.offer() });
        clock.start();
      } else {
        clock.stop();
        finding.holds('hub', false);
        engine.silenced = false; // whoever wanted that cannot take it back any more
      }
      watchOver();
      judge();
    };
    watchOver();
  }

  // ---- the device that holds the room together is gone ------------------------------------------------------------------

  let host = null, stopMirror = null, canOpus = false, signalUp = 0;
  let kept = remember.get('kept', 'tab'); // { room, hostName, term, layout, delay, seats, devices }: enough to carry on with
  if (kept?.room !== room) kept = null;
  let alone = 0, askTimer = 0, askedAt = 0, lastHolder = '';

  // Asks around as long as there is no connection. Only when nobody answers, and our own way to the meeting points works, is
  // the room really without anybody.
  function watchOver() {
    if (linkState === 'open' || !link) {
      clearInterval(askTimer);
      askTimer = 0;
      lastHolder = '';
      store.set({ orphan: false, silent: false });
      return;
    }
    if (askTimer) return;
    alone = now();
    const ask = () => { askedAt = now(); signal.send('*', { t: 'who' }); };
    askTimer = setInterval(() => {
      const t = now();
      if (!signalUp) alone = t;
      const silent = t - alone > ORPHAN_MS;
      const orphan = silent && !!kept && !store.state.home; // a room that is always there comes back by itself
      if (t - askedAt > ASK_MS[silent ? 1 : 0] - 100) ask();
      if (silent === store.state.silent && orphan === store.state.orphan) return;
      // A page that was loaded again has not seen anybody yet: say what it is looking for.
      store.set({ silent, orphan, ...(orphan && !store.state.hostName ? { hostName: kept.hostName } : {}) });
      judge();
    }, 500);
    ask();
  }

  function hearHolder(m) {
    if (m.t !== 'hub' || host || linkState === 'open' || !link) return;
    alone = now();
    if (store.state.silent) { store.set({ orphan: false, silent: false }); judge(); }
    const holder = m.page + m.term;
    if (holder !== lastHolder) { lastHolder = holder; link.hurry(); } // somebody new: do not wait for the next turn
  }

  function carryOn() {
    if (!store.state.orphan || !engine || host) return;
    const { ctx, clock } = engine;
    unlockAudio(ctx);
    const at = clock.toHost(now()); // the one that tapped first, in the time all of them share
    link.onstate = null;
    link.close();
    link = null;
    linkState = 'closed';
    watchOver();
    clock.keep();
    signal.role = 'host';
    const { name, color, colorId, gain, muted, trim, tuned, stage: stageNow } = store.state;
    host = createHostSession({
      id, room, term: kept.term + 1, at, signal, engine, high, stage, layout: kept.layout, seats: kept.seats, onlevel: putLevel,
      delay: { ...kept.delay, ms: store.state.delay },
      self: { name, color, colorId, gain, muted, trim, tuned, ...(stageNow === 'open' ? { stage: 'open' } : {}) },
      others: (kept.devices || []).filter(d => d.id !== id),
    });
    host.onmoved = stepBack;
    keepRoom({ term: kept.term + 1 }); // should this page be loaded again
    stopMirror = host.subscribe(mirror);
    stats = {};
  }

  // Somebody else tapped first: back to being one of the others. What this device plays goes on.
  function stepBack() {
    const { hostName } = kept;
    stopMirror();
    host.leave();
    host = stopMirror = heardBy = null;
    live = false;
    signal.role = 'sat';
    engine.clock.follow({ send: sendPing });
    store.set({ hub: false, hostName });
    wire();
    connect();
    judge();
  }

  function mirror(h) {
    if (!engine) return;
    const [me, ...rest] = h.devices, { name, gain, trim, tuned } = store.state;
    const phase = engine.ctx.state !== 'running' ? 'ready' : h.phase === 'live' ? 'playing' : 'quiet';
    store.set({
      hub: true, phase, inSync: phase === 'playing' && Math.abs(me.errorMs) < 4, hostName: me.name,
      name: me.name, color: me.color, colorId: me.colorId, role: me.role, gain: me.gain, muted: me.muted, trim: me.trim, tuned: me.tuned,
      errorMs: round(me.errorMs), bufferMs: round(me.bufferMs), outLatencyMs: round(me.outLatencyMs), needMs: round(me.needMs), lost: me.lost,
      rtt: 0, codec: me.codec, path: me.path, others: rest.filter(d => d.state !== 'away').length, delay: h.delay.ms, layout: h.layout,
      playing: h.playing, source: h.source, wish: h.wish, asked: h.asked, stage: h.stage, error: h.error, lineup: h.lineup, finds: h.finds, home: false, offers: null,
    });
    if (name !== me.name || gain !== me.gain || trim !== me.trim || tuned !== me.tuned) save();
    const small = h.devices.map(({ id, self, name, kind, color, colorId, state, stage }) => ({ id, self, name, kind, color, colorId, state, stage }));
    if (JSON.stringify(small) !== JSON.stringify(store.state.devices)) { store.set({ devices: small }); keepRoom({ devices: small }); }
  }

  // ---- this device plays ---------------------------------------------------------------------------------------

  // A delay that comes with a new turn counts for the new stream alone: the one before is played out with the old one.
  function play(buf) {
    const { n } = readTurn(buf), isFirst = n !== turn;
    turn = n;
    engine.player.push(buf);
    if (isFirst && engine.studio.isOpen && start > store.state.delay) begins = { turn: n, ms: start };
    if (begins?.turn === n) { const { ms } = begins; begins = null; setDelay(ms); }
  }
  function setDelay(ms, from = 0) {
    link.delay = ms;
    engine.delayFrom(ms, from);
    store.set({ delay: ms });
  }

  // It hears its own packets without the way there and back, at the same moment as everybody else.
  function putOwn({ opus, pcm, number }) {
    high = Math.max(high, number);
    if (hush) return; // the room has to be quiet while the microphone listens
    if (opus) { bytes += opus.byteLength; link?.sendAudio(opus); }
    if (formats.pcm || !opus) { bytes += pcm.byteLength; link?.sendAudio(pcm); }
    play(pcm);
  }

  function watchWay() {
    const { studio } = engine;
    rate.cap = roomRate;
    studio.bitrate = rate.look({ dropped: link.dropped, waitingMs: link.waiting }, now());
    if (linkState !== 'open' || hush || heardBy?.id === id) { unheardSince = 0; return; }
    unheardSince ||= now();
    if (now() - unheardSince < UNHEARD_MS) return;
    fail(Object.assign(new Error('The sound does not get through to the others.'), { code: 'not-heard' }));
    stopSource();
  }

  const stageWord = () => (!can.stage ? 'none' : store.state.stage === 'open' ? 'open' : 'closed');
  const stage = watchStage(can.stage, is => {
    if (host) { host.stageIs(is); return; }
    store.set({ stage: is });
    link?.send({ t: 'stage', stage: stageWord() });
  });

  // The search of songs on YouTube: with a key in this browser, else by whoever in the room has one.
  const asking = createAsking(({ n, text }) => link.send({ t: 'ask', n, text }));
  const finding = createFinding({
    send: (_, m) => link?.send(m),
    onchange() {
      if (host) return; // it has its own
      store.set({ finds: finding.can });
      if (linkState === 'open') link.send({ t: 'mine', finds: finding.here });
    },
  });
  store.set({ finds: finding.can });

  // Returns whether it plays now.
  async function chooseSource(what, options = {}) {
    if (host) return host.chooseSource(what, options);
    store.set({ error: null, asked: null });
    try {
      if (engine && link) unlockAudio(engine.ctx); else await attach();
      if (!engine) return false;
      if (hostVersion === 1) {
        throw Object.assign(new Error('The page on the other device is an older one. Reload it there.'), { code: 'host-old' });
      }
      const { studio } = engine;
      if (!await studio.open(what, options)) return false;
      rate.begin(link.dropped);
      unheardSince = 0;
      store.set({ source: studio.describe() });
      offer();
      showPlaying();
      judge();
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  function offer() { if (engine?.studio.isOpen) link?.send({ t: 'play', offer: engine.studio.offer() }); }

  // Without a word when somebody else took over: the host knows.
  function endSource() {
    engine?.studio.close();
    store.set({ source: null });
    showPlaying();
    judge();
  }
  function stopSource() {
    if (host) { host.stopSource(); return; }
    if (!engine?.studio.isOpen) return;
    link?.send({ t: 'stop', n: engine.studio.turn });
    if (heardBy?.id === id) heardBy = null;
    endSource();
  }

  function showPlaying() {
    const mine = engine?.studio.isOpen && engine.studio.offer();
    const { name, color } = store.state;
    const p = mine ? { id, name, color, title: mine.title, kind: mine.kind, controls: mine.controls } : heardBy;
    store.set({ playing: p ? { id: p.id, name: p.name, color: p.color, self: p.id === id, title: p.title, kind: p.kind, controls: p.controls } : null });
  }

  const fail = e => store.set({ error: { code: e.code || 'failed', message: e.message, system: !!e.system } });

  // ---- what the host says --------------------------------------------------------------------------------------

  function receive(m) {
    if (!m || typeof m !== 'object' || !engine) return;
    const { player, mixNode, studio } = engine;
    if (m.t === 'set') {
      const p = {};
      for (const k of ['name', 'color', 'colorId', 'hostName', 'codec', 'layout', 'role', 'others', 'gain', 'muted', 'trim', 'tuned', 'wish', 'asked', 'home', 'offers']) {
        if (m[k] !== undefined) p[k] = m[k];
      }
      if (m.start !== undefined) start = m.start;
      if (m.delay !== undefined) {
        if (m.turn === undefined || m.turn === turn) { begins = null; setDelay(m.delay, m.from); } else begins = { turn: m.turn, ms: m.delay };
      }
      if ('gain' in p) player.gain = p.gain;
      if ('muted' in p) engine.muted = p.muted;
      if (m.silenced !== undefined) engine.silenced = m.silenced;
      if ('trim' in p) player.trim = p.trim;
      if (m.mix) mixNode.set(m.mix, { rampMs: 80 });
      if (m.v) hostVersion = m.v;
      if (m.live !== undefined) live = m.live;
      if (m.finds !== undefined) finding.holds('hub', m.finds);
      if (m.hush !== undefined) hush = m.hush;
      if (m.room) keepRoom({ ...m.room });
      if (m.formats) { formats = m.formats; studio.want(formats); }
      if (m.rate) roomRate = m.rate;
      store.set(p);
      if (m.devices) { list = m.devices; showDevices(); keepRoom({ devices: list }); }
      if (p.hostName) {
        keepRoom({ hostName: p.hostName });
        rooms.note({ code: room, name: p.hostName, home: store.state.home });
      }
      if (m.playing !== undefined) heardBy = m.playing;
      if (m.playing !== undefined || 'name' in p || 'color' in p) showPlaying();
      if ('trim' in p || 'gain' in p || 'name' in p) save();
      judge();
    } else if (m.t === 'over') {
      if (studio.isOpen && studio.turn === m.n) endSource();
    } else if (m.t === 'transport') studio.press(m.action, m.value);
    else if (m.t === 'wish') chooseSource('stage', { link: m.link }).then(ok => link?.send({ t: 'wished', link: m.link, ok }));
    else if (m.t === 'told') asking.answered(m);
    else if (m.t === 'find') finding.asked('hub', m);
    else if (m.t === 'found') finding.answered('hub', m);
    else if (m.t === 'chirp') player.playAt(m.kind ? chirp(m.kind) : unpackSamples(m.pcm), m.at);
    else if (m.t === 'lineup') begun?.(m.devices);
    else if (m.t === 'identify') store.set({ identify: store.state.identify + 1 });
  }

  function keepRoom(p) { kept = { ...kept, ...p, room }; remember.set('kept', kept, 'tab'); }

  function showDevices() {
    const { name, color, colorId } = store.state;
    const all = list.map(d => ({ ...d, self: d.id === id }));
    const me = all.find(d => d.self) || { id, name, kind, color, colorId, state: 'joining', stage: can.stage ? 'closed' : 'none', self: true };
    store.set({ devices: [me, ...all.filter(d => !d.self)] });
  }
  showDevices();

  function close(phase) {
    lineUp.cancel();
    if (host) { stopMirror(); host.leave(); host = null; }
    over = phase;
    if (link) link.onstate = null; // it reports its own end
    link?.close(); signal?.close();
    engine?.clock.stop();
    engine?.close();
    awake?.release?.(); stopReturn?.();
    engine = signal = link = awake = stopReturn = heardBy = null;
    linkState = 'closed'; live = hush = false; stats = {}; list = []; hostVersion = 0;
    watchOver();
    store.set({ hub: false, source: null, playing: null, wish: null, asked: null, offers: null });
    showDevices();
    judge();
  }

  let begun = null;
  const say = (what, more) => link?.send({ t: 'lineup', what, ...more });
  const lineUp = createLineUp({
    store, engine: () => engine,
    room: {
      begin: () => new Promise((done, no) => {
        const refuse = code => no(Object.assign(new Error('The others cannot be reached.'), { code }));
        const timer = setTimeout(() => refuse('failed'), ANSWER_MS);
        begun = devices => { clearTimeout(timer); begun = null; if (devices) done(devices); else refuse('busy'); };
        say('begin');
      }),
      silence: (id, on) => say('silence', { id, on }), trim: (id, trim) => say('trim', { id, trim }), end: tuned => say('end', { tuned }),
    },
  });

  const mine = p => {
    if (host) { host.setDevice(id, p); return; }
    store.set(p); save(); link?.send({ t: 'mine', ...p });
  };

  async function attach({ name } = {}) {
    if (name?.trim() && name !== store.state.name) mine({ name: name.trim().slice(0, 40) });
    over = null;
    store.set({ error: null });
    if (engine && (link || host)) { await unlockAudio(engine.ctx).catch(() => {}); judge(); return; }
    store.set({ phase: 'searching' });
    attaching ||= build().catch(e => {
      close('error');
      store.set({ error: { code: e.code || 'failed', message: e.message } });
    }).finally(() => { attaching = null; });
    await attaching;
  }

  return {
    get state() { return store.state; },
    subscribe: store.subscribe,
    levels: levels.read,
    bands: out => engine ? engine.listener.bands(out) : out.fill(0),
    get engine() { return engine; },
    attach, chooseSource, stopSource, carryOn,
    async start() { if (engine) await unlockAudio(engine.ctx); },
    openStage: () => { if (host) return host.openStage(); store.set({ error: null }); return stage.open().catch(fail); },
    async wish(what, title) {
      if (host) { await host.wish(what, title); return; }
      const isOpen = store.state.devices.some(d => d.stage === 'open' && !['away', 'waiting'].includes(d.state));
      if (can.stage && !isOpen) await chooseSource('stage', { link: what }); else link?.send({ t: 'wish', link: what, title });
    },
    findVideo: song => (host ? host.findVideo(song) : finding.find(song)),
    askHome: text => (host ? host.askHome(text) : linkState === 'open' ? asking.ask({ text: String(text || '').slice(0, 120) }) : Promise.reject(Object.assign(new Error('Home is not there.'), { code: 'not-heard' }))),
    transport(action, value) {
      if (host) host.transport(action, value);
      else if (engine?.studio.isOpen) engine.studio.press(action, value); else link?.send({ t: 'transport', action, value });
    },
    async lineUp() { if (host) await host.lineUp(); else if (engine) { unlockAudio(engine.ctx); await lineUp.start(); } },
    cancelLineUp() { (host ? host.cancelLineUp : lineUp.cancel)(); }, dismissLineUp() { (host ? host.dismissLineUp : lineUp.dismiss)(); },
    dismissError() { if (host) host.dismissError(); else store.set({ error: null }); },
    detach() { close('detached'); },
    setGain(gain) { if (engine) engine.player.gain = gain; mine({ gain }); },
    setMuted(muted) { if (engine) engine.muted = muted; mine({ muted }); },
    setTrim(trim) { if (engine) engine.player.trim = trim; mine({ trim, tuned: false }); },
    setName(name) { if (name.trim()) { mine({ name: name.trim().slice(0, 40) }); showPlaying(); } },
    destroy() { close('detached'); stage.close(); finding.close(); asking.close(); },
  };
}

const round = v => Math.round((v || 0) * 100) / 100;
