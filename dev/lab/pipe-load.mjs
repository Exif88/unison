// What sound through our own relay costs:  node dev/lab/pipe-load.mjs [receivers=8] [seconds=15]
//
// One host, some receivers, first Opus (200 bytes in 10 ms), then uncompressed (1920), once on a perfect road and once
// with every receiver on a mobile network of its own: 40 ms one way, and a hole of 300 ms every five seconds.
// Prints the way from send() to arrival, what was lost, and the processor time of relay.py.
import { execFileSync } from 'node:child_process';
import { openPipe } from '../../js/net/pipe.js';
import { decodePacket } from '../../js/net/packet.js';
import { percentile, play, startRelay, startRoad, wait } from '../test/pipe-road.mjs';

const count = +(process.argv[2] || 8), seconds = +(process.argv[3] || 15);

// ps gives [hours:]minutes:seconds.hundredths
const cpu = pid => execFileSync('ps', ['-o', 'time=', '-p', String(pid)]).toString().trim().split(':').reduce((s, p) => s * 60 + +p, 0);

async function run(size, mobile) {
  const relay = await startRelay();
  const roads = [], pipes = [], late = [];
  const host = openPipe({ url: relay.url, room: 'K7MX2P', role: 'host', id: 'h' });
  if (mobile) host.hold = 500;
  pipes.push(host);
  for (let i = 0; i < count; i++) {
    const road = mobile ? await startRoad(relay.port, { delay: 40 }) : relay;
    if (mobile) roads.push(road);
    const p = openPipe({ url: road.url, room: 'K7MX2P', role: 'sat', id: 's' + i });
    p.onmessage = ({ data, at }) => late.push(at - decodePacket(data).pts);
    pipes.push(p);
  }
  while (host.peers.length < count) await wait(20);
  const before = cpu(relay.pid), from = Date.now();
  const music = play(buf => host.send('audio', buf, host.peers), { size });
  const holes = setInterval(() => {
    const road = roads[Math.floor(Math.random() * roads.length)];
    road?.stall();
    setTimeout(() => road?.go(), 300);
  }, 5000 / count);
  await wait(seconds * 1000);
  music.stop();
  const used = (cpu(relay.pid) - before) / (Date.now() - from) * 100_000;
  clearInterval(holes);
  await wait(700);
  console.log(`${size === 200 ? 'Opus' : 'PCM '}  ${mobile ? 'mobile ' : 'perfect'}  way: median ${percentile(late, 0.5).toFixed(1)} ms, `
    + `99 % ${percentile(late, 0.99).toFixed(1)}, worst ${Math.max(...late).toFixed(1)}  `
    + `lost ${music.sent * count - late.length} of ${music.sent * count}  relay.py ${used.toFixed(1)} % of one core`);
  for (const p of pipes) p.close();
  await wait(100);
  for (const r of roads) r.close();
  await relay.stop();
}

for (const mobile of [false, true]) for (const size of [200, 1920]) await run(size, mobile);
process.exit(0);
