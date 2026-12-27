// One connection per satellite, a star with the host in the middle. Direct wherever it can be, otherwise through our own
// relay (pipe.js, if there is one). Whoever uses this sees one unbroken line and does not notice the change.
//
//   new HostHub({ signal, room, id }) → hub      room and id are for the relay, without them it is not used
//   hub.onjoin = peer => {}                      a satellite is attached
//   hub.onleave = (peer, reason) => {}           'left' (closed or reloading) | 'lost' | 'replaced' | 'kicked'.
//                                                It comes back as a new peer with the same id
//   hub.sendAudio(buf, ids)                      the way to send sound
//   hub.delay = ms                               the room's delay: how long sound may wait on a way across the internet
//   hub.load                                     { dropped, waitingMs } of our own way out. One device that is slow alone is
//                                                its own trouble, so of the direct ones the best counts
//   hub.close()                                  the satellites keep looking for a host, as after a reload
//   hub.openRelay(), hub.onrival = () => {}      with waits: true it stays away from the relay until openRelay(). The relay has
//                                                one seat for the host of a room, and whoever comes takes it: onrival says
//                                                that somebody did. openRelay() takes it back
//   peer.id, peer.state                          'open' | 'closed'
//   peer.path                                    'direct' (same network) | 'internet' | 'relay' | 'unknown'
//   peer.rtt                                     ms, latest, or null
//   peer.send(obj) → sent?                       peer.oncontrol = obj => {}. Nothing is lost until onleave
//   peer.sendAudio(buf) → sent?                  peer.dropped counts what was thrown away because the line backed up
//   peer.onaudio = (buf, arrivalLocalMs) => {}   the satellite plays. When the way changes, some packets come twice
//   peer.close()                                 that page stays out until somebody attaches there again
//
//   new SatLink({ signal, room, id }) → link
//   link.state, link.onstate = state => {}       'searching' | 'connecting' | 'open' | 'lost' | 'blocked' | 'closed'
//                                                'lost' and 'blocked' keep trying. 'blocked' = the host answers, but
//                                                there is no way between the two devices
//   link.why                                     after 'closed': 'left' | 'kicked' | 'replaced' (another tab here)
//   link.path, link.rtt                          as above
//   link.send(obj) → sent?, link.oncontrol       nothing is lost as long as the state stays 'open'
//   link.sendClock(buf), link.onclock, link.onaudio = (buf, arrivalLocalMs) => {}
//   link.sendAudio(buf) → sent?                  this device plays: up to the host, which passes it on
//   link.waiting, link.dropped                   ms of sound that wait here for the way up; packets thrown away because of that
//   link.delay = ms                              the room's delay, as on the hub
//   link.hurry()                                 there is a (new) host: ask it now, do not wait for the next turn
//   link.close()
//
// The satellite is in charge: it makes the offer, it notices when nothing comes in any more, and it says which way
// counts: { '~': 'use', k }, the highest k wins. The host only answers ('ok'). So nothing here depends on the timers of
// the host's page, which mostly sits in a background tab. A new way is always opened beside the old one.
//
// Over the signal:  { t: 'offer' | 'answer' | 'ice' | 'bye', boot, n, … }   boot = one life of a satellite's page,
// n = its attempts, counted. Anything that belongs to an older attempt is ignored.
import { ICE_SERVERS, SOUND_RELAY } from '../config.js';
import { now } from '../time.js';
import { answerPing as answer } from '../sync/clock.js';

// Streams of packets, agreed beforehand so they exist at once. Reliability of the sound: a life time, not a number of
// repeats. A lost packet is noticed when the next three have arrived and sent once more, one round trip and about 40 ms
// later: well within the delay. When the network stalls, a number of repeats would keep everything and deliver it when
// it is useless; the life time throws it away. There are two, because it cannot be changed later: `audio` for the same
// network, `far` for connections across the internet, where the room's delay is a second and packets need longer.
// Measured with a round trip of 100 ms and spikes to 500 ms: 250 ms of life and 60 ms of backlog lose 11 % of the sound
// in the spikes, 900 and 600 lose 3 to 5 %, and nothing arrives later than after 600 ms.
const CHANNELS = {
  clock: { negotiated: true, id: 2, ordered: false, maxRetransmits: 0 },
  audio: { negotiated: true, id: 1, ordered: false, maxPacketLifeTime: 250 },
  far: { negotiated: true, id: 3, ordered: false, maxPacketLifeTime: 900 },
  ctrl: { negotiated: true, id: 0 },
};
// More sound than this waiting to be sent = drop, never queue. Far away a spike of half a second is normal and passes, so
// there it may be more, as long as it still arrives in time: a part of the room's delay.
const NEAR_BACKLOG_MS = 60;
const farBacklog = delay => Math.min(600, Math.max(150, delay * 0.6));

