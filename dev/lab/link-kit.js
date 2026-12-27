// Stand-ins and measuring for the link lab pages.
import { HostHub, SatLink } from '../../js/net/link.js';
import { now } from '../../js/time.js';
import { encodePacket, decodePacket } from '../../js/net/packet.js';

export const wait = ms => new Promise(r => setTimeout(r, ms));
export const until = async (what, fn, ms = 15_000) => {
  const end = now() + ms;
  while (!fn()) { if (now() > end) throw new Error('waited in vain: ' + what); await wait(10); }
};

const checks = [];
export const check = (name, ok, more = '') => { checks.push(!!ok); console.log(ok ? 'ok  ' : 'FAIL', name, more); };
export async function report(run) {
  try {
    const out = await run();
    window.done = { ok: checks.every(Boolean), checks: checks.length, ...out };
  } catch (e) {
    console.error(e.stack);
    window.done = { ok: false, error: e.message, checks };
  }
}

export const spread = list => {
  const a = [...list].sort((x, y) => x - y), q = p => +a[Math.min(a.length - 1, Math.floor(p * a.length))].toFixed(2);
  return a.length ? { n: a.length, min: q(0), p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) } : { n: 0 };
};

// A stand-in for the signal, as unkind as the real one: slow, uneven, and some things come twice.
export function makeBus({ delay = 40, spread = 80, twice = 0.3 } = {}) {
  const ends = new Set();
  const bus = {
    log: [],
    blocked: false, // true = the two never learn a usable address of each other, as behind strict mobile networks
    open(role, id) {
      const end = {
        role, id, onmessage: null,
        send(to, data) {
          bus.log.push({ at: now(), from: id, to, t: data.t });
          if (bus.blocked) {
            if (data.t === 'ice') return;
            if (data.sdp) data = { ...data, sdp: data.sdp.replace(/^a=candidate.*\r\n/gm, '') };
          }
          const copy = JSON.stringify(data);
          const hand = () => setTimeout(() => {
            for (const e of ends) if (e !== end && (to === 'host' ? e.role === 'host' : e.id === to)) {
              e.onmessage?.({ from: id, data: JSON.parse(copy) });
            }
          }, delay + Math.random() * spread);
          hand();
          if (Math.random() < twice) hand();
        },
        close() { ends.delete(end); },
      };
      ends.add(end);
      return end;
    },
  };
  return bus;
}

// A stand-in for pipe.js after contract 1b: mobile delay in both halves, uneven.
export function makePipes({ delay = 30, spread = 30 } = {}) {
  const ends = new Set();
  // Everybody hears who is there: the host its satellites, a satellite the host.
  const tell = () => {
    for (const e of ends) {
      const peers = [...ends].filter(o => o.state === 'open' && o.role !== e.role).map(o => o.id);
      if (e.state !== 'open' || peers.join() === e.peers.join()) continue;
      e.peers = peers;
      e.onpeers?.(peers);
    }
  };
  const pipes = {
    uploads: 0, isDown: false,
    async openPipe({ url, room, role, id }) {
      if (!url || !room || !role || !id) throw new Error('pipe: something is missing');
      const last = { ctrl: 0 };
      const pipe = {
        role, id, state: 'connecting', peers: [], onmessage: null, onstate: null, onpeers: null, hold: 0,
        send(channel, data, to) {
          if (channel !== 'ctrl' && !(data instanceof ArrayBuffer)) throw new Error('pipe: ArrayBuffer expected');
          if (channel === 'audio') pipes.uploads++;
          if (pipes.isDown || pipe.state !== 'open') return false;
          let there = false;
          const copy = channel === 'ctrl' ? JSON.stringify(data) : data.slice(0);
          for (const e of ends) {
            if (e.state !== 'open' || !(to === 'host' ? e.role === 'host' : e.role === 'sat' && to.includes(e.id))) continue;
            there = true;
            let at = now() + delay + Math.random() * spread;
            if (channel === 'ctrl') at = last.ctrl = Math.max(at, last.ctrl + 0.1); // in order
            setTimeout(() => e.onmessage?.({
              channel, from: id, data: channel === 'ctrl' ? JSON.parse(copy) : copy, at: now(),
            }), at - now());
          }
          return there;
        },
        close() { ends.delete(pipe); pipe.state = 'closed'; pipe.peers = []; pipe.onstate?.('closed'); tell(); },
      };
      ends.add(pipe);
      setTimeout(() => {
        if (!ends.has(pipe)) return;
        pipe.state = 'open';
        tell();
        pipe.onstate?.('open');
      }, 200);
      return pipe;
    },
  };
  return pipes;
}

