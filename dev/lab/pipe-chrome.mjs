// The pipe in a real Chrome, slowed down like a phone:  node dev/lab/pipe-chrome.mjs
//
// The host plays from here (node), the satellite is a page that gets 100 packets a second through the relay, as fast
// as this Mac and then with its processor six times slower. Prints how busy the page's main thread was.
import { lab } from '../lab.mjs';
import { openPipe } from '../../js/net/pipe.js';
import { play, startRelay, wait } from '../test/pipe-road.mjs';

const relay = await startRelay();
const l = await lab();
await l.page.goto(l.url + '/dev/lab/smoke.html');
const host = openPipe({ url: relay.url, room: 'K7MX2P', role: 'host', id: 'h' });

for (const [name, size] of [['Opus', 200], ['PCM', 1920]]) for (const slower of [1, 6]) {
  await l.page.emulateCPUThrottling(slower);
  await l.page.evaluate(async url => {
    const { openPipe } = await import('/js/net/pipe.js');
    const { now } = await import('/js/time.js');
    window.got = { packets: 0, late: [] };
    window.pipe = openPipe({ url, room: 'K7MX2P', role: 'sat', id: 'page' });
    window.pipe.onmessage = ({ data }) => {
      window.got.packets++;
      window.got.late.push(now() - new DataView(data).getFloat64(8, true)); // until it is decrypted
    };
  }, relay.url);
  while (!host.peers.includes('page')) await wait(20);
  const music = play(buf => host.send('audio', buf, ['page']), { size });
  await wait(1000);
  const a = await l.page.metrics();
  await wait(5000);
  const b = await l.page.metrics();
  music.stop();
  await wait(300);
  const got = await l.page.evaluate(() => {
    window.pipe.close();
    const late = window.got.late.sort((x, y) => x - y);
    return { packets: window.got.packets, median: late[late.length >> 1], p99: late[Math.floor(late.length * 0.99)] };
  });
  console.log(`${name}, processor ${slower}x slower: main thread ${((b.TaskDuration - a.TaskDuration) / 5 * 100).toFixed(1)} % busy, `
    + `${got.packets} of ${music.sent} packets, median ${got.median.toFixed(1)} ms, 99 % ${got.p99.toFixed(1)} ms until decrypted`);
  while (host.peers.length) await wait(20);
}
host.close();
await l.close();
await relay.stop();
process.exit(0);
