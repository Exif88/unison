// The device all others are connected to. It keeps the room together: who is there, where they stand, how late everybody
// plays, and whose sound everybody hears. That may be its own or that of any other device; it passes both on in the same
// way, and plays along itself. The shape of `state` and the actions is documented in mock.js.
//
// Nothing about the sound hangs on a timer here: this page usually sits behind the tab with the music.
//
// It also runs inside a satellite's page, when that device carries on for one that is gone (sat.js, `given`): with the sound,
// the signal, the places and the time that are there already.
import { COLORS, RATE, VERSION, linkFor, newCode, isCode } from '../config.js';
import { now } from '../time.js';
import { createStore, remember, newId } from './store.js';
import { DelayKeeper, needWhen, roomNeed } from './delay.js';
import { abilities, buildEngine } from './engine.js';
import { createClaim, share } from './holder.js';
import { FAR, NEAR, Rate } from './rate.js';
import { createAsking, createBudget, spotifyPath } from './asking.js';
import { createFinding } from './finding.js';
import { createLineUp } from './lineup.js';
import { packSamples } from './samples.js';
import { RoomClock } from './roomclock.js';
import { watchStage } from './stage.js';
import { Stream, newerTurn, readTurn } from './turns.js';
import { openSignal } from '../net/signal.js';
import { HostHub } from '../net/link.js';
import { chirp } from '../sync/chirp.js';
import { Player } from '../audio/player.js';
import { audibleRoles, mixFor, roleForPosition } from '../audio/mix.js';
import { deviceKind, suggestName, unlockAudio, playThroughSilentSwitch, keepAwake } from '../ui/platform.js';
import { freeSpot } from '../ui/room-map.js';

const AWAY_KEEP = 10 * 60_000;   // a phone that left keeps its place this long
const TURN_KEEP = 8000;          // and its turn this long: it plays on by itself and usually comes back in a moment
const TELL = 30;                 // ms, more than the way takes, until a new delay counts for everybody
const KEEP_EVERY = 1000;
const QUIET_AFTER = 1500;        // nothing came from whoever plays
const WISH_WAIT = 30_000;        // for a page to load on an open stage
const ASK_WAIT = 120_000;        // for somebody to walk over to the computer
const WISH_SHOWN = 10_000;
const DESK_PLAYS = 20_000;       // for Spotify's page to come and to start
const LISTEN_MOST = 90_000;      // nobody stays silent longer than this for a microphone that says nothing more
const SURE_AFTER = 900;          // nobody else says that the room is theirs
const SILENCE = { rms: 0, peak: 0, low: 0 };

// ?home in the address: this device is always there (a computer nobody looks at). Its room keeps its code for good, and the
// others keep the room on their start page.
const isHome = new URLSearchParams(globalThis.location?.search).has('home');

