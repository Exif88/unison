// The whole thing for real: one host page, several satellite pages, real WebRTC, real sound engines, our own relay on this
// computer. Every page records what it sends to its speaker; the recordings are laid over each other.
//
//   node dev/e2e.mjs [--sats=3] [--seconds=8] [--delay=film|music|auto|120] [--live] [--relayed] [--reload] [--clicks]
//
//   --live      meets over the public brokers instead of our own relay
//   --relayed   no direct connection is possible, as on many mobile networks: the sound has to go through our relay
//   --road=120  our relay is far away: so many ms one way, for everybody, with some unrest (use with --relayed)
//   --reload    the host's page is reloaded in the middle, everybody has to come back by themselves
//   --public=<ip>  reaches our relay at home at this public address (a Mac in the tailnet would take the private way)
//   --site=https://…/unison    the published page instead of this folder (with --live)
//   --clicks    through the pages like a person, instead of calling the sessions
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { lab } from './lab.mjs';
import { SOUND_RELAY } from '../js/config.js';
import { startRoad } from './test/pipe-road.mjs';

const opt = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const SATS = +(opt.sats || 3), SECONDS = +(opt.seconds || 8);
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const freePort = () => new Promise(done => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); });
});

let relay = null, query = '';
if (!opt.live) {
  const port = await freePort();
  relay = spawn('python3', [fileURLToPath(new URL('../relay/relay.py', import.meta.url)), '--host', '127.0.0.1', '--port', String(port)],
    { stdio: ['ignore', 'inherit', 'inherit'] });
  await sleep(700);
  let url = `ws://127.0.0.1:${port}/mqtt`;
  if (opt.road) {
    const road = await startRoad(port, { delay: +opt.road });
    url = road.url;
    setInterval(() => { road.delay = +opt.road + Math.random() ** 3 * 40; }, 30).unref();
  }
  query = '&relay=' + encodeURIComponent(url);
}

const l = await lab({
  quiet: true,
  args: opt.public ? [`--host-resolver-rules=MAP ${new URL(SOUND_RELAY).hostname} ${opt.public}`] : [],
});
const site = opt.site ? opt.site.replace(/\/$/, '') : l.url;
let failed = null;

// Neither side ever learns an address of the other.
async function cutDirect(page) {
  if (!opt.relayed) return;
  await page.evaluateOnNewDocument(() => {
    const { setRemoteDescription } = RTCPeerConnection.prototype;
    RTCPeerConnection.prototype.addIceCandidate = async () => {};
    RTCPeerConnection.prototype.setRemoteDescription = function (d) {
      return setRemoteDescription.call(this, { type: d.type, sdp: d.sdp.replace(/a=candidate.*\r\n/g, '') });
    };
  });
}
const press = (page, text) => page.evaluate(want => {
  const b = [...document.querySelectorAll('button')].find(e => e.offsetParent && e.textContent.replace(/\s+/g, ' ').includes(want));
  if (!b) throw new Error(`No button "${want}". There are: ` + [...document.querySelectorAll('button')].filter(e => e.offsetParent).map(e => e.textContent.trim()).join(' | '));
  b.click();
}, text);

