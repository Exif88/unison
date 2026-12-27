// For the tests of the pipe: our relay as a process, a bad road to it, and somebody who plays music.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { CODEC_OPUS, encodePacket } from '../../js/net/packet.js';
import { now } from '../../js/time.js';

const RELAY = fileURLToPath(new URL('../../relay/relay.py', import.meta.url));
export const wait = ms => new Promise(r => setTimeout(r, ms));

export async function startRelay(port = 0, args = [], file = RELAY) {
  const child = spawn(process.env.PYTHON || 'python3', [file instanceof URL ? fileURLToPath(file) : file, '--port', String(port), ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = await once(child.stdout, 'data');
  const at = +/:(\d+)\s*$/.exec(line)[1];
  return {
    port: at, url: `ws://127.0.0.1:${at}/mqtt`, pid: child.pid,
    async stop() { if (child.exitCode === null && !child.killed) { child.kill(); await once(child, 'exit'); } },
  };
}

// A mobile network, or a proxy in front of one: takes everything at once and delivers it late. Whoever writes into it
// notices nothing, exactly like the relay behind Tailscale Funnel.
//   delay = ms one way; kbit = how thin it is; road.stall() nothing moves; road.go(); road.cut() dead without a word
export async function startRoad(port, { delay = 0, kbit = 0 } = {}) {
  let stalled = false;
  const lanes = new Set(), sockets = new Set();
  const road = { delay, bytesUp: 0 };

  function lane(from, to, up) {
    const queue = [];
    let free = 0, timer = 0;
    const move = () => {
      timer = 0;
      while (!stalled && queue.length && queue[0].at <= now()) to.write(queue.shift().data);
      if (!stalled && queue.length) timer = setTimeout(move, Math.max(0, queue[0].at - now()));
    };
    from.on('data', data => {
      if (up) road.bytesUp += data.length;
      free = Math.max(free, now()) + (kbit ? data.length * 8 / kbit : 0);
      queue.push({ at: free + road.delay, data });
      if (!timer) move();
    });
    from.on('error', () => {});
    from.on('close', () => { if (!stalled) to.end(); });
    lanes.add(move);
  }

  const server = createServer(a => {
    if (stalled) { a.on('error', () => {}); sockets.add(a); return; } // the new connection hangs as well
    const b = connect(port, '127.0.0.1');
    a.setNoDelay(true);
    b.setNoDelay(true);
    sockets.add(a).add(b);
    lane(a, b, true);
    lane(b, a, false);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return Object.assign(road, {
    url: `ws://127.0.0.1:${server.address().port}/mqtt`,
    stall() { stalled = true; },
    go() { stalled = false; for (const move of [...lanes]) move(); },
    // The phone has a new address: what was connected is gone without anybody being told, new connections work.
    cut() { lanes.clear(); for (const s of sockets) { s.removeAllListeners('data'); s.pause(); } },
    close() { for (const s of sockets) s.destroy(); server.close(); },
  });
}

// 10 ms packets in real time, pts = the moment of sending. size = bytes of payload; every packet repeats the one before.
export function play(send, { size = 200 } = {}) {
  const from = now(), data = new Uint8Array(size).map((_, i) => i);
  let seq = 0;
  const timer = setInterval(() => {
    while (from + seq * 10 <= now()) {
      send(encodePacket({ seq: seq++, pts: now(), frames: 480, data }, { codec: CODEC_OPUS, prev: data }));
    }
  }, 5).unref(); // a failed test must not keep playing
  return { get sent() { return seq; }, stop() { clearInterval(timer); } };
}

export function percentile(list, p) {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}