const TICK_MS = 500;           // satellite
const BEAT_MS = 1000;
const SILENT_MS = 2000;        // the satellite starts looking for another way
const LOST_MS = 3000;          // … and says so when it has found none by now
const GONE_MS = 4000;          // host side: later than LOST_MS, the satellite has the first word
const RELAY_AFTER_MS = 4000;   // the direct way gets this long before the relay takes over
const CALL_MS = [1000, 4000];  // an offer is repeated after the first, at last every second one
const CALL_FRESH_MS = 30_000;  // an unanswered offer gets new addresses after this: the network may have changed
const CONNECT_MS = 8000;       // answered, but no connection: give up this attempt
const PENDING_MS = 20_000;     // host side: more than CONNECT_MS
const RETRY_MS = [1000, 2000, 5000];                             // between attempts while there is no way at all
const RETRY_BESIDE_MS = [10_000, 30_000, 60_000, 120_000, 300_000]; // … and while the relay carries the sound
const STEADY_MS = 3000;        // a way that fell silent has to be back for this long
const PROVEN_MS = 60_000;      // a direct way that lasted this long was a good one
const LOOK_MS = 1000;          // host
const PATH_EVERY_MS = 5000;
const LAST_WORD_MS = 300;      // time for a goodbye to get out before its connection closes

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
const loadPipe = async options => (await import('./pipe.js')).openPipe(options);

// ---- heartbeats: on the clock channel, once a second. They also confirm the control messages.

const BEAT = 9; // u8 kind (1 to 3 are taken: packet.js, clock.js), u8 1 = answer, u32 got, f64 sent, f32 rtt
function makeBeat(isAnswer, got, sent, rtt = 0) {
  const v = new DataView(new ArrayBuffer(24));
  v.setUint8(0, BEAT);
  v.setUint8(1, isAnswer ? 1 : 0);
  v.setUint32(4, got, true);
  v.setFloat64(8, sent, true);
  v.setFloat32(16, rtt, true);
  return v.buffer;
}
function readBeat(buf) {
  if (buf.byteLength !== 24) return null;
  const v = new DataView(buf);
  if (v.getUint8(0) !== BEAT) return null;
  return { isAnswer: v.getUint8(1) === 1, got: v.getUint32(4, true), sent: v.getFloat64(8, true), rtt: v.getFloat32(16, true) };
}

// ---- control messages, numbered so that none is lost or doubled when the way changes

class Talk {
  got = 0;                 // number of the last message received
  out = [];                // { n, m }: sent, not confirmed yet
  #n = 0; #oldest = 0;

  constructor(id) { this.id = id; }

  add(m) {
    const wire = { n: ++this.#n, m };
    this.out.push(wire);
    return wire;
  }

  take({ n }) {
    if (n !== this.got + 1) return false;
    this.got = n;
    return true;
  }

  // Returns what has to be sent again: everything, when the oldest was already waiting at the last heartbeat.
  confirm(got) {
    while (this.out.length && this.out[0].n <= got) this.out.shift();
    const stuck = this.out.length > 0 && this.out[0].n === this.#oldest;
    this.#oldest = this.out[0]?.n ?? 0;
    return stuck ? this.out : [];
  }
}

// ---- the direct way: one attempt, the same on both sides

class Conn {
  heard = 0;           // local ms of the last sign of life
  steadyFrom = 0;
  born = now();
  answeredAt = 0;
  askedAt = 0;
  k = 0;
  path = 'unknown';
  onopen = null; ondown = null;
  onword = null; onclock = null; onaudio = null; // (data, arrivalLocalMs)
  #early = []; #closed = false; #described = false;
  #rate = 0;           // bytes per ms of sound

