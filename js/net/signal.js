// Finding each other without a server of our own: short encrypted messages through several public meeting points at once.
//
//   openSignal({ room, role: 'host'|'sat', id, relays? }) → signal
//   signal.send(to, data)                    to = a device's id, 'host', or '*' for everybody in the room
//   signal.role                              may change: a satellite that carries on as the host hears what is for the host
//   signal.onmessage = ({ from, data }) => {}
//   signal.onstate = ({ up, total, relays: [{ url, state }] }) => {}     state: 'connecting' | 'up' | 'waiting'
//   signal.close()                           what was sent just before still goes out
//
// Everything goes to every relay, so two devices meet as soon as they share one that works. A message waits until a
// relay is up, and one that comes up a little later gets the recent ones too: the other side may be reachable only there.
// Messages can overtake each other, because every relay has its own speed.
import { RELAYS } from '../config.js';
import { MqttClient } from './mqtt.js';
import { deriveRoom, seal, unseal } from './crypto.js';

const RESEND_MS = 20_000;  // how long a message is still handed to relays that come up later
const STALE_MS = 30_000;   // more than RESEND_MS
const KEEP = 48;           // messages waiting at most; the newest win
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15_000, 30_000];
const STEADY_MS = 20_000;  // up for this long = a good connection, the next loss starts again with a short wait
const MAX_BYTES = 32 * 1024; // the limit of our own relay; an offer has 1 to 6 kB

const randomId = () => crypto.randomUUID().replaceAll('-', '');

// Decides which messages are for us and new. Reads me.role each time: it may change. Exported for the tests.
export function createFilter(me) {
  const { id, session } = me;
  const seen = new Set();
  const best = new Map(); // sender's session → the smallest [wall, page] time differences so far
  const remember = (map, limit) => { if (map.size > limit) map.delete(map.keys().next().value); };

  return function accept(m, wall = Date.now(), page = performance.now()) {
    if (!m || typeof m.id !== 'string' || !Array.isArray(m.time)) return false;
    // By session, not by device id: a host and a satellite in two tabs of one browser may share the id.
    if (m.session === session) return false;
    if (m.to !== id && m.to !== '*' && !(m.to === 'host' && me.role === 'host')) return false;
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    remember(seen, 1000);
    // Clocks can be minutes apart, so a time says nothing by itself. But within one session the difference between
    // their clock and ours stays the same, and whatever comes much later than the quickest one was held up on the way
    // (or is played back by somebody watching). Two clocks, because each has a flaw: the wall clock gets corrected,
    // the page's clock stands still while a phone sleeps. Only when both say late, it is late.
    const late = [wall - m.time[0], page - m.time[1]];
    const b = best.get(m.session);
    if (!b) { best.set(m.session, late); remember(best, 200); return true; }
    const stale = late.every((ms, i) => ms > b[i] + STALE_MS);
    // In time by the other clock, so this one has jumped: go on from where it is now.
    for (const i of [0, 1]) b[i] = !stale && late[i] > b[i] + STALE_MS ? late[i] : Math.min(b[i], late[i]);
    return !stale;
  };
}

class Relay {
  state = 'connecting';
  mqtt = null;
  #fails = 0; #timer = 0; #tried = 0; #upAt = 0; #room; #hooks;

