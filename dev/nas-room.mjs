// The hidden Chrome on the NAS holds the room and plays; two hidden, silent devices here join over the internet.
// Needs the line to it: ssh -N -L 9339:127.0.0.1:9339 <nas>
//   node dev/nas-room.mjs [site]
import puppeteer from 'puppeteer-core';
import { lab } from './lab.mjs';

const site = (process.argv[2] || 'https://exif88.github.io/unison').replace(/\/$/, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let nas;
for (let i = 0; !nas; i++) {
  try { nas = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9339', defaultViewport: null }); } catch (e) { if (i > 20) throw e; await sleep(1000); }
}
console.log(await nas.version());
const page = await nas.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.goto(`${site}/?lab&host`);
await page.waitForFunction('window.unison', { polling: 100, timeout: 20_000 });
console.log('protected music:', await page.evaluate(async () => {
  try {
    const a = await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'], audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }] }]);
    await a.createMediaKeys();
    return 'ready';
  } catch (e) { return e.name + ' ' + e.message; }
}));
await page.evaluate("unison.chooseSource('test')");
const room = await page.evaluate('unison.state.room');
console.log('room', room);

const l = await lab({ quiet: true });
try {
  const sats = [l.page, await l.newPage()];
  for (const [i, p] of sats.entries()) {
    await p.goto(`${site}/?lab#${room}`);
    await p.waitForFunction('window.unison', { polling: 100 });
    const t = Date.now();
    await p.evaluate(n => unison.attach({ name: n }), `Here ${i + 1}`);
    await p.waitForFunction("unison.state.phase === 'playing' && unison.state.inSync", { timeout: 40_000, polling: 100 });
    console.log(`device ${i + 1} plays after ${Date.now() - t} ms`);
  }
  await sleep(6000);
  const recs = await Promise.all(sats.map(p => p.evaluate(async () => {
    const { record } = await import(new URL('./dev/lab/e2e-recorder.js', location.href).href);
    return record(unison.engine, 5);
  })));
  const s = await page.evaluate('({ delay: unison.state.delay, devices: unison.state.devices.map(d => `${d.name}: ${d.state}, ${d.path}, rtt ${d.rtt}, needs ${Math.round(d.needMs)}, lost ${d.lost}, ${d.codec}`) })');
  console.log('delay', s.delay.ms, 'ms\n ' + s.devices.join('\n '));
  const [a, b] = recs.map(r => ({ ...r, x: new Int16Array(Uint8Array.from(atob(r.pcm), c => c.charCodeAt(0)).buffer) }));
  const lags = compare(a, b), abs = lags.map(Math.abs).sort((x, y) => x - y);
  console.log(`the two against each other: p95 ${abs[Math.floor(abs.length * 0.95)]?.toFixed(2)} ms in ${lags.length} pieces`);
  if (errors.length) console.log('errors on the NAS:', errors);
} finally {
  await l.close();
  await page.close();
  await nas.disconnect();
}

function compare(a, b) {
  const rate = a.rate, win = rate / 4, reach = Math.round(rate * 0.03), exact = (a.startMs - b.startMs) / 1000 * rate, shift = Math.round(exact), out = [];
  for (let s = reach; s + win + reach < a.x.length; s += win) {
    let loud = 0;
    for (let i = 0; i < win; i += 4) loud += a.x[s + i] ** 2;
    if (loud / (win / 4) < 100 ** 2) continue;
    const score = lag => { let sum = 0, eb = 1; for (let i = 0; i < win; i += 2) { const v = b.x[s + i + shift + lag] || 0; sum += a.x[s + i] * v; eb += v * v; } return sum / Math.sqrt(eb); };
    let best = 0, top = -Infinity;
    for (let lag = -reach; lag <= reach; lag++) { const v = score(lag); if (v > top) { top = v; best = lag; } }
    out.push((best - (exact - shift)) / rate * 1000);
  }
  return out;
}