  constructor({ boot, n, iceServers, onice }) {
    this.boot = boot;
    this.n = n;
    const pc = this.pc = new RTCPeerConnection({ iceServers });
    for (const [name, options] of Object.entries(CHANNELS)) {
      const ch = this[name] = pc.createDataChannel(name, options);
      ch.binaryType = 'arraybuffer';
      ch.onopen = () => { if (this.isOpen) { this.heard = this.steadyFrom = now(); this.onopen?.(); } };
      ch.onclose = () => this.#down();
    }
    this.audio.onmessage = this.far.onmessage = e => { const at = now(); this.onaudio?.(e.data, at); };
    this.clock.onmessage = e => { const at = now(); this.onclock?.(e.data, at); };
    this.ctrl.onmessage = e => {
      const at = now();
      let obj;
      try { obj = JSON.parse(e.data); } catch { return; }
      if (obj) this.onword?.(obj, at);
    };
    pc.onicecandidate = ({ candidate: c }) => {
      // TCP candidates are of no use between two browsers: neither of them listens.
      if (c?.candidate && c.protocol !== 'tcp') onice(c.toJSON());
    };
    pc.onconnectionstatechange = () => { if (/failed|closed/.test(pc.connectionState)) this.#down(); };
  }

  get isOpen() { return Object.keys(CHANNELS).every(name => this[name].readyState === 'open'); }

  // The description as it is now: a repeated one also carries every address found so far.
  get sdp() { return this.pc.localDescription?.sdp; }

  async offer() { await this.pc.setLocalDescription(); }

  async accept(type, sdp) {
    await this.pc.setRemoteDescription({ type, sdp });
    if (type === 'offer') await this.pc.setLocalDescription();
    this.answeredAt = now();
    this.#described = true;
    for (const c of this.#early.splice(0)) this.addIce(c);
  }

  addIce(c) {
    if (!this.#described) this.#early.push(c);
    else if (!this.#closed) this.pc.addIceCandidate(c).catch(() => {}); // one bad address does not matter
  }

  post(obj) { this.#put(this.ctrl, JSON.stringify(obj)); }
  sendClock(buf) { this.#put(this.clock, buf); }

  sendAudio(buf, farMs) {
    const near = this.path === 'direct';
    const ch = near ? this.audio : this.far;
    return !this.#isBackedUp(buf, ch.bufferedAmount, near ? NEAR_BACKLOG_MS : farMs) && this.#put(ch, buf);
  }

  get waiting() { return this.#rate ? (this.audio.bufferedAmount + this.far.bufferedAmount) / this.#rate : 0; }

  // Counted in ms of sound: sizes change with the music and with the format.
  #isBackedUp(buf, waiting, limitMs) {
    const ms = new DataView(buf).getUint16(16, true) / 48 || 10; // see packet.js: frames
    const rate = buf.byteLength / ms;
    this.#rate += (rate - this.#rate) * (this.#rate ? 0.1 : 1);
    return waiting > this.#rate * limitMs;
  }

  #put(ch, data) {
    if (ch.readyState !== 'open') return false;
    try { ch.send(data); return true; } catch { return false; }
  }

  async findPath() {
    if (this.#closed) return;
    const path = pathOf(await this.pc.getStats());
    if (path !== 'unknown') this.path = path;
  }

  #down() {
    if (this.#closed) return;
    this.close();
    this.ondown?.();
  }

  bye(why, atOnce) {
    this.post({ '~': 'bye', why });
    this.onopen = this.ondown = this.onword = this.onclock = this.onaudio = null;
    if (atOnce) this.close(); else setTimeout(() => this.close(), LAST_WORD_MS);
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.pc.close();
  }
}

// ---- the way through the relay: one line for all, one Relayed per device at the other end

class Line {
  #pipe = null; #closed = false; #hold = 0;

  constructor(options, openPipe, { onmessage, onpeers, onreplaced }) {
    Promise.resolve(openPipe(options)).then(pipe => {
      if (this.#closed) { pipe.close(); return; }
      this.#pipe = pipe;
      if (this.#hold) pipe.hold = this.#hold;
      pipe.onmessage = onmessage;
      pipe.onstate = pipe.onpeers = () => {
        if (this.#closed) return;
        if (pipe.state === 'closed' && pipe.why === 'replaced') onreplaced?.(); else onpeers?.();
      };
    }).catch(e => console.warn('link: no relay', e.message));
  }

  // Is anybody at the other end?
  get isUp() { return this.#pipe?.state === 'open' && this.#pipe.peers.length > 0; }

  set hold(ms) {
    this.#hold = ms;
    if (this.#pipe) this.#pipe.hold = ms;
  }

  // The pipe itself throws sound away that has waited for longer than `hold`.
  send(channel, data, to) { return this.#pipe?.send(channel, data, to) ?? false; }
  get waiting() { return this.#pipe?.waiting ?? 0; }
  get dropped() { return this.#pipe?.dropped ?? 0; }

  close() {
    this.#closed = true;
    this.#pipe?.close(); // the last words still go out
  }
}

class Relayed {
  heard = 0; steadyFrom = 0; askedAt = 0; k = 0;
  path = 'relay';
  #line; #to;

  constructor(line, to, boot) { this.#line = line; this.#to = to; this.boot = boot; }

  post(obj) { this.#line.send('ctrl', { ...obj, boot: this.boot }, this.#to); }
  sendClock(buf) { this.#line.send('clock', buf, this.#to); }
  bye(why) { this.post({ '~': 'bye', why }); }
}

// ---- host

class Peer {
  state = 'open';
  rtt = null;
  dropped = 0;
  oncontrol = null;
  onaudio = null;
  #hub; #seat;

  constructor(hub, seat) { this.id = seat.id; this.#hub = hub; this.#seat = seat; }

  get path() { return this.#seat.way?.path ?? 'unknown'; }

  send(obj) {
    if (this.state !== 'open') return false;
    const wire = this.#seat.talk.add(obj);
    this.#seat.way?.post(wire);
    return true;
  }

  sendAudio(buf) { return this.#hub.sendAudio(buf, [this.id]) > 0; }

  close() { this.#hub._kick(this); }
}

// What the host knows about one device id: its connections, and the peer while it is attached.
class Seat {
  peer = null; talk = null;
  boot = null; k = 0;
  direct = null; relay = null; way = null;
  heard = 0;
  tries = new Map(); // boot → { n, conn, early, since }: attempts that nobody uses yet

  constructor(id) { this.id = id; }
}

export class HostHub {
  onjoin = null;
  onleave = null;
  onrival = null;
  #signal; #iceServers; #answerPing;
  #relay; #line = null; #waits;
  #delay = 1000;
  #seats = new Map();
  #out = new Map();         // boot → why: pages that were sent away and may not know it yet
  #timer = 0; #looked = now(); #pathsAt = 0;

  constructor({ signal, room, id, relay = SOUND_RELAY, iceServers = ICE_SERVERS, openPipe = loadPipe, answerPing = answer, waits = false }) {
    this.#signal = signal;
    this.#iceServers = iceServers;
    this.#answerPing = answerPing;
    this.#relay = relay && room ? { options: { url: relay, room, role: 'host', id }, openPipe } : null;
    this.#waits = waits;
    signal.onmessage = m => this.#onsignal(m);
    addEventListener('pagehide', this.#hide);
    addEventListener('pageshow', this.#show);
    this.#start();
  }

  #start() {
    clearInterval(this.#timer);
    this.#timer = setInterval(this.#look, LOOK_MS);
    if (!this.#waits) this.openRelay();
  }

  openRelay() {
    if (!this.#relay) return;
    this.#line?.close();
    for (const seat of this.#seats.values()) { // they ask again
      if (seat.way === seat.relay) seat.way = null;
      seat.relay = null;
    }
    this.#line = new Line(this.#relay.options, this.#relay.openPipe, { onmessage: m => this.#onpipe(m), onreplaced: () => this.onrival?.() });
    this.#line.hold = farBacklog(this.#delay);
  }

  get delay() { return this.#delay; }
  set delay(ms) {
    this.#delay = ms;
    if (this.#line) this.#line.hold = farBacklog(ms);
  }

  get load() {
    const direct = [...this.#seats.values()].filter(s => s.peer && s.way && s.way === s.direct).map(s => s.way.waiting);
    return {
      dropped: this.#line?.dropped ?? 0,
      waitingMs: Math.max(this.#line?.waiting ?? 0, direct.length ? Math.min(...direct) : 0),
    };
  }

  // Told now, a satellite knows at once and starts calling for the next host.
  #stop(atOnce) {
    clearInterval(this.#timer);
    for (const seat of this.#seats.values()) {
      if (seat.relay && seat.way === seat.relay) seat.relay.bye('away');
      seat.direct?.bye('away', atOnce);
      for (const t of seat.tries.values()) t.conn?.close();
      if (seat.peer) seat.peer.state = 'closed';
    }
    const peers = [...this.#seats.values()].map(s => s.peer).filter(Boolean);
    this.#seats.clear();
    this.#line?.close();
    this.#line = null;
    return peers;
  }

  close() {
    removeEventListener('pagehide', this.#hide);
    removeEventListener('pageshow', this.#show);
    this.#signal.onmessage = null;
    this.#stop(false);
  }

  // Closed connections are also what lets a browser keep the page for the back button.
  #hide = () => { for (const peer of this.#stop(true)) this.onleave?.(peer, 'lost'); };
  #show = e => { if (e.persisted) this.#start(); };

  // Returns how many it went out to.
  sendAudio(buf, ids) {
    let sent = 0;
    const far = [];
    for (const id of ids) {
      const seat = this.#seats.get(id);
      if (!seat?.peer || !seat.way) continue;
      if (seat.way === seat.relay) far.push(seat);
      else if (seat.way.sendAudio(buf, farBacklog(this.#delay))) sent++;
      else seat.peer.dropped++;
    }
    if (!far.length) return sent;
    if (this.#line.send('audio', buf, far.map(s => s.id))) return sent + far.length;
    for (const s of far) s.peer.dropped++;
    return sent;
  }

  #seat(id) {
    let seat = this.#seats.get(id);
    if (!seat) this.#seats.set(id, seat = new Seat(id));
    return seat;
  }

  // ---- finding each other

  #onsignal({ from, data }) {
    const { t, boot, n } = data ?? {};
    if (typeof boot !== 'string') return;
    const why = this.#out.get(boot);
    if (why) {
      if (t === 'offer') this.#signal.send(from, { t: 'bye', boot, why });
      return;
    }
    if (t === 'bye') {
      const seat = this.#seats.get(from);
      if (seat?.boot === boot) this.#leave(seat, 'left');
      return;
    }
    if (t !== 'offer' && t !== 'ice') return;
    const seat = this.#seat(from);
    let at = seat.tries.get(boot);
    if (!at) seat.tries.set(boot, at = { n: 0, conn: null, early: [], since: now() });
    if (t === 'ice') {
      const conn = [at.conn, seat.direct].find(c => c?.boot === boot && c.n === n);
      if (conn) conn.addIce(data.c);
      // Relays have different speeds: an address can overtake its offer.
      else if (n > at.n && at.early.length < 40) at.early.push({ n, c: data.c });
    } else if (typeof data.sdp === 'string') this.#onoffer(seat, at, data);
  }

  async #onoffer(seat, at, { boot, n, sdp }) {
    if (n < at.n) return;
    if (n === at.n) {
      // Repeated: our answer got lost, or it is only a copy that took the slow road.
      const c = at.conn;
      if (c?.answeredAt && now() - c.answeredAt > 700) { c.answeredAt = now(); this.#sendAnswer(seat, c); }
      return;
    }
    at.n = n;
    at.since = now();
    at.conn?.close();
    const conn = at.conn = new Conn({
      boot, n, iceServers: this.#iceServers,
      onice: c => this.#signal.send(seat.id, { t: 'ice', boot, n, c }),
    });
    for (const e of at.early.splice(0)) if (e.n === n) conn.addIce(e.c); else if (e.n > n) at.early.push(e);
    conn.onword = (obj, t) => this.#onword(seat, conn, obj, t);
    conn.onclock = (buf, t) => this.#onclock(seat, conn, buf, t);
    conn.onaudio = (buf, t) => this.#onaudio(seat, conn, buf, t);
    conn.ondown = () => {
      if (at.conn === conn) at.conn = null;
      if (seat.direct !== conn) return;
      seat.direct = null;
      if (seat.way !== conn) return;
      seat.way = null;
      // With a relay the satellite may be about to go on there. Otherwise that was it.
      if (!this.#line) this.#leave(seat, 'lost');
    };
    try {
      await conn.accept('offer', sdp);
    } catch (e) {
      console.warn('link: offer refused', e.message);
      conn.close();
      if (at.conn === conn) at.conn = null;
      return;
    }
    if (at.conn === conn) this.#sendAnswer(seat, conn);
  }

  #sendAnswer(seat, { boot, n, sdp }) { this.#signal.send(seat.id, { t: 'answer', boot, n, sdp }); }

  // ---- what comes in, on either way

  #onpipe({ channel, from, data, at }) {
    if (channel === 'ctrl') {
      const { boot } = data ?? {};
      if (typeof boot !== 'string') return;
      const why = this.#out.get(boot);
      if (why) {
        if (data['~'] === 'use') new Relayed(this.#line, [from], boot).bye(why);
        return;
      }
      let seat = this.#seats.get(from);
      if (data['~'] === 'use') {
        seat = this.#seat(from);
        this.#onword(seat, seat.relay?.boot === boot ? seat.relay : new Relayed(this.#line, [from], boot), data, at);
      } else if (seat?.relay?.boot === boot) this.#onword(seat, seat.relay, data, at);
      return;
    }
    const seat = this.#seats.get(from);
    if (!seat?.relay) return;
    if (channel === 'clock') this.#onclock(seat, seat.relay, data, at);
    else this.#onaudio(seat, seat.relay, data, at);
  }

  #onaudio(seat, way, buf, at) {
    if (!seat.peer || way.boot !== seat.boot) return;
    seat.heard = at;
    seat.peer.onaudio?.(buf, at);
  }

  #onclock(seat, way, buf, at) {
    // No answer to somebody who is not attached (any more): the silence tells the satellite to ask again.
    if (!seat.peer || way.boot !== seat.boot) return;
    const beat = readBeat(buf);
    if (beat) {
      way.sendClock(makeBeat(true, seat.talk.got, beat.sent));
      if (seat.way === way) {
        if (beat.rtt) seat.peer.rtt = beat.rtt;
        for (const wire of seat.talk.confirm(beat.got)) way.post(wire);
      }
    } else {
      const pong = this.#answerPing(buf, at);
      if (pong) way.sendClock(pong);
    }
    seat.heard = at;
    this.#look();
  }

  #onword(seat, way, obj, at) {
    const word = obj['~'];
    if (word === 'use') { this.#use(seat, way, obj, at); return; }
    if (!seat.peer || way.boot !== seat.boot) return;
    seat.heard = at;
    if (word === 'bye') this.#leave(seat, 'left');
    else if (seat.talk.take(obj)) seat.peer.oncontrol?.(obj.m);
  }

  // The satellite has chosen this way.
  #use(seat, way, { k, got, talk }, at) {
    if (this.#out.has(way.boot) || (seat.boot === way.boot && k < seat.k)) return; // overtaken by a later choice
    if (seat.boot && seat.boot !== way.boot) {
      // Another page takes the place: usually after a reload, but the old one may be a second tab.
      this.#refuse(seat.boot, 'replaced');
      this.#leave(seat, 'replaced');
    }
    if (way instanceof Conn) {
      if (seat.direct !== way) seat.direct?.close();
      seat.direct = way;
      const tried = seat.tries.get(way.boot);
      if (tried?.conn === way) tried.conn = null;
      way.findPath().catch(() => {});
    } else seat.relay = way;
    seat.boot = way.boot;
    seat.k = k;
    seat.way = way;
    seat.heard = at;
    const isNew = !seat.peer;
    if (isNew) {
      seat.talk = new Talk(randomId());
      seat.peer = new Peer(this, seat);
    } else if (talk === seat.talk.id) seat.talk.confirm(got);
    way.post({ '~': 'ok', k, talk: seat.talk.id, got: seat.talk.got });
    if (isNew) this.onjoin?.(seat.peer);
    else for (const wire of seat.talk.out) way.post(wire);
  }

  // ---- saying goodbye

  #leave(seat, why) {
    const { peer } = seat;
    seat.peer = seat.talk = null;
    if (why !== 'lost') {
      // Lost ones keep their connection: it may come back to life, and then the satellite asks again.
      if (why !== 'left' && seat.way && seat.way === seat.relay) seat.relay.bye(why);
      seat.direct?.bye(why, false);
      seat.direct = seat.relay = null;
      seat.tries.delete(seat.boot);
      seat.boot = null;
    }
    seat.way = null;
    if (!peer) return;
    peer.state = 'closed';
    this.onleave?.(peer, why);
  }

  #refuse(boot, why) {
    this.#out.set(boot, why);
    if (this.#out.size > 200) this.#out.delete(this.#out.keys().next().value);
  }

  _kick(peer) {
    const seat = this.#seats.get(peer.id);
    if (seat?.peer !== peer) return;
    this.#refuse(seat.boot, 'kicked');
    this.#signal.send(peer.id, { t: 'bye', boot: seat.boot, why: 'kicked' });
    this.#leave(seat, 'kicked');
  }

  // Runs from the timer and also from whatever comes in, because the timer of a background tab is not to be trusted.
  #look = () => {
    const t = now(), gap = t - this.#looked;
    if (gap < LOOK_MS * 0.9) return;
    this.#looked = t;
    const paths = t - this.#pathsAt > PATH_EVERY_MS;
    if (paths) this.#pathsAt = t;
    for (const [id, seat] of [...this.#seats]) {
      // After a sleep of this computer everybody looks silent. They get a moment.
      if (gap > GONE_MS) seat.heard = Math.max(seat.heard, t - GONE_MS / 2);
      if (seat.peer && t - seat.heard > GONE_MS) this.#leave(seat, 'lost');
      if (paths) seat.direct?.findPath().catch(() => {});
      for (const [boot, at] of seat.tries) {
        if (t - at.since < PENDING_MS) continue;
        at.conn?.close();
        at.conn = null;
        if (seat.boot !== boot) seat.tries.delete(boot);
      }
      if (!seat.peer && !seat.direct && t - seat.heard > PENDING_MS
        && [...seat.tries.values()].every(at => !at.conn && t - at.since > PENDING_MS)) this.#seats.delete(id);
    }
  };
}

// ---- satellite

export class SatLink {
  state = 'searching';
  why = null;
  rtt = null;
  onstate = null; oncontrol = null; onaudio = null; onclock = null;
  #signal; #iceServers;
  #relayTo; #line = null; #relay = null; #relayAt = 0;
  #boot = randomId(); #n = 0;
  #k = 0; #chosen = 0;      // the last choice asked for, the last one the host agreed to
  #talk = null;
  #way = null;              // the one in use: #direct or #relay
  #direct = null;           // open, but maybe silent and not in use
  #next = null;             // the attempt under way
  #callAt = 0; #callGap = 0;
  #fails = 0; #retryAt = 0;
  #heard = 0;               // anything, on any way
  #wasOpen = false;
  #timer = 0; #ticked = 0; #beatAt = 0; #pathAt = 0;
  #delay = 1000; #dropped = 0;

  constructor({ signal, room, id, relay = SOUND_RELAY, iceServers = ICE_SERVERS, openPipe = loadPipe }) {
    this.#signal = signal;
    this.#iceServers = iceServers;
    this.#relayTo = relay && room ? { options: { url: relay, room, role: 'sat', id }, openPipe } : null;
    signal.onmessage = m => this.#onsignal(m);
    addEventListener('pagehide', this.#hide);
    addEventListener('pageshow', this.#show);
    addEventListener('online', this.#wake);
    document.addEventListener('visibilitychange', this.#wake);
    navigator.connection?.addEventListener?.('change', this.#wake); // from the Wi-Fi to the mobile network and back
    this.#start();
  }

  get path() { return this.#way?.path ?? 'unknown'; }

  send(obj) {
    if (this.state !== 'open') return false;
    const wire = this.#talk.add(obj);
    this.#way?.post(wire);
    return true;
  }

  sendClock(buf) { this.#way?.sendClock(buf); }

  set delay(ms) {
    this.#delay = ms;
    if (this.#line) this.#line.hold = farBacklog(ms);
  }

  sendAudio(buf) {
    const way = this.#way;
    const isOut = !!way && this.state === 'open'
      && (way === this.#relay ? this.#line.send('audio', buf, 'host') : way.sendAudio(buf, farBacklog(this.#delay)));
    if (!isOut) this.#dropped++;
    return isOut;
  }
  get waiting() { return (this.#way === this.#relay ? this.#line?.waiting : this.#way?.waiting) ?? 0; }
  get dropped() { return this.#dropped + (this.#line?.dropped ?? 0); }

  close() { this.#end('left'); }

  #set(state) {
    if (this.state === state) return;
    this.state = state;
    this.onstate?.(state);
  }

  // Nothing works right now.
  #trouble() { return this.#wasOpen ? 'lost' : 'searching'; }

  #start() {
    this.#ticked = now();
    this.#relayAt = this.#ticked + RELAY_AFTER_MS;
    this.#fails = this.#retryAt = 0;
    this.#timer = setInterval(this.#tick, TICK_MS);
    this.#attempt();
  }

  #end(why) {
    if (this.state === 'closed') return;
    clearInterval(this.#timer);
    removeEventListener('pagehide', this.#hide);
    removeEventListener('pageshow', this.#show);
    removeEventListener('online', this.#wake);
    document.removeEventListener('visibilitychange', this.#wake);
    navigator.connection?.removeEventListener?.('change', this.#wake);
    if (why === 'left') this.#signal.send('host', { t: 'bye', boot: this.#boot });
    this.#signal.onmessage = null;
    this.#drop(why, false);
    this.why = why;
    this.#set('closed');
  }

  #drop(why, atOnce) {
    if (this.#way && this.#way === this.#relay) this.#relay.bye(why);
    this.#direct?.bye(why, atOnce);
    this.#next?.close();
    this.#line?.close();
    this.#way = this.#direct = this.#next = this.#relay = this.#line = null;
  }

  #hide = () => {
    clearInterval(this.#timer);
    this.#drop('away', true);
  };

  // Back from the back/forward cache. In the meantime another page may have had this place, so this counts as a new one.
  #show = e => {
    if (!e.persisted || this.state === 'closed') return;
    clearInterval(this.#timer);
    this.#boot = randomId();
    this.#n = this.#k = this.#chosen = 0;
    this.#set(this.#trouble());
    this.#start();
  };

  // The phone was picked up again, or the network changed: do not wait for the next turn.
  #wake = () => { if (document.visibilityState === 'visible' && now() - this.#ticked >= 100) this.hurry(); };

  hurry() {
    if (this.state === 'closed') return;
    // Whoever answered this one may not be there any more.
    if (this.#next?.answeredAt && !this.#next.isOpen) { this.#next.close(); this.#next = null; }
    this.#fails = this.#retryAt = this.#callAt = 0;
    this.#callGap = CALL_MS[0];
    this.#tick();
  }

  // ---- the slow heartbeat of it all

  #tick = () => {
    const t = now(), gap = t - this.#ticked;
    this.#ticked = t;
    const ways = [this.#relay, this.#direct].filter(Boolean); // the direct one is asked last and so preferred
    // This device slept, so of course nothing was heard. Whatever is still alive answers within a moment.
    if (gap > SILENT_MS) {
      this.#beatAt = 0;
      for (const w of ways) w.heard = Math.max(w.heard, t - SILENT_MS + 2 * TICK_MS);
      this.#heard = Math.max(this.#heard, t - SILENT_MS + 2 * TICK_MS);
    }
    if (t - this.#beatAt > BEAT_MS - TICK_MS / 4) {
      this.#beatAt = t;
      for (const w of new Set([this.#way, this.#direct])) w?.sendClock(makeBeat(false, this.#talk.got, t, this.rtt ?? 0));
    }
    if (t - this.#pathAt > PATH_EVERY_MS) {
      this.#pathAt = t;
      this.#direct?.findPath().catch(() => {});
    }

    const isFine = this.#way && t - this.#way.heard < SILENT_MS;
    if (!isFine) {
      if (this.#relayTo && (this.#way || t >= this.#relayAt)) this.#openLine();
      for (const w of ways) if (t - w.askedAt >= BEAT_MS && (w === this.#direct || this.#line.isUp)) this.#ask(w);
      if (this.state === 'open' && t - this.#heard > LOST_MS) this.#set('lost');
    } else if (this.#way === this.#relay && this.#direct && t - this.#direct.heard < SILENT_MS
      && t - this.#direct.steadyFrom > STEADY_MS && t - this.#direct.askedAt >= BEAT_MS) this.#ask(this.#direct);

    const a = this.#next;
    if (!a) {
      const isCovered = this.#direct && t - this.#direct.heard < SILENT_MS;
      if (!isCovered && t >= this.#retryAt) this.#attempt();
    } else if (a.k) {
      if (t - a.askedAt > SILENT_MS) this.#giveUp(a);
    } else if (a.answeredAt) {
      if (t - a.answeredAt > CONNECT_MS) this.#giveUp(a);
    } else if (t - a.born > (isFine ? CONNECT_MS : CALL_FRESH_MS)) this.#giveUp(a);
    else if (a.sdp && t >= this.#callAt) this.#call(t);
  };

  // ---- the direct way

  async #attempt() {
    const boot = this.#boot, n = ++this.#n;
    const conn = this.#next = new Conn({
      boot, n, iceServers: this.#iceServers,
      onice: c => { if (this.#next === conn) this.#signal.send('host', { t: 'ice', boot, n, c }); },
    });
    conn.onopen = () => {
      if (this.#next !== conn) return;
      conn.onword = (obj, at) => this.#onword(conn, obj, at);
      conn.onclock = (buf, at) => this.#onclock(conn, buf, at);
      conn.onaudio = (buf, at) => this.#onaudio(conn, buf, at);
      this.#ask(conn);
    };
    conn.ondown = () => this.#ondown(conn);
    try { await conn.offer(); } catch { return; } // closed in the meantime
    if (this.#next !== conn) return;
    this.#callGap = CALL_MS[0];
    this.#call(now());
  }

  #call(t) {
    const { boot, n, sdp } = this.#next;
    this.#signal.send('host', { t: 'offer', boot, n, sdp });
    this.#callAt = t + this.#callGap - TICK_MS / 4; // a tick that comes a little early still counts
    this.#callGap = Math.min(this.#callGap * 2, CALL_MS[1]);
  }

  #onsignal({ data }) {
    if (data?.boot !== this.#boot) return;
    if (data.t === 'bye') { this.#end(data.why); return; }
    const a = this.#next;
    if (!a || data.n !== a.n) return;
    if (data.t === 'ice') a.addIce(data.c);
    if (data.t === 'answer' && !a.answeredAt && a.pc.signalingState === 'have-local-offer') {
      a.accept('answer', data.sdp).catch(() => this.#giveUp(a));
      if (this.state === 'searching') this.#set('connecting');
    }
  }

  #giveUp(conn) {
    conn.close();
    if (this.#next !== conn) return;
    this.#next = null;
    const isFine = this.#way && now() - this.#way.heard < SILENT_MS;
    const waits = isFine ? RETRY_BESIDE_MS : RETRY_MS;
    this.#retryAt = now() + waits[Math.min(this.#fails++, waits.length - 1)];
    // It was asked but never answered: the host may think that is the way now.
    if (conn.k && this.#way) this.#ask(this.#way);
    if (!isFine && this.state !== 'open') this.#set(conn.answeredAt ? 'blocked' : this.#trouble());
  }

  #ondown(conn) {
    if (this.#next === conn) { this.#giveUp(conn); return; }
    if (this.#direct !== conn) return;
    this.#direct = null;
    if (now() - conn.born > PROVEN_MS) this.#fails = 0;
    this.#retryAt = this.#fails ? now() + RETRY_MS[0] : 0;
    if (this.#way !== conn) return;
    this.#way = null;
    this.#relayAt = Math.min(this.#relayAt, now());
    if (!this.#relayTo) this.#set('lost');
    this.#tick();
  }

  // ---- the way through the relay

  #openLine() {
    if (this.#line) return;
    this.#line = new Line(this.#relayTo.options, this.#relayTo.openPipe, {
      onmessage: m => this.#onpipe(m),
      onpeers: () => {
        // The host came: ask at once. It went: maybe only to come back as a new page that does not know us.
        if (!this.#line?.isUp) this.#relay.heard = 0;
        this.#tick();
      },
    });
    this.#line.hold = farBacklog(this.#delay);
    this.#relay = new Relayed(this.#line, 'host', this.#boot);
  }

  #onpipe({ channel, data, at }) {
    const way = this.#relay;
    if (!way) return;
    if (channel === 'audio') this.#onaudio(way, data, at);
    else if (channel === 'clock') this.#onclock(way, data, at);
    else if (data?.boot === this.#boot) this.#onword(way, data, at);
  }

  // ---- choosing

  #ask(way) {
    way.k = ++this.#k;
    way.askedAt = now();
    way.post({ '~': 'use', k: way.k, talk: this.#talk?.id, got: this.#talk?.got ?? 0 });
  }

  #onok(way, { k, talk, got }) {
    if (k !== way.k || k < this.#chosen) return;
    this.#chosen = k;
    if (way === this.#next) {
      this.#next = null;
      this.#direct?.close();
      this.#direct = way;
      way.findPath().catch(() => {});
    }
    this.#way = way;
    if (this.#talk?.id !== talk) {
      // The host does not know us (any more): both sides start over, and the session hears about it.
      if (this.state === 'open') this.#set('lost');
      this.#talk = new Talk(talk);
    } else {
      this.#talk.confirm(got);
      for (const wire of this.#talk.out) way.post(wire);
    }
    this.#wasOpen = true;
    this.#beatAt = 0;
    this.#set('open');
  }

  // ---- what comes in, on either way

  #hear(way, at) {
    if (at - way.heard > SILENT_MS) way.steadyFrom = at;
    way.heard = this.#heard = at;
  }

  // Taken from every way: when it changes, some packets come twice and none is missing.
  #onaudio(way, buf, at) {
    this.#hear(way, at);
    this.onaudio?.(buf, at);
  }

  #onclock(way, buf, at) {
    this.#hear(way, at);
    const beat = readBeat(buf);
    if (!beat) { this.onclock?.(buf, at); return; }
    if (way !== this.#way) return;
    this.rtt = at - beat.sent;
    for (const wire of this.#talk.confirm(beat.got)) way.post(wire);
  }

  #onword(way, obj, at) {
    const word = obj['~'];
    if (word === 'bye') { this.#onbye(way, obj.why); return; }
    this.#hear(way, at);
    if (word === 'ok') this.#onok(way, obj);
    else if (this.#talk?.take(obj)) this.oncontrol?.(obj.m);
  }

  #onbye(way, why) {
    if (why === 'kicked' || why === 'replaced') { this.#end(why); return; }
    // The host's page is closing or reloading.
    if (way !== this.#way) { way.close?.(); this.#ondown(way); return; }
    way.close?.();
    if (way === this.#direct) this.#direct = null;
    this.#way = null;
    this.#fails = this.#retryAt = 0;
    this.#relayAt = now() + SILENT_MS;
    this.#set('lost');
    this.#tick();
  }
}

// ---- which way do the packets take?

const isPrivate = a => /^(10|127)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^169\.254\.|^f[cd]|^fe[89ab]|^::1$/i.test(a);

function isSameNet(a, b) {
  if (!a.includes(':') || !b.includes(':')) return a === b; // the same address outside = behind the same router
  const net = x => {
    const [head, tail] = x.split('::');
    const left = head.split(':'), right = tail ? tail.split(':') : [];
    if (tail !== undefined) while (left.length + right.length < 8) left.push('0');
    return [...left, ...right].slice(0, 4).map(h => parseInt(h || '0', 16)).join();
  };
  return net(a) === net(b);
}

// Exported for the tests. Browsers hide local addresses (empty, or a name ending in .local) unless the page may use the
// microphone, so the kinds of the two ends have to tell it: our own end is only 'host' when no router rewrote it.
export function pathOf(stats) {
  const all = [...stats.values()];
  const chosen = all.find(s => s.type === 'transport' && s.selectedCandidatePairId)?.selectedCandidatePairId;
  const pair = chosen ? stats.get(chosen)
    : all.find(s => s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded')));
  const here = stats.get(pair?.localCandidateId), there = stats.get(pair?.remoteCandidateId);
  if (!here || !there) return 'unknown';
  if (here.candidateType === 'relay' || there.candidateType === 'relay') return 'internet';
  const address = there.address ?? there.ip ?? '';
  if (!address || address.endsWith('.local')) {
    return here.candidateType === 'host' || there.candidateType === 'host' ? 'direct' : 'internet';
  }
  if (isPrivate(address)) return 'direct';
  const mine = all.filter(s => s.type === 'local-candidate').map(s => s.address ?? s.ip ?? '').filter(Boolean);
  return mine.some(a => isSameNet(a, address)) ? 'direct' : 'internet';
}