  constructor(url, hooks) { this.url = url; this.#hooks = hooks; }

  start(room) { this.#room = room; this.#connect(); }

  async #connect() {
    clearTimeout(this.#timer);
    this.#tried = Date.now();
    this.#upAt = 0;
    this.#set('connecting');
    const mqtt = this.mqtt = new MqttClient(this.url);
    mqtt.onmessage = (topic, bytes) => { if (topic === this.#room.topic) this.#hooks.onbytes(bytes); };
    mqtt.onclose = () => this.#lost();
    try {
      await mqtt.open();
      await mqtt.subscribe(this.#room.topic);
    } catch { return; } // onclose has already seen to it
    this.#upAt = Date.now();
    this.#set('up');
  }

  #lost() {
    if (this.#upAt && Date.now() - this.#upAt > STEADY_MS) this.#fails = 0;
    const wait = BACKOFF_MS[Math.min(this.#fails++, BACKOFF_MS.length - 1)];
    // Spread out, so a room full of devices does not come back in the same instant.
    this.#timer = setTimeout(() => this.#connect(), wait * (0.7 + Math.random() * 0.6));
    this.#set('waiting');
  }

  // The network is back or somebody is looking at the page again: no more waiting, and check what looks connected.
  wake() {
    if (this.state === 'up') this.mqtt.probe();
    if (this.state !== 'waiting') return;
    this.#fails = 0;
    clearTimeout(this.#timer); // but never more than one attempt a second, however often this is called
    this.#timer = setTimeout(() => this.#connect(), Math.max(0, this.#tried + 1000 - Date.now()));
  }

  stop() {
    clearTimeout(this.#timer);
    this.mqtt?.close();
  }

  #set(state) {
    this.state = state;
    this.#hooks.onchange(this);
  }
}

export function openSignal({ room: code, role, id, relays: urls = RELAYS }) {
  if (!globalThis.crypto?.subtle) throw new Error('This page needs https.');
  const session = randomId();
  const me = { id, role, session };
  const accept = createFilter(me);
  const outbox = new Set();
  let room = null, closing = false, told = '', work = Promise.resolve();

  const signal = {
    get role() { return me.role; },
    set role(is) { me.role = is; },
    onmessage: null,
    onstate: null,
    send(to, data) {
      if (closing) return;
      if (JSON.stringify(data).length > MAX_BYTES * 0.9) throw new Error('Too much for one message.');
      outbox.add({ id: randomId(), to, data, at: 0, bytes: null, via: new Set() });
      if (outbox.size > KEEP) outbox.delete(outbox.values().next().value);
      flush();
    },
    close() {
      if (closing) return;
      flush();
      closing = true;
      work.finally(() => { for (const r of relays) r.stop(); });
      if (typeof document === 'object') {
        document.removeEventListener('visibilitychange', seen);
        removeEventListener('online', wake);
      }
    },
  };

  const relays = [...new Set(urls)].map(url => new Relay(url, {
    async onbytes(bytes) {
      if (bytes.length > MAX_BYTES) return;
      const m = await unseal(room, bytes);
      if (!closing && accept(m)) signal.onmessage?.({ from: m.from, data: m.data });
    },
    onchange(relay) {
      if (relay.state === 'up') flush();
      // What it was given last may have been lost with it.
      else for (const m of outbox) m.via.delete(relay);
      tell();
    },
  }));

  function tell() {
    const list = relays.map(r => ({ url: r.url, state: r.state }));
    const now = list.map(r => r.state).join();
    if (closing || now === told) return;
    told = now;
    signal.onstate?.({ up: list.filter(r => r.state === 'up').length, total: list.length, relays: list });
  }

  // One after the other, so messages leave in the order they were sent.
  function flush() { work = work.then(deliver).catch(e => console.warn('signal', e)); }

  async function deliver() {
    for (const m of [...outbox]) {
      if (m.at && Date.now() - m.at > RESEND_MS) { outbox.delete(m); continue; }
      if (!relays.some(r => r.state === 'up' && !m.via.has(r))) continue;
      if (!m.at) {
        // Sealed now, not in send(): the time says when it left, however long it had to wait here.
        const time = [Date.now(), performance.now()];
        m.bytes = await seal(room, { id: m.id, session, from: id, to: m.to, time, data: m.data });
      }
      for (const r of relays) {
        if (r.state !== 'up' || m.via.has(r)) continue;
        r.mqtt.publish(room.topic, m.bytes);
        m.via.add(r);
        m.at ||= Date.now();
      }
    }
  }

  const wake = () => { for (const r of relays) r.wake(); };
  const seen = () => { if (document.visibilityState === 'visible') wake(); };

  if (typeof document === 'object') {
    document.addEventListener('visibilitychange', seen);
    addEventListener('online', wake);
  }

  work = deriveRoom(code).then(r => {
    room = r;
    if (!closing) for (const relay of relays) relay.start(room);
  });
  return signal;
}