export function createHostSession(given = null) {
  const keep = given ? () => {} : remember.set; // a satellite's page remembers things in its own way
  const home = !given && isHome, area = home ? 'local' : 'tab';
  const selfId = given?.id || remember.get('id', area) || newId();
  keep('id', selfId, area);
  // The room outlives a reload, so everybody attached comes back by themselves.
  let room = given?.room || remember.get('room', area);
  let isNew = !room || !isCode(room);
  if (isNew) room = newCode();
  let term = given?.term || (!isNew && remember.get('term', area)) || 1;
  keep('room', room, area);
  keep('term', term, area);

  const seats = given?.seats || remember.get('seats', area) || {}; // id → what was decided here about that device
  const place = { x: 0, y: -0.8, ...seats[selfId] };
  const self = {
    id: selfId, self: true, name: remember.get('name') || suggestName(), kind: deviceKind(), state: 'ok',
    color: COLORS[0].hex, colorId: COLORS[0].id, role: place.role || roleForPosition(place), x: place.x, y: place.y, gain: 1, muted: false,
    trim: remember.get('trim') || 0, tuned: remember.get('tunedIn') === room, level: 0, errorMs: 0, rtt: 0, jitter: 0, bufferMs: 0, outLatencyMs: 0, needMs: 0, lost: 0,
    codec: 'pcm', path: 'direct', stage: 'none', ...given?.self,
  };
  const can = abilities(self.kind);
  if (can.stage && self.stage !== 'open') self.stage = 'closed';
  // Who was there before is expected back. Whoever came in the last moment has no place yet that we know of.
  const all = [self];
  for (const d of given?.others || []) {
    const seat = seats[d.id] || {}, { x, y } = seat.x != null ? seat : freeSpot(all);
    all.push({
      ...self, ...d, self: false, state: 'away', x, y, role: seat.role || roleForPosition({ x, y }), name: seat.name || d.name,
      gain: 1, muted: false, trim: 0, tuned: false, level: 0, needMs: 0, codec: 'opus', path: 'unknown',
    });
  }
  const store = createStore({
    phase: 'idle', room, link: linkFor(room), hub: true, signal: { up: 0, total: 0 }, source: null, playing: null, wish: null, asked: null, stage: self.stage === 'open' ? 'open' : 'closed', level: 0,
    delay: { mode: 'auto', ms: 350, needMs: 0, ...pick(given?.delay, ['mode', 'ms']) }, layout: given?.layout || 'party', devices: all, tuning: null, lineup: null, error: null, can, finds: false, home, offers: null,
  });
  const keeper = Object.assign(new DelayKeeper(), given?.delay);
  const clock = given ? given.engine.clock : new RoomClock();
  const rate = new Rate();
  const peers = new Map();   // id → { link, codec, told, start }: start = the delay it begins with when it plays
  let engine = null, starting = null, signal = null, hub = null;
  let tuneAbort = null, awake = null, mixed = '', listed = '', bits = NEAR, changesAt = 0;

  const device = id => store.state.devices.find(d => d.id === id);
  function patch(id, p) {
    let changed = false;
    const devices = store.state.devices.map(d => {
      if (d.id !== id) return d;
      for (const k in p) if (!Object.is(p[k], d[k])) { changed = true; return { ...d, ...p }; }
      return d;
    });
    if (!changed) return;
    store.set({ devices });
    tellDevices();
  }
  const fail = e => store.set({ error: { code: e.code || 'failed', message: e.message, system: !!e.system } });

  // ---- sound ---------------------------------------------------------------------------------------------------

  // Safe to call as often as wanted, best from a click.
  async function start() {
    starting ||= (async () => {
      const ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
      playThroughSilentSwitch(ctx);
      adopt(await buildEngine({ ctx, clock, high: () => stream.high }));
    })().catch(e => { starting = null; throw e; });
    await starting;
    await unlockAudio(engine.ctx);
  }

  function adopt(made) {
    const { player, studio } = made, me = device(selfId);
    Object.assign(player, { trim: me.trim, gain: me.gain });
    made.muted = me.muted;
    player.onstats = s => {
      patch(selfId, { errorMs: s.errorMs, bufferMs: s.bufferMs, outLatencyMs: s.outLatencyMs, needMs: s.needMs, lost: s.lost });
      steer();
    };
    player.onlevel = l => { made.tick(); given?.onlevel(l); };
    studio.onpacket = putOwn;
    studio.onchange = () => { store.set({ source: studio.describe() }); offered(selfId, studio.offer()); };
    studio.onend = () => stopSource();
    if (player.delay !== keeper.ms) made.delay = keeper.ms;
    engine = made;
    applyMixes(true);
    tellFormats();
  }

  // One delay for everybody. Runs on every statistics report, which the audio threads drive.
  function steer() {
    const t = now(), need = roomNeed(store.state.devices);
    const ms = keeper.update(need, t);
    const { delay } = store.state;
    if (ms !== delay.ms || keeper.mode !== delay.mode || Math.abs(need - delay.needMs) > 2) {
      store.set({ delay: { mode: keeper.mode, ms, needMs: Math.round(need) } });
    }
    // One change after the other, each only when the one before is through everywhere.
    if (hub.delay !== ms && t > changesAt) {
      hub.delay = ms;
      changesAt = t + Math.min(1000, Math.max(0, ...store.state.devices.map(d => (peers.has(d.id) ? d.rtt + d.jitter + TELL : 0))));
      const from = clock.toHost(changesAt);
      engine?.delayFrom(ms, from);
      broadcast({ t: 'set', delay: ms, from });
    }
    if (current) {
      const wanted = rate.look(hub.load, t);
      if (wanted !== bits) { bits = wanted; tellRate(); }
    }
    tellStarts();
    if (t - keptAt > KEEP_EVERY) tellKept(t);
    showPhase();
  }

  // Everybody knows beforehand which delay to begin with, or the first seconds from far away would be in pieces.
  function tellStarts() {
    for (const [id, p] of peers) {
      const start = keeper.startWith(needWhen(id, store.state.devices));
      if (Math.abs(start - (p.start ?? -100)) < 15) continue;
      p.start = start;
      p.link.send({ t: 'set', start });
    }
  }

  // The new stream begins with its delay, the one before is played out with the old one.
  let startDelay = 0;
  function beginWith(id, turn) {
    const ms = Math.max(keeper.ms, id === selfId ? keeper.startWith(needWhen(id, store.state.devices)) : peers.get(id).start ?? 0);
    startDelay = 0;
    if (ms === hub.delay) return;
    keeper.begin(ms);
    hub.delay = startDelay = ms;
    store.set({ delay: { ...store.state.delay, ms } });
    broadcast({ t: 'set', delay: ms, turn });
  }
  function play(buf) { // with its first packet in the player, the delay counts for the new stream alone
    if (!engine) return;
    engine.player.push(buf);
    if (startDelay) { engine.delay = startDelay; startDelay = 0; }
  }

  // ---- whose turn it is ----------------------------------------------------------------------------------------
  // The latest one wins, and its first packet decides, not a word about it: until that is here, the one before goes on.

  let stream = new Stream();
  let current = null;        // { id, n, at, title, kind, controls, silent }
  const turns = new Map();   // id → { n, isOver, offer }: the latest turn of each device

  function isPlaying(id, n) {
    if (current?.id === id && current.n === n) return true;
    const t = turns.get(id) || {};
    const isNew = newerTurn(n, t.n);
    // One that was away while nobody else came goes on with its turn. One that had to make room does not.
    if (!isNew && (n !== t.n || t.isOver || current)) return false;
    turns.set(id, { n, isOver: false, offer: t.offer });
    const before = current;
    current = { id, n, title: '', kind: '', controls: null, silent: false, ...(t.offer?.n === n ? t.offer : {}) };
    if (before) over(before);
    rate.begin(hub.load.dropped);
    beginWith(id, n);
    tellPlaying();
    return true;
  }

  function over({ id, n }) {
    const t = turns.get(id);
    if (t?.n === n) t.isOver = true;
    if (id === selfId) {
      if (current?.id === selfId) return; // it is only the next source on the same device
      engine.studio.close();
      store.set({ source: null });
    } else peers.get(id)?.link.send({ t: 'over', n });
  }

  // What somebody says about the thing they put on. It may come before the first packet or after it.
  function offered(id, offer) {
    if (!offer) return;
    const t = turns.get(id) || {};
    turns.set(id, { ...t, offer });
    if (current?.id !== id || current.n !== offer.n) return;
    Object.assign(current, offer);
    tellPlaying();
  }

  function stopped(id, n) {
    const t = turns.get(id) || {};
    if (!newerTurn(t.n ?? n, n)) turns.set(id, { ...t, n, isOver: true });
    if (current?.id !== id || current.n !== n) return;
    current = null;
    tellPlaying();
  }

  const wirePlaying = () => {
    const d = current && device(current.id);
    return d ? { id: d.id, n: current.n, name: d.name, color: d.color, title: current.title, kind: current.kind, controls: current.controls } : null;
  };
  function tellPlaying() {
    const { n, ...p } = wirePlaying() || {};
    const { wish } = store.state;
    store.set({ playing: current ? { ...p, self: p.id === selfId } : null });
    broadcast({ t: 'set', playing: wirePlaying() });
    if (wish?.state === 'playing' && current?.kind !== (wish.as || 'stage')) setWish(null); // something else plays, or nothing
    // The question was answered, or somebody there put something else on instead.
    if (wish?.state === 'asks' && current?.id === askedId && current.kind) {
      if (current.kind === 'stage') wished(wish.link, true); else setWish(null);
    }
    if (current) awake ||= keepAwake();
    showPhase();
  }

  function showPhase() {
    const phase = !current ? 'idle' : current.silent || now() - current.at > QUIET_AFTER ? 'paused' : 'live';
    if (phase === store.state.phase) return;
    store.set({ phase });
    broadcast({ t: 'set', live: phase === 'live' });
  }

  // ---- the way of the sound ------------------------------------------------------------------------------------

  const listeners = (codec, from) => [...peers].filter(([id, p]) => id !== from && (!codec || p.codec === codec)).map(([id]) => id);

  function putOwn({ opus, pcm, turn }) {
    if (tuneAbort || !isPlaying(selfId, turn)) return; // the room has to be quiet while the microphone listens
    current.at = now();
    const { rawOnly } = readTurn(pcm);
    if (opus && stream.pass(opus, selfId + turn)) hub.sendAudio(opus, listeners('opus'));
    if (!stream.pass(pcm, selfId + turn)) return;
    hub.sendAudio(pcm, listeners(rawOnly ? '' : 'pcm'));
    play(pcm);
  }

  function take(link, buf) {
    const from = link.id;
    if (tuneAbort || buf.byteLength < 24 || peers.get(from)?.link !== link) return;
    const { n, rawOnly, isRaw } = readTurn(buf);
    if (!isPlaying(from, n) || !stream.pass(buf, from + n)) return;
    current.at = now();
    hub.sendAudio(buf, listeners(isRaw ? rawOnly ? '' : 'pcm' : 'opus', from));
    if (isRaw === (rawOnly || !decodes)) play(buf);
  }

  // Which forms of the sound the others need, for everybody who may play next.
  let decodes = true;
  function formatsFor(id) {
    const codecs = [...peers].filter(([other]) => other !== id).map(([, p]) => p.codec);
    if (id !== selfId) codecs.push(decodes ? 'opus' : 'pcm');
    return { opus: codecs.includes('opus'), pcm: codecs.includes('pcm') };
  }
  function tellFormats() {
    engine?.studio.want(formatsFor(selfId));
    for (const [id, p] of peers) {
      const formats = formatsFor(id), key = JSON.stringify(formats);
      if (key !== p.told) { p.told = key; p.link.send({ t: 'set', formats }); }
    }
    rate.cap = [...peers.values()].some(p => p.link.path === 'relay' || p.link.path === 'internet') ? FAR : NEAR;
    if (rate.bits !== bits) { bits = rate.bits; tellRate(); }
  }
  function tellRate() {
    if (engine) engine.studio.bitrate = bits;
    broadcast({ t: 'set', rate: bits });
  }

  const stageIs = is => { store.set({ stage: is }); patch(selfId, { stage: is === 'open' ? 'open' : 'closed' }); };
  const stage = given?.stage || watchStage(can.stage, stageIs);

  // Returns whether it plays now.
  async function chooseSource(kind, options = {}) {
    store.set({ error: null, asked: null });
    try {
      if (engine) unlockAudio(engine.ctx); else await start();
      if (!await engine.studio.open(kind, options)) return false;
      store.set({ source: engine.studio.describe() });
      offered(selfId, engine.studio.offer());
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  function stopSource() {
    if (!engine) return;
    const { turn } = engine.studio;
    engine.studio.close();
    store.set({ source: null });
    stopped(selfId, turn);
  }

  function transport(action, value) {
    if (current?.id === selfId) engine.studio.press(action, value);
    else if (current) peers.get(current.id)?.link.send({ t: 'transport', action, value });
  }

  // What this device plays by itself when somebody starts it somewhere else: { spotify: 'Web Player (Chrome)' } = in the
  // Spotify app, the device with this name.
  function setOffers(offers) {
    const said = Object.entries(offers || {}).filter(([, v]) => typeof v === 'string' && v).map(([k, v]) => [k, v.slice(0, 60)]);
    const next = said.length ? Object.fromEntries(said) : null;
    if (JSON.stringify(next) === JSON.stringify(store.state.offers)) return;
    store.set({ offers: next });
    broadcast({ t: 'set', offers: next });
  }
  // Whoever looks after this page from outside (home/player.py): finds songs and starts them on Spotify's own page. It is told
  // { n, search } | { n, play: 'track/…' } | { press: 'pause', value }, and answers with deskSays().
  let desk = null;
  const asking = createAsking(m => desk?.(m)), mayAsk = createBudget({ burst: 40, everyMs: 1500 });
  const askHome = text => (desk ? asking.ask({ search: String(text || '').slice(0, 120) }) : Promise.reject(Object.assign(new Error('Nobody searches here.'), { code: 'no-desk' })));
  function setDesk(fn) { desk = fn || null; }
  function deskSays(m) { asking.answered(m); }
  async function askedFor(link, m) {
    const say = p => link.send({ t: 'told', n: m.n, ...p });
    if (!Number.isInteger(m.n) || typeof m.text !== 'string' || !m.text.trim()) return;
    if (!mayAsk(link.id)) { say({ code: 'too-many' }); return; }
    try { say({ found: await askHome(m.text) }); } catch (e) { say({ code: e.code }); }
  }
  // Buttons for a tab that somebody can reach into.
  function setControls(c) {
    if (!engine || engine.studio.source?.kind !== 'tab') return;
    const at = now(), { paused = false, position = 0, duration = 0 } = c || {}, press = action => value => desk?.({ press: action, value });
    engine.studio.controls = c && {
      paused, duration, index: 0, count: 2, // there is always a next song
      get position() { return paused ? position : position + now() - at; },
      play: press('play'), pause: press('pause'), next: press('next'), prev: press('prev'), seek: press('seek'),
    };
  }
  function setTitle(text) { if (engine) engine.studio.title = String(text ?? '').trim().slice(0, 200); }

  // ---- links that somebody wants to hear ------------------------------------------------------------------------

  let wishTimer = 0;
  function setWish(wish) {
    clearTimeout(wishTimer);
    store.set({ wish });
    broadcast({ t: 'set', wish });
    if (wish?.state === 'nobody' || wish?.state === 'failed') wishTimer = setTimeout(() => setWish(null), WISH_SHOWN);
    if (wish?.state === 'sent') wishTimer = setTimeout(() => wished(wish.link, false), WISH_WAIT);
    if (wish?.state === 'asks') wishTimer = setTimeout(() => wished(wish.link, false), ASK_WAIT);
    else ask(null);
  }

  // The question on the computer that has to be clicked at.
  let askedId = null;
  function ask(id, asked = null) {
    for (const [one, what] of [[askedId, null], [id, asked]]) {
      if (one === selfId) store.set({ asked: what });
      else if (one) peers.get(one)?.link.send({ t: 'set', asked: what });
    }
    askedId = id;
  }

  function wish(link, by, title = '') {
    if (typeof link !== 'string' || !link.trim()) return;
    link = link.trim().slice(0, 2000);
    const path = desk && spotifyPath(link);
    if (path) { // Spotify's own page has the whole song, a player window only a piece of it
      setWish({ link, by, on: device(selfId).name, state: 'sent', as: 'tab' });
      asking.ask({ play: path }, DESK_PLAYS).then(() => wished(link, true), () => wished(link, false));
      return;
    }
    const there = store.state.devices.filter(d => !['away', 'waiting'].includes(d.state));
    const first = is => { // whoever plays already, else this device: it is the first of the list
      const all = there.filter(d => d.stage === is);
      return all.find(d => d.id === current?.id) || all[0];
    };
    const open = first('open'), on = open || first('closed');
    setWish({ link, by, on: on?.name || '', state: open ? 'sent' : on ? 'asks' : 'nobody' });
    if (!open) { if (on) ask(on.id, { link, by, title: String(title).slice(0, 200) }); }
    else if (open.self) chooseSource('stage', { link }).then(ok => wished(link, ok));
    else peers.get(open.id).link.send({ t: 'wish', link });
  }

  function wished(link, ok) {
    const { wish } = store.state;
    if (wish?.link === link && ['sent', 'asks'].includes(wish.state)) setWish({ ...wish, state: ok ? 'playing' : 'failed' });
  }

  // The search of songs on YouTube, by whoever in the room has a key for it.
  const finding = createFinding({ send: (id, m) => peers.get(id)?.link.send(m), onchange: () => tellFinds() });
  function tellFinds() { store.set({ finds: finding.can }); broadcast({ t: 'set', finds: finding.can }); }
  store.set({ finds: finding.can });

  // ---- devices -------------------------------------------------------------------------------------------------

  // Somebody may have carried on with this room while we were away. The relay has one seat only for the one that holds it, so
  // it is not taken before we know.
  let holder = null, sureTimer = 0;
  function openRoom() {
    signal = given?.signal || openSignal({ room, role: 'host', id: selfId });
    let up = 0;
    signal.onstate = s => {
      store.set({ signal: { up: s.up, total: s.total } });
      if (s.up > up) holder.say(); // also after a sleep
      up = s.up;
    };
    holder = createClaim({
      signal, claim: { id: selfId, page: newId(), term, at: given?.at ?? clock.toHost(now()) },
      onlost() {
        clearTimeout(sureTimer);
        if (!given) { remember.set('room', null, area); remember.set('seats', null, area); } // the next one is a new one
        session.onmoved?.(room);
      },
    });
    const isSure = isNew || !!given;
    hub = new HostHub({ signal: share(signal, holder.hear), room, id: selfId, waits: !isSure, answerPing: (buf, at) => clock.answer(buf, at) });
    hub.delay = keeper.ms;
    hub.onrival = () => { holder.say(); sureTimer = setTimeout(() => hub.openRelay(), 2 * SURE_AFTER); };
    if (!isSure) {
      signal.send('*', { t: 'who' });
      sureTimer = setTimeout(() => hub.openRelay(), SURE_AFTER);
    }
    if (given) for (const ms of [0, 600, 2000]) setTimeout(holder.say, ms); // the others are waiting for it
    hub.onjoin = link => {
      link.oncontrol = msg => receive(link, msg);
      link.onaudio = buf => take(link, buf);
    };
    hub.onleave = (link, why) => {
      const { id } = link;
      if (peers.get(id)?.link !== link) return;
      peers.delete(id);
      finding.holds(id, false);
      tellFormats();
      patch(id, { state: 'away', level: 0 });
      if (listening?.by === id) endListening(id);
      const left = now();
      seatOf(id).leftAt = left;
      if (current?.id === id) {
        const { n } = current;
        if (why === 'left') stopped(id, n);
        else setTimeout(() => { if (!peers.has(id) && current?.id === id && current.n === n) { current = null; tellPlaying(); } }, TURN_KEEP);
      }
      forgetLater(id, left);
      applyMixes();
      count();
    };
  }

  const seatOf = id => seats[id] ||= {};
  function saveSeat(id, p) { Object.assign(seatOf(id), p); keep('seats', seats, area); }
  function forgetLater(id, left) {
    setTimeout(() => { if (!peers.has(id) && seatOf(id).leftAt === left) removeDevice(id); }, AWAY_KEEP);
  }

  // What somebody needs who has to carry on without us. Everybody has it.
  let keptAt = 0, kept = '';
  const roomToKeep = () => ({
    term, layout: store.state.layout, delay: { mode: keeper.mode, manual: keeper.manual },
    seats: Object.fromEntries(store.state.devices.map(d => [d.id, { ...pick(d, ['x', 'y', 'role', 'colorId']), ...pick(seats[d.id], ['name']) }])),
  });
  function tellKept(t) {
    keptAt = t;
    const room = roomToKeep(), key = JSON.stringify(room);
    if (key === kept) return;
    kept = key;
    broadcast({ t: 'set', room });
  }

  function freeColor() {
    const used = new Set(store.state.devices.map(d => d.colorId));
    return COLORS.slice(1).find(c => !used.has(c.id)) || COLORS[1 + (store.state.devices.length - 1) % (COLORS.length - 1)];
  }

  function hello(link, m) {
    const { id } = link, seat = seatOf(id);
    const old = device(id);
    const c = COLORS.find(k => k.id === (old?.colorId || seat.colorId)) || freeColor();
    const { x, y } = old || (seat.x != null ? seat : freeSpot(store.state.devices));
    const d = {
      id, self: false, name: seat.name || m.name || 'Device', kind: m.kind || 'phone', state: 'syncing',
      color: c.hex, colorId: c.id, x, y, role: seat.role || roleForPosition({ x, y }),
      gain: m.gain ?? 1, muted: !!m.muted, trim: m.trim || 0, tuned: !!m.tuned, level: 0,
      errorMs: 0, rtt: 0, jitter: 0, bufferMs: 0, outLatencyMs: 0, needMs: 0, lost: 0,
      codec: m.opus ? 'opus' : 'pcm', path: link.path, stage: ['closed', 'open'].includes(m.stage) ? m.stage : 'none',
    };
    if (seat.boot !== m.boot) { // a new page: it knows nothing of its turns, and its count begins anew
      seat.boot = m.boot;
      if (current?.id === id) stopped(id, current.n);
      turns.delete(id);
    }
    const formats = formatsFor(id);
    peers.set(id, { link, v: m.v, codec: d.codec, told: JSON.stringify(formats) });
    saveSeat(id, { colorId: c.id, x, y });
    store.set({ devices: old ? store.state.devices.map(o => o.id === d.id ? d : o) : [...store.state.devices, d] });
    link.send({
      t: 'set', v: VERSION, name: d.name, color: d.color, colorId: d.colorId, hostName: device(selfId).name, codec: d.codec,
      delay: keeper.ms, layout: store.state.layout, role: d.role, gain: d.gain, muted: d.muted, trim: d.trim,
      live: store.state.phase === 'live', formats, rate: bits, hush: !!tuneAbort,
      playing: wirePlaying(), wish: store.state.wish, devices: smallDevices(), room: roomToKeep(), finds: finding.can, home, offers: store.state.offers,
    });
    finding.holds(id, !!m.finds);
    if (m.play) {
      const t = turns.get(id);
      if (t?.n === m.play.n && t.isOver) link.send({ t: 'over', n: t.n }); // somebody else took over while it was away
      else offered(id, m.play);
    }
    tellDevices();
    tellFormats();
    applyMixes(true);
    count();
  }

  function receive(link, m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hello') { hello(link, m); return; }
    const { id } = link, d = device(id);
    if (peers.get(id)?.link !== link || !d) return;
    if (m.t === 'stats') {
      const { errorMs, rtt, jitter, bufferMs, outLatencyMs, needMs, lost, level = 0 } = m;
      patch(id, { errorMs, rtt, jitter, bufferMs, outLatencyMs, needMs, lost, level, path: link.path, state: judge(m) });
      if (link.path !== d.path) tellFormats();
      applyMixes();
      steer();
    } else if (m.t === 'mine') { // changed on the device itself
      const p = {};
      if (typeof m.gain === 'number') p.gain = m.gain;
      if (typeof m.muted === 'boolean') p.muted = m.muted;
      if (typeof m.trim === 'number') { p.trim = m.trim; p.tuned = false; }
      if (typeof m.name === 'string' && m.name.trim()) { p.name = m.name.trim().slice(0, 40); saveSeat(id, { name: p.name }); }
      patch(id, p);
      if (typeof m.finds === 'boolean') finding.holds(id, m.finds);
      if (p.name && current?.id === id) tellPlaying();
      applyMixes();
    } else if (m.t === 'play') offered(id, m.offer);
    else if (m.t === 'stop') stopped(id, m.n);
    else if (m.t === 'transport') transport(m.action, m.value);
    else if (m.t === 'stage') patch(id, { stage: m.stage === 'open' ? 'open' : 'closed' });
    else if (m.t === 'wish') wish(m.link, d.name, m.title);
    else if (m.t === 'wished') wished(m.link, !!m.ok);
    else if (m.t === 'ask') askedFor(link, m);
    else if (m.t === 'find') finding.asked(id, m, true);
    else if (m.t === 'found') finding.answered(id, m);
    else if (m.t === 'lineup') {
      if (m.what === 'begin') link.send({ t: 'lineup', devices: beginListening(id) });
      else if (m.what === 'silence') silence(id, m.id, !!m.on);
      else if (m.what === 'trim' && Number.isFinite(m.trim)) moveFor(id, m.id, m.trim);
      else if (m.what === 'end') endListening(id, m.tuned);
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

  // Everybody sees who is there; the details only this device needs.
  const smallDevices = () => store.state.devices.map(({ id, name, kind, color, colorId, state, stage }) => ({ id, name, kind, color, colorId, state, stage }));
  function tellDevices() {
    const devices = smallDevices(), key = JSON.stringify(devices);
    if (key === listed) return;
    listed = key;
    broadcast({ t: 'set', devices });
  }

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
    // The bass stays the bass wherever it stands.
    if (('x' in p || 'y' in p) && !p.role && d.role !== 'sub') next.role = roleForPosition({ x: p.x ?? d.x, y: p.y ?? d.y });
    patch(id, next);
    const { x, y, role, name } = device(id);
    if ('x' in next || 'y' in next || 'role' in next) saveSeat(id, { x, y, role });
    if ('name' in next) saveSeat(id, { name });
    if (d.self) {
      if ('name' in next) { keep('name', name); broadcast({ t: 'set', hostName: name }); }
      if ('trim' in next) { keep('trim', next.trim); keep('tunedIn', next.tuned ? room : null); }
      if (engine) {
        if ('gain' in next) engine.player.gain = next.gain;
        if ('muted' in next) engine.muted = next.muted;
        if ('trim' in next) engine.player.trim = next.trim;
      }
    } else {
      const { gain, muted, trim, tuned } = next;
      const out = Object.fromEntries(Object.entries({ gain, muted, trim, tuned, name: next.name }).filter(([, v]) => v !== undefined));
      if (Object.keys(out).length) peers.get(id)?.link.send({ t: 'set', ...out });
    }
    if ('name' in next && current?.id === id) tellPlaying();
    applyMixes();
    if ('trim' in next) steer();
  }

  function removeDevice(id) {
    store.set({ devices: store.state.devices.filter(d => d.id !== id) });
    tellDevices();
    applyMixes();
  }

  // ---- a microphone somewhere in the room lines everybody up while the music plays ------------------------------------

  let listening = null;      // { by, silent: ids, timer }: only one at a time

  // Who plays right now, or null when somebody else is at it.
  function beginListening(by) {
    if (listening || tuneAbort) return null;
    listening = { by, silent: new Set(), timer: setTimeout(() => endListening(by), LISTEN_MOST) };
    return store.state.devices.filter(d => !d.muted && (d.self ? engine?.ctx.state === 'running' : peers.has(d.id) && ['ok', 'late', 'syncing'].includes(d.state)))
      .map(({ id, name, trim }) => ({ id, name, trim }));
  }
  function silence(by, id, on) {
    if (listening?.by !== by) return;
    if (on) listening.silent.add(id); else listening.silent.delete(id);
    if (id === selfId) { if (engine) engine.silenced = on; } else peers.get(id)?.link.send({ t: 'set', silenced: on });
  }
  function moveFor(by, id, trim) { if (listening?.by === by) setDevice(id, { trim }); }
  function endListening(by, tuned = []) {
    if (listening?.by !== by) return;
    clearTimeout(listening.timer);
    for (const id of listening.silent) silence(by, id, false);
    listening = null;
    for (const id of [tuned].flat()) if (device(id)) setDevice(id, { trim: device(id).trim, tuned: true });
  }
  const lineUp = createLineUp({
    store, engine: () => engine,
    room: {
      async begin() {
        const list = beginListening(selfId);
        if (!list) throw Object.assign(new Error('Another device is listening right now.'), { code: 'busy' });
        return list;
      },
      silence: (id, on) => silence(selfId, id, on), trim: (id, ms) => moveFor(selfId, id, ms), end: tuned => endListening(selfId, tuned),
    },
  });

  // ---- tuning with chirps, for when nothing plays --------------------------------------------------------------------

  async function tune() {
    if (tuneAbort || listening) return;
    const { tune: run, trimsFrom } = await import('../sync/tuning.js');
    await start();
    const abort = tuneAbort = new AbortController();
    broadcast({ t: 'set', hush: true }); // whoever plays hears its own sound without us
    applyMixes();
    // An iPhone that plays like a music app does not open its microphone.
    const phone = navigator.audioSession, before = phone?.type;
    if (phone) phone.type = 'play-and-record';
    const list = store.state.devices.filter(d => d.self ? !d.muted : peers.has(d.id) && d.state !== 'waiting');
    const show = t => { if (tuneAbort === abort) store.set({ tuning: { ...store.state.tuning, ...t } }); };
    const kindOf = samples => ['up', 'down'].find(kind => chirp(kind) === samples); // every page can make these itself
    store.set({ tuning: { step: 'listening', id: null, done: 0, total: list.length, results: {}, message: '' } });
    try {
      if (list.length < 2) throw Object.assign(new Error('One device has nobody to be compared with.'), { code: 'alone' });
      const results = await run({
        ctx: engine.ctx, now: engine.now, signal: abort.signal, onprogress: show,
        devices: list.map(d => ({
          id: d.id, name: d.name,
          play(samples, at) {
            if (d.self) { engine.player.playAt(samples, at); return; }
            const p = peers.get(d.id), kind = p?.v > 1 && kindOf(samples);
            p?.link.send({ t: 'chirp', at, ...(kind ? { kind } : { pcm: packSamples(samples) }) });
          },
        })),
      });
      if (abort.signal.aborted) return;
      const trims = trimsFrom(results, Object.fromEntries(list.map(d => [d.id, d.trim])));
      const heard = Object.keys(trims).filter(id => results[id]?.heard);
      if (heard.length > 1) for (const id of heard) { // one alone was measured against nobody
        const trim = trims[id];
        setDevice(id, { trim: Math.round(trim * 10) / 10, tuned: true });
      }
      show({ step: 'done', id: null, done: list.length, results });
    } catch (e) {
      if (!abort.signal.aborted) show({ step: 'failed', id: null, message: e.code || e.message });
    } finally {
      if (phone) phone.type = before;
      if (tuneAbort === abort) endTuning();
    }
  }
  function endTuning() {
    tuneAbort = null;
    broadcast({ t: 'set', hush: false });
    applyMixes();
  }

  const leavePage = e => { if (!e.persisted) { hub?.close(); if (!given) signal?.close(); } };
  addEventListener('pagehide', leavePage);
  // Everything but the sound and the signal.
  function close() {
    removeEventListener('pagehide', leavePage);
    tuneAbort?.abort();
    lineUp.cancel();
    clearTimeout(wishTimer);
    clearTimeout(sureTimer);
    finding.close();
    asking.close();
    hub?.close();
  }

  const session = {
    onmoved: null, // (room) => {}: somebody else holds this room together now
    get state() { return store.state; },
    subscribe: store.subscribe,
    levels: () => engine?.level || SILENCE,
    bands: out => engine ? engine.listener.bands(out) : out.fill(0),
    get engine() { return engine; },
    start, chooseSource, stopSource, setDevice, tune, transport, setOffers, setTitle, setControls, setDesk, deskSays, askHome,
    openStage: () => { store.set({ error: null }); return stage.open().catch(fail); },
    async wish(link, title) {
      // The click for it is one of this page already: no reason to ask.
      const isOpen = store.state.devices.some(d => d.stage === 'open' && !['away', 'waiting'].includes(d.state));
      if (can.stage && !isOpen) await chooseSource('stage', { link }); else wish(link, device(selfId).name, title);
    },
    findVideo: song => finding.find(song),
    setName(name) { if (name.trim()) setDevice(selfId, { name: name.trim().slice(0, 40) }); },
    setDelay(mode, ms) {
      keeper.set(mode, ms);
      steer();
    },
    setLayout(layout) { store.set({ layout }); applyMixes(); },
    identify(id) { peers.get(id)?.link.send({ t: 'identify' }); },
    kick(id) {
      const p = peers.get(id);
      peers.delete(id);
      finding.holds(id, false);
      p?.link.close();
      if (current?.id === id) stopped(id, current.n);
      turns.delete(id);
      tellFormats();
      removeDevice(id);
      count();
    },
    cancelTuning() { const was = tuneAbort; was?.abort(); if (was) endTuning(); store.set({ tuning: null }); },
    dismissTuning() { store.set({ tuning: null }); },
    async lineUp() { await start(); await lineUp.start(); },
    cancelLineUp: lineUp.cancel, dismissLineUp: lineUp.dismiss,
    dismissError() { store.set({ error: null }); },
    newRoom() {
      lineUp.cancel();
      if (listening) endListening(listening.by);
      const all = [...peers.values()];
      for (const id of peers.keys()) finding.holds(id, false);
      peers.clear();
      for (const p of all) p.link.close();
      hub.close(); signal.close();
      if (current && current.id !== selfId) { current = null; tellPlaying(); }
      setWish(null);
      room = newCode();
      isNew = true;
      term = 1;
      keep('room', room, area);
      keep('term', term, area);
      store.set({ room, link: linkFor(room), devices: store.state.devices.filter(d => d.self).map(d => ({ ...d, tuned: false })) });
      openRoom();
      tellFormats();
    },
    // Only for a satellite's page: it stops holding the room together, its sound goes on.
    leave: close,
    stageIs,
    destroy() {
      stopSource();
      close();
      stage.close();
      signal?.close();
      awake?.release?.();
      engine?.close();
    },
  };

  openRoom();
  if (given) {
    stream.high = given.high;
    adopt(given.engine);
    starting = Promise.resolve();
    awake = { release() {} };
    for (const d of all.slice(1)) forgetLater(d.id, seatOf(d.id).leftAt = now());
    const { studio } = engine;
    if (studio.isOpen) { store.set({ source: studio.describe() }); offered(selfId, studio.offer()); }
  }
  Player.canOpus().catch(() => false).then(can => { decodes = can; tellFormats(); });
  return session;
}

const pick = (from, keys) => Object.fromEntries(keys.filter(k => from?.[k] !== undefined).map(k => [k, from[k]]));