try {
  const host = l.page;
  await cutDirect(host);
  await host.goto(`${site}/index.html?lab${opt.clicks ? '' : '&host'}${query}`);
  if (opt.clicks) { await sleep(500); await press(host, 'Choose what to play'); }
  await host.waitForFunction('window.unison');
  const room = await host.evaluate('unison.state.room');
  if (opt.clicks) { await sleep(300); await press(host, 'est beat'); } else await host.evaluate("unison.chooseSource('test')");
  await host.waitForFunction("unison.state.phase === 'live'", { timeout: 10_000 });
  if (opt.delay) {
    await host.evaluate(d => isNaN(d) ? unison.setDelay(d) : unison.setDelay('manual', +d), opt.delay);
  }
  log('room', room);

  const sats = [];
  for (let i = 0; i < SATS; i++) {
    const p = await l.newPage();
    await cutDirect(p);
    await p.goto(`${site}/index.html?lab${query}#${room}`);
    await p.waitForFunction('window.unison');
    const t = Date.now();
    if (opt.clicks) { await sleep(300); await press(p, 'Attach'); } else await p.evaluate(n => unison.attach({ name: 'Sat ' + n }), i + 1);
    await p.waitForFunction("unison.state.phase === 'playing' && unison.state.inSync", { timeout: 30_000, polling: 50 });
    log(`satellite ${i + 1} in sync after ${Date.now() - t} ms`);
    sats.push(p);
  }
  if (opt.reload) {
    const t = Date.now();
    await host.bringToFront();
    await host.reload();
    await host.waitForFunction('window.unison');
    if (await host.evaluate('unison.state.room') !== room) throw new Error('the room changed with the reload');
    await host.evaluate("unison.chooseSource('test')");
    for (const p of sats) await p.waitForFunction("unison.state.phase === 'playing' && unison.state.inSync", { timeout: 30_000, polling: 50 });
    log(`host reloaded, everybody back after ${Date.now() - t} ms`);
  }
  await sleep(opt.road ? 20_000 : opt.relayed ? 6000 : 3000);

  const pages = [host, ...sats];
  const recs = await Promise.all(pages.map(p => p.evaluate(async s => {
    const { record } = await import(new URL('./dev/lab/e2e-recorder.js', location.href).href);
    return record(unison.engine, s);
  }, SECONDS)));
  const state = await host.evaluate('({ delay: unison.state.delay, phase: unison.state.phase, devices: unison.state.devices })');
  log('delay', JSON.stringify(state.delay), state.phase);
  for (const d of state.devices) {
    log(` ${d.name}: ${d.state} ${d.codec} error ${d.errorMs} ms, rtt ${d.rtt}, needs ${Math.round(d.needMs)}, lost ${d.lost}, ${d.path}, ${d.role}`);
  }

  const tracks = recs.map(r => ({ ...r, x: new Int16Array(Uint8Array.from(atob(r.pcm), c => c.charCodeAt(0)).buffer) }));
  const ref = tracks[0];
  log(`host recording: ${(ref.x.length / ref.rate).toFixed(1)} s, loudest ${Math.max(...ref.x.slice(0, 48000).map(Math.abs))}, clock spread ${ref.spreadMs.toFixed(2)} ms`);
  for (let i = 1; i < tracks.length; i++) {
    const lags = compare(ref, tracks[i]);
    if (!lags.length) { log(` satellite ${i}: nothing to compare (silent?)`); failed = 'silent'; continue; }
    const abs = lags.map(Math.abs).sort((a, b) => a - b);
    const mid = [...lags].sort((a, b) => a - b)[lags.length >> 1];
    const p95 = abs[Math.floor(abs.length * 0.95)];
    log(` satellite ${i} against host: median ${mid.toFixed(3)} ms, p95 ${p95.toFixed(3)} ms, worst ${abs.at(-1).toFixed(3)} ms (${lags.length} windows)`);
    if (p95 > 2) failed = `satellite ${i} is ${p95.toFixed(2)} ms off`;
  }
} catch (e) { failed = e.stack; }
await l.close();
relay?.kill();
log(failed ? 'FAILED: ' + failed : 'OK');
process.exit(failed ? 1 : 0);

// How much later b plays the same sound than a, in ms, for each quarter second.
function compare(a, b) {
  const rate = a.rate, win = rate / 4, reach = Math.round(rate * 0.06);
  const shift = Math.round((a.startMs - b.startMs) / 1000 * rate); // index in b of the sample a played at the same time
  const frac = (a.startMs - b.startMs) / 1000 * rate - shift;
  const out = [];
  for (let s = reach; s + win + reach < a.x.length; s += win) {
    let ea = 0;
    for (let i = 0; i < win; i += 4) ea += a.x[s + i] ** 2;
    if (ea / (win / 4) < 100 ** 2) continue;
    const score = lag => {
      let sum = 0, eb = 1;
      for (let i = 0; i < win; i += 2) {
        const v = b.x[s + i + shift + lag] || 0;
        sum += a.x[s + i] * v; eb += v * v;
      }
      return sum / Math.sqrt(eb);
    };
    let best = 0, top = -Infinity;
    for (let lag = -reach; lag <= reach; lag++) { const v = score(lag); if (v > top) { top = v; best = lag; } }
    const l0 = score(best - 1), l1 = score(best + 1);
    const sub = (l0 - l1) / (2 * (l0 - 2 * top + l1)) || 0;
    out.push((best + sub - frac) / rate * 1000);
  }
  return out;
}
