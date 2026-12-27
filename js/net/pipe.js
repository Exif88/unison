// The second way for sound: through our own relay (relay/relay.py), when two devices cannot reach each other directly.
//
//   openPipe({ url, room, role: 'host'|'sat', id }) → pipe      url = SOUND_RELAY, the address that ends in /mqtt
//   pipe.send(channel, data, to) → sent?     channel 'ctrl' (object) | 'audio' | 'clock' (ArrayBuffer). Both sides may
//                                            send sound: a satellite that plays sends it to the host
//                                            to = [ids] or an id; for a satellite always 'host'
//                                            false: not connected, or none of them is there. Nothing is kept for later
//   pipe.onmessage = ({ channel, from, data, at }) => {}        at = now() taken first thing on arrival
//   pipe.state, pipe.onstate = state => {}   'connecting' | 'open' | 'lost' (keeps trying) | 'closed'
//   pipe.why                                 'full' (the relay is at its limits; it keeps trying) | 'replaced' (another
//                                            page took this place; closed for good) | null
//   pipe.peers, pipe.onpeers = ids => {}     who is connected to the relay right now: for the host its satellites, for a
//                                            satellite the host's id or nothing
//   pipe.hold = 150                          ms a piece of sound may wait for a slow receiver before it is dropped.
//                                            More when the room's delay is long: what comes in time is worth sending
//   pipe.buffered, pipe.waiting              bytes, and ms of sound, waiting here
//   pipe.dropped                             sound thrown away here because the way out was blocked
//   pipe.close()
//
// Sound arrives without the copy of the packet before it (packet.js, prev): TCP loses nothing, and mobile data costs.
//
// On the wire, first byte = kind:
//   to the relay    text {room, pass, role, id} once, then
//                   0 ctrl | 2 clock:  receivers u16 (bit = seat), sealed        1 audio:  receivers u16, ms u8, hold/10 u8, sealed
//                   3 ack:  sound messages received so far u32                   4 beat, answered with the same
//   from the relay  text {members: [[seat, id], …], up: 1} on every change, and
//                   0 ctrl | 1 audio | 2 clock:  seat of the sender u8, sealed   3 ack    4 beat
// Sealed sound = one or two packets, each with its length (u16) in front.
//
// A relay from before 27 December 2026 does not say `up` and hangs up on a satellite that sends sound. Small things it does
// pass on, 30 kB a second, and Opus fits in there: so to such a relay the sound of a satellite goes as kind 2, with a 1 in
// front of what is sealed. PCM does not fit, and nothing confirms what has arrived, so it is the way out only until the
// relay is replaced.
import { now } from '../time.js';
import { withoutPrev } from './packet.js';
import { deriveRoom, sealBytes, unsealBytes } from './crypto.js';

const CHANNELS = ['ctrl', 'audio', 'clock'];
const AUDIO = 1, CLOCK = 2, ACK = 3, BEAT = 4;
const WHY = { 4001: 'replaced', 4002: 'full' };

const TICK_MS = 500;
const SILENT_MS = 1400;        // no answer after three ticks: a phone that changed cells has a dead connection
const CONNECT_MS = 6000;
const RETRY_MS = [0, 500, 1000, 2000, 4000, 8000];
const FULL_MS = 10_000;
const STEADY_MS = 1000;        // open for this long = the next loss starts again without a wait
const NARROW_BYTES = 420;      // the most one such message of 20 ms may have: with it, the clock still gets through
const ACK_MS = 50;             // the relay is told this often what has arrived
const PAIR_MS = 25;            // the second packet of a pair does not come any more
const LITTLE_MS = 100;
const WINDOW_MS = 160;         // sound on the way beyond the pure travel time: ACK_MS and some jitter
const TRAVEL_MAX_MS = 600;
const STILL_MS = 300;          // confirmed this recently = it is not a hole, things do arrive
const EMPTY_EVERY_MS = 4000;

const text = new TextEncoder();

function message(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const u32 = n => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255];