export function host(bus, more = {}) {
  const h = { signal: bus.open('host', 'h'), log: [], peers: new Map(), control: [], heard: [] }; // heard = [id, seq] of sound that came up
  h.hub = new HostHub({ signal: h.signal, iceServers: [], room: 'K7MX2P', id: 'h', relay: null, ...more });
  h.hub.onjoin = p => {
    h.log.push('join ' + p.id);
    h.peers.set(p.id, p);
    p.oncontrol = o => { h.control.push(o); if (o.echo !== false) p.send({ echo: o }); };
    p.onaudio = buf => h.heard.push([p.id, decodePacket(buf).seq]);
  };
  h.hub.onleave = (p, why) => {
    h.log.push('leave ' + p.id + ' ' + why);
    if (h.peers.get(p.id) === p) h.peers.delete(p.id);
  };
  h.close = () => { h.hub.close(); h.signal.close(); };
  return h;
}

export function sat(bus, id, more = {}) {
  const s = { id, signal: bus.open('sat', id), states: [], delays: [], seqs: new Set(), arrivals: [], control: [], pongs: [] };
  s.link = new SatLink({ signal: s.signal, iceServers: [], room: 'K7MX2P', id, relay: null, ...more });
  s.link.onstate = st => s.states.push(st);
  s.link.onaudio = (buf, at) => { const p = decodePacket(buf); s.delays.push(at - p.pts); s.seqs.add(p.seq); s.arrivals.push(at); };
  s.link.oncontrol = o => s.control.push(o);
  s.link.onclock = (buf, at) => {
    const v = new DataView(buf);
    s.pongs.push([v.getFloat64(8, true), v.getFloat64(16, true), v.getFloat64(24, true), at]);
  };
  s.ping = () => {
    const v = new DataView(new ArrayBuffer(16));
    v.setUint8(0, 2);
    v.setFloat64(8, now(), true);
    s.link.sendClock(v.buffer);
  };
  return s;
}

// 100 packets a second from a worker's timer, corrected so it does not drift: like the capture worklet, it is not
// slowed down in a background tab.
const beat = new Worker(URL.createObjectURL(new Blob([
  'let n=0,t0=performance.now();setInterval(()=>{while(performance.now()-t0>=n*10){postMessage(n++)}},2)'])));
let onbeat = null;
beat.onmessage = () => onbeat?.();

export function startPlaying(h, bytes) {
  const data = new Uint8Array(bytes);
  const run = { sent: 0, refused: 0 };
  onbeat = () => {
    const buf = encodePacket({ seq: run.sent++, pts: now(), frames: 480, data }, { codec: 1 });
    const ids = [...h.peers.keys()];
    run.refused += ids.length - h.hub.sendAudio(buf, ids);
  };
  return run;
}
// One of the satellites plays: its sound goes up to the host.
export function startPlayingUp(s, bytes) {
  const data = new Uint8Array(bytes);
  const run = { sent: 0, refused: 0 };
  onbeat = () => { if (!s.link.sendAudio(encodePacket({ seq: run.sent++, pts: now(), frames: 480, data }, { codec: 1 }))) run.refused++; };
  return run;
}
export async function stopPlaying() { onbeat = null; await wait(500); }
export async function play(h, seconds, bytes) {
  const run = startPlaying(h, bytes);
  await wait(seconds * 1000);
  await stopPlaying();
  return run;
}