// TCP keeps everything and delivers it late, and what is once handed over cannot be taken back, neither from the system
// nor from the proxies on the way. So no more sound goes out than can be on its way at one time; the receiver says what
// has arrived. The rest waits here, where the oldest can still be thrown away. relay.py does the same towards each
// receiver.
export class Flow {
  dropped = 0;
  #write;
  #waiting = [];               // { data, ms of sound, hold, at }
  #way = []; #onWay = 0;       // { n, at, ms }, and their ms together
  #count = 0; #ackAt = 0;
  #travel = TRAVEL_MAX_MS;     // there and back, the quickest since it was last measured on an empty road
  #emptying = false; #emptiedAt = 0;

  constructor(write) { this.#write = write; }

  push(data, ms, hold) {
    this.#waiting.push({ data, ms, hold, at: now() });
    this.#pump();
  }

  acked(count) {
    const t = this.#ackAt = now();
    let last = null;
    while (this.#way.length && this.#way[0].n <= count) {
      last = this.#way.shift();
      this.#onWay -= last.ms;
    }
    if (last) this.#travel = Math.min(this.#travel, t - last.at);
    this.#pump();
  }

  get bytes() { return this.#waiting.reduce((n, m) => n + m.data.length, 0); }
  get ms() { return this.#waiting.reduce((n, m) => n + m.ms, 0); }

  #pump() {
    const t = now();
    while (this.#waiting.length && t - this.#waiting[0].at > this.#waiting[0].hold) {
      this.#waiting.shift();
      this.dropped++;
      // Things arrive, but not fast enough. Either the road got longer or it is too thin, and only an empty road tells
      // which: let it run empty once and measure again. That costs little, sound is being lost anyway.
      if (t - this.#ackAt < STILL_MS && t - this.#emptiedAt > EMPTY_EVERY_MS) {
        this.#emptying = true;
        this.#emptiedAt = t;
      }
    }
    if (this.#emptying) {
      if (this.#onWay > ACK_MS) return;
      this.#emptying = false;
      this.#travel = TRAVEL_MAX_MS;
    }
    const most = this.#travel + WINDOW_MS;
    while (this.#waiting.length) {
      // Little on the way is always fine: after a pause the last ones are old, but only confirmed a little late.
      // Twice as much, because the host may send two formats at once.
      if (this.#onWay > LITTLE_MS && t - this.#way[0].at > most || this.#onWay > most * 2) return;
      const { data, ms } = this.#waiting.shift();
      this.#way.push({ n: ++this.#count, at: t, ms });
      this.#onWay += ms;
      this.#write(data);
    }
  }
}

export function openPipe({ url, room: code, role, id }) {
  const label = (channel, who, whoId) => `${channel} ${who} ${whoId}`;
  const mine = CHANNELS.map(c => label(c, role, id));
  const other = role === 'host' ? 'sat' : 'host';

  let room = null, ws = null, flow = null, timer = 0, ticker = 0;
  let fails = 0, openAt = 0, triedAt = 0, asked = 0, tickedAt = 0;
  let members = new Map();     // id → seat
  let isNarrow = false, narrowDropped = 0; // an old relay, and we are a satellite
  let names = [];              // seat → id, also of those who have just left: their last words may still be on the way
  let heard = 0, ackedAt = 0, ackTimer = 0, droppedBefore = 0;
  const held = new Map();      // receivers → a packet waiting for its partner
  // Sealing takes a moment and must not change the order within a channel. Channels do not wait for each other.
  const sealing = CHANNELS.map(() => Promise.resolve());
  let opening = Promise.resolve();

  const pipe = {
    state: 'connecting', why: null, peers: [], hold: 150,
    onmessage: null, onstate: null, onpeers: null,
    get buffered() { return (ws?.bufferedAmount ?? 0) + (flow?.bytes ?? 0); },
    get waiting() { return flow?.ms ?? 0; },
    get dropped() { return droppedBefore + narrowDropped + (flow?.dropped ?? 0); },

    send(channel, data, to) {
      const kind = CHANNELS.indexOf(channel);
      if (kind < 0) throw new Error('No such channel: ' + channel);
      const mask = pipe.state === 'open' ? receivers(to) : 0;
      if (!mask) return false;
      if (now() - tickedAt > TICK_MS) tick(); // the timers of a hidden page are slow, sound is not
      if (kind === AUDIO) pair(data, mask);
      else post(kind, [kind, mask >> 8, mask & 255], channel === 'ctrl' ? text.encode(JSON.stringify(data)) : new Uint8Array(data));
      return true;
    },

    close() {
      if (pipe.state === 'closed') return;
      // The last words are still being sealed.
      Promise.all(sealing).then(() => drop());
      finish();
    },
  };

  function set(state) {
    if (pipe.state === state) return;
    pipe.state = state;
    pipe.onstate?.(state);
  }

  // ---- out

  function receivers(to) {
    if (role === 'sat') return members.size ? 1 : 0; // the relay knows only one place for what a satellite says
    let mask = 0;
    for (const one of [to].flat()) if (members.has(one)) mask |= 1 << members.get(one);
    return mask;
  }

  function post(kind, head, body, ms) {
    const to = ws, road = flow, { hold } = pipe;
    sealing[kind] = sealing[kind].then(async () => {
      const data = message(head, await sealBytes(room, body, mine[kind]));
      if (to?.readyState !== 1) return;
      if (kind === AUDIO) road.push(data, ms, hold); else to.send(data);
    });
  }

  // Two packets of 10 ms in one message: half as many messages to seal, send and receive, and 40 kbit/s less in
  // headers on a phone's data plan. The first one waits for the second.
  function pair(data, mask) {
    const bytes = new Uint8Array(withoutPrev(data));
    const ms = new DataView(data).getUint16(16, true) / 48 || 10; // see packet.js: frames
    const t = now();
    const slot = held.get(mask) ?? { first: null, ms: 0, at: 0, timer: 0 };
    held.set(mask, slot);
    const together = t - slot.at < 3; // came right behind the one before: they travel in bursts, wait for the next burst
    slot.at = t;
    if (slot.first) {
      clearTimeout(slot.timer);
      const { first } = slot;
      slot.first = null;
      sound(mask, [first, bytes], slot.ms + ms);
    } else if (ms > 10 || together) sound(mask, [bytes], ms);
    else {
      slot.first = bytes;
      slot.ms = ms;
      slot.timer = setTimeout(() => { held.delete(mask); sound(mask, [bytes], ms); }, PAIR_MS);
    }
  }

  function sound(mask, packets, ms) {
    const body = packets.flatMap(p => [[p.length >> 8, p.length & 255], p]);
    if (isNarrow) {
      const data = message([AUDIO], ...body);
      if (data.length > NARROW_BYTES || ws.bufferedAmount > NARROW_BYTES * pipe.hold / 20) narrowDropped++;
      else post(CLOCK, [CLOCK, 0, 1], data);
      return;
    }
    const hold = Math.min(255, Math.round(pipe.hold / 10));
    post(AUDIO, [AUDIO, mask >> 8, mask & 255, Math.min(255, Math.round(ms)), hold], message(...body), ms);
  }

  // ---- in

  async function take(kind, seat, body, at) {
    const from = names[seat];
    if (from === undefined || !CHANNELS[kind]) return;
    const plain = unsealBytes(room, body, label(CHANNELS[kind], other, from));
    // Only the order of ctrl matters.
    if (kind === 0) await (opening = opening.then(() => plain));
    const data = await plain;
    if (!data || pipe.state === 'closed') return;
    const view = new DataView(data);
    const isSound = kind === AUDIO || kind === CLOCK && data.byteLength > 1 && view.getUint8(0) === AUDIO;
    const tell = d => pipe.onmessage?.({ channel: isSound ? 'audio' : CHANNELS[kind], from, data: d, at });
    if (kind === 0) {
      try { tell(JSON.parse(new TextDecoder().decode(data))); } catch (e) { console.warn('pipe', e); }
    } else if (isSound) {
      for (let i = kind === AUDIO ? 0 : 1; i + 2 <= data.byteLength;) {
        const end = i + 2 + view.getUint16(i);
        tell(data.slice(i + 2, end));
        i = end;
      }
    } else tell(data);
  }

  function ack() {
    clearTimeout(ackTimer);
    ackTimer = 0;
    ackedAt = now();
    if (ws?.readyState === 1) ws.send(message([ACK], u32(heard)));
  }

  function onbytes(b, at) {
    if (b[0] === ACK) flow.acked(new DataView(b.buffer).getUint32(1));
    else if (b[0] === BEAT) return;
    else {
      if (b[0] === AUDIO) {
        heard++;
        if (at - ackedAt >= ACK_MS) ack(); else ackTimer ||= setTimeout(ack, ACK_MS);
      }
      take(b[0], b[1], b.subarray(2), at);
    }
  }

  function onmembers({ members: list, up }) {
    isNarrow = role === 'sat' && !up;
    members = new Map(list.map(([seat, who]) => [who, seat]));
    for (const [seat, who] of list) names[seat] = who;
    pipe.peers = [...members.keys()];
    if (pipe.state !== 'open') {
      openAt = now();
      pipe.why = null;
      set('open');
    }
    pipe.onpeers?.(pipe.peers);
  }

  // ---- the connection

  function connect() {
    clearTimeout(timer);
    triedAt = now();
    openAt = 0;
    members = new Map();
    names = [];
    heard = ackedAt = 0;
    const one = ws = new WebSocket(new URL('sound', url).href, 'unison-sound');
    one.binaryType = 'arraybuffer';
    flow = new Flow(data => { if (one.readyState === 1) one.send(data); });
    one.onopen = () => one.send(JSON.stringify({ room: room.topic, pass: room.pass, role, id }));
    one.onmessage = e => {
      const at = now();
      asked = 0;
      if (typeof e.data === 'string') onmembers(JSON.parse(e.data));
      else onbytes(new Uint8Array(e.data), at);
    };
    one.onclose = e => lost(WHY[e.code]);
  }

  // Lets go of the socket without waiting for its goodbye: on a dead connection that takes a minute.
  function drop() {
    if (!ws) return;
    droppedBefore += flow.dropped;
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
    ws = flow = null;
    clearTimeout(ackTimer);
    ackTimer = 0;
    for (const slot of held.values()) clearTimeout(slot.timer);
    held.clear();
  }

  function lost(why = null) {
    drop();
    if (pipe.state === 'closed') return; // while the last words were going out
    pipe.why = why;
    pipe.peers = [];
    if (why === 'replaced') { finish(); return; }
    if (openAt && now() - openAt > STEADY_MS) fails = 0;
    openAt = 0;
    const wait = why === 'full' ? FULL_MS : RETRY_MS[Math.min(fails++, RETRY_MS.length - 1)];
    timer = setTimeout(connect, wait * (0.8 + Math.random() * 0.4));
    if (pipe.state === 'open') set('lost');
  }

  function tick() {
    const t = tickedAt = now();
    if (!openAt) {
      if (ws && t - triedAt > CONNECT_MS) lost();
      return;
    }
    if (asked && t - asked > SILENT_MS) { lost(); return; }
    asked ||= t;
    ws.send(new Uint8Array([BEAT]));
  }

  // The network is back, or somebody picked the phone up again: an open connection has to prove itself faster than
  // usual, and nobody waits for the next attempt.
  const wake = () => {
    fails = 0;
    if (openAt) {
      tick();
      if (openAt) asked = Math.min(asked, now() - SILENT_MS + TICK_MS);
    } else if (room && now() - triedAt > 1000) { drop(); connect(); }
  };
  const seen = () => { if (document.visibilityState === 'visible') wake(); };

  function finish() {
    clearTimeout(timer);
    clearInterval(ticker);
    if (typeof document === 'object') {
      document.removeEventListener('visibilitychange', seen);
      removeEventListener('online', wake);
    }
    pipe.peers = [];
    set('closed');
  }

  if (typeof document === 'object') {
    document.addEventListener('visibilitychange', seen);
    addEventListener('online', wake);
  }
  ticker = setInterval(tick, TICK_MS);
  deriveRoom(code).then(r => {
    room = r;
    if (pipe.state !== 'closed') connect();
  });
  return pipe;
}
