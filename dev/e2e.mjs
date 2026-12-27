// The whole thing for real: one host page, several satellite pages, real WebRTC, real sound engines, our own relay on this
// computer. Every page records what it sends to its speaker; the recordings are laid over each other.
//
//   node dev/e2e.mjs [--sats=3] [--seconds=8] [--delay=film|music|auto|120] [--live] [--relayed] [--reload] [--clicks]
//
//   --player=1  satellite 1 plays, not the host
//   --takeover  one after the other takes over while everybody listens: the host, 1, 2, the host, 1. Measures the gap
//   --idle=40   nobody plays for so many seconds first
//   --thin=200  the one that plays (--player) has a way up of so many kbit/s (use with --relayed)
//   --old-relay=<relay.py>   another relay than the one in this folder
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
const SATS = +(opt.sats || 3), SECONDS = +(opt.seconds || 8), PLAYER = +(opt.player || 0);
const APART = 1;             // ms two devices may be apart
const GAP = 1000;            // ms of silence somebody may hear when somebody else takes over
const log = (...a) => console.log(...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const freePort = () => new Promise(done => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); });
});

let relay = null, query = '', thinQuery = '';
if (!opt.live) {
  const port = await freePort();
  relay = spawn('python3', [opt['old-relay'] || fileURLToPath(new URL('../relay/relay.py', import.meta.url)), '--host', '127.0.0.1', '--port', String(port)],
    { stdio: ['ignore', 'inherit', 'inherit'] });
  await sleep(700);
  let url = `ws://127.0.0.1:${port}/mqtt`;
  if (opt.road) {
    const road = await startRoad(port, { delay: +opt.road });
    url = road.url;
    setInterval(() => { road.delay = +opt.road + Math.random() ** 3 * 40; }, 30).unref();
  }
  query = thinQuery = '&relay=' + encodeURIComponent(url);
  if (opt.thin) thinQuery = '&relay=' + encodeURIComponent((await startRoad(port, { delay: 30, kbit: +opt.thin })).url);
}

// No run hangs on for days, waiting for an answer from a page that has none left to give.
setTimeout(() => { log('FAILED: took too long'); relay?.kill(); process.exit(1); }, 240_000).unref();

const l = await lab({
  quiet: true,
  args: opt.public ? [`--host-resolver-rules=MAP ${new URL(SOUND_RELAY).hostname} ${opt.public}`] : [],
});
const site = opt.site ? opt.site.replace(/\/$/, '') : l.url;
let failed = null;
const fail = why => { failed ??= why; };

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
// The same button on every page.
async function clickBeat(page) {
  await page.bringToFront();
  await sleep(500);
  await press(page, 'Play something');
  await sleep(500);
  await press(page, 'Test beat');
}
const inSync = (page, ms = 30_000) => page.waitForFunction("unison.state.phase === 'playing' && unison.state.inSync", { timeout: ms, polling: 50 });

const recordOn = (page, seconds) => page.evaluate(async s => {
  const { record } = await import(new URL('./dev/lab/e2e-recorder.js', location.href).href);
  return record(unison.engine, s);
}, seconds).then(r => ({ ...r, x: new Int16Array(Uint8Array.from(atob(r.pcm), c => c.charCodeAt(0)).buffer), pcm: '' }));

try {
  const host = l.page;
  await cutDirect(host);
  await host.goto(`${site}/index.html?lab${opt.clicks ? '' : '&host'}${query}`);
  if (opt.clicks) { await sleep(500); await press(host, 'Open a room'); }
  await host.waitForFunction('window.unison');
  const room = await host.evaluate('unison.state.room');
  if (opt.clicks && !PLAYER) await clickBeat(host);
  else if (PLAYER || opt.idle || opt.takeover) await host.evaluate('unison.start()');
  else await host.evaluate("unison.chooseSource('test')");
  if (opt.delay) {
    await host.evaluate(d => isNaN(d) ? unison.setDelay(d) : unison.setDelay('manual', +d), opt.delay);
  }
  log('room', room);

  const sats = [];
  for (let i = 0; i < SATS; i++) {
    const p = await l.newPage();
    await cutDirect(p);
    await p.goto(`${site}/index.html?lab${i + 1 === PLAYER ? thinQuery : query}#${room}`);
    await p.waitForFunction('window.unison');
    const t = Date.now();
    if (opt.clicks) { await sleep(300); await p.click('.sat-go'); } else await p.evaluate(n => { unison.attach({ name: 'Sat ' + n }); }, i + 1);
    await p.waitForFunction("['playing', 'quiet'].includes(unison.state.phase)", { timeout: 30_000, polling: 50 });
    sats.push(p);
    if (PLAYER || opt.idle || opt.takeover) continue;
    await inSync(p);
    log(`satellite ${i + 1} in sync after ${Date.now() - t} ms`);
  }
  const pages = [host, ...sats];
  const names = await Promise.all(pages.map(p => p.evaluate('unison.state.devices[0].name')));
  if (opt.idle) await sleep(+opt.idle * 1000);

  if (opt.takeover) await takeovers(pages, names);
  else {
    if (PLAYER || opt.idle) {
      const t = Date.now();
      if (opt.clicks) await clickBeat(pages[PLAYER]); else await pages[PLAYER].evaluate("unison.chooseSource('test')");
      await Promise.all(sats.map(p => inSync(p)));
      log(`${names[PLAYER]} plays, everybody in sync after ${Date.now() - t} ms`);
      const seen = await Promise.all(pages.map(p => p.evaluate('unison.state.playing')));
      if (seen.some((s, i) => s?.name !== names[PLAYER] || s.self !== (i === PLAYER) || s.title !== 'Test beat')) fail('playing is wrong: ' + JSON.stringify(seen));
    }
    await host.waitForFunction("unison.state.phase === 'live'", { timeout: 10_000 });
    if (opt.reload) {
      const t = Date.now();
      await host.bringToFront();
      await host.reload();
      await host.waitForFunction('window.unison');
      if (await host.evaluate('unison.state.room') !== room) throw new Error('the room changed with the reload');
      // Who plays goes on by itself.
      if (PLAYER) await host.evaluate('unison.start()'); else await host.evaluate("unison.chooseSource('test')");
      await host.waitForFunction("unison.state.phase === 'live'", { timeout: 10_000 });
      for (const p of sats) await inSync(p);
      log(`host reloaded, everybody back after ${Date.now() - t} ms`);
    }
    await sleep(opt.road || opt.thin ? 20_000 : opt.relayed ? 6000 : 3000);
    const recs = await Promise.all(pages.map(p => recordOn(p, SECONDS)));
    await tellState(host); // before the comparing: it keeps this process busy, and the far road runs in it
    log(`host recording: ${(recs[0].x.length / recs[0].rate).toFixed(1)} s, loudest ${Math.max(...recs[0].x.slice(0, 48000).map(Math.abs))}, clock spread ${recs[0].spreadMs.toFixed(2)} ms`);
    for (let i = 1; i < recs.length; i++) {
      const s = apart(recs[0], recs[i]);
      if (!s) { log(` satellite ${i}: nothing to compare (silent?)`); fail('silent'); continue; }
      log(` satellite ${i} against host: median ${s.mid.toFixed(3)} ms, p95 ${s.p95.toFixed(3)} ms, worst ${s.worst.toFixed(3)} ms (${s.n} windows)`);
      if (s.p95 > (opt.road ? 2 : APART)) fail(`satellite ${i} is ${s.p95.toFixed(2)} ms off`);
    }
    const torn = recs.map(r => holes(r));
    log(' longest silence in the beat, ms:', torn.join(' '));
    if (opt.thin) log(' bit rate of the one that plays:', await pages[PLAYER].evaluate('unison.engine.studio.bitrate'));
  }
} catch (e) { failed = e.stack; }
await l.close();
relay?.kill();
log(failed ? 'FAILED: ' + failed : 'OK');
process.exit(failed ? 1 : 0);

async function tellState(host) {
  const state = await host.evaluate('({ delay: unison.state.delay, phase: unison.state.phase, devices: unison.state.devices, playing: unison.state.playing })');
  log('delay', JSON.stringify(state.delay), state.phase, 'playing:', state.playing?.name);
  for (const d of state.devices) {
    log(` ${d.name}: ${d.state} ${d.codec} error ${d.errorMs.toFixed(2)} ms, rtt ${d.rtt}, needs ${Math.round(d.needMs)}, lost ${d.lost}, ${d.path}, ${d.role}`);
  }
}

// Everybody records without a break while one after the other puts something on. Each plays at a loudness of its own.
async function takeovers(pages, names) {
  const LEVELS = [0.24, 0.12, 0.06], EACH = 3500, order = [0, 1, 2, 0, 1];
  await Promise.all(pages.slice(0, 3).map((p, i) => p.evaluate(async o => {
    const { noise } = await import(new URL('./dev/lab/e2e-recorder.js', location.href).href);
    window.mine = noise(o);
    window.told = [];
    let was = null;
    unison.subscribe(s => { if (s.playing?.id !== was) { was = s.playing?.id; told.push(s.playing?.name); } });
  }, { name: names[i], rms: LEVELS[i], seconds: 30, seed: 7 + i })));
  const put = who => pages[who].evaluate(async () => {
    const { now } = await import(new URL('./js/time.js', location.href).href);
    const t = now();
    unison.chooseSource('file', { file: window.mine });
    return t;
  });
  await put(order[0]);
  await Promise.all(pages.slice(1).map(p => inSync(p)));
  await sleep(2000);
  const recording = Promise.all(pages.map(p => recordOn(p, 1 + (order.length - 1) * EACH / 1000)));
  await sleep(1000);
  const clicks = [];
  for (const who of order.slice(1)) {
    const from = Date.now();
    clicks.push({ who, at: await put(who) });
    await sleep(EACH - (Date.now() - from));
  }
  const recs = await recording;
  await tellState(pages[0]);
  const levels = recs.map(r => loudness(r));
  clicks.forEach(({ who, at }, k) => {
    const end = clicks[k + 1]?.at ?? at + EACH - 300;
    const heard = levels.map(all => {
      const part = all.filter(w => w.ms > at && w.ms < end);
      const isNew = w => Math.abs(Math.log2(w.rms / LEVELS[who])) < 0.4;
      const first = part.findIndex((w, i) => isNew(w) && isNew(part[i + 1] || w) && isNew(part[i + 2] || w));
      if (first < 0) return null;
      let silent = 0, longest = 0;
      for (const w of part) { silent = w.rms < 0.012 ? silent + w.long : 0; longest = Math.max(longest, silent); }
      return { after: part[first].ms - at, gap: longest };
    });
    const off = recs.slice(1).map(r => apart(recs[0], r, at + 1500, end));
    if (heard.some(h => !h) || off.some(s => !s)) { fail(`${names[who]} took over, but not everybody heard it`); log(JSON.stringify(heard)); return; }
    log(`${names[who]} takes over: heard after ${heard.map(h => h.after.toFixed()).join(' ')} ms, silence ${heard.map(h => h.gap.toFixed()).join(' ')} ms, `
      + `apart p95 ${off.map(s => s.p95.toFixed(3)).join(' ')} ms, worst ${Math.max(...off.map(s => s.worst)).toFixed(3)}`);
    if (Math.max(...heard.map(h => h.gap)) > GAP) fail('too long a gap');
    // Far away the room's delay may still be adapting to the longer way, and that reaches everybody one after the other.
    if (Math.max(...off.map(s => (opt.road ? Math.abs(s.mid) : s.p95))) > APART) fail('not in sync after a takeover');
  });
  const want = order.map(i => names[i]).join();
  const told = await Promise.all(pages.slice(0, 3).map(p => p.evaluate('told.filter(Boolean).join()')));
  if (told.some(t => t !== want)) fail(`playing went ${told.join(' / ')} instead of ${want}`);
  const open = await Promise.all(pages.map(p => p.evaluate('!!unison.state.source')));
  if (open.filter(Boolean).length !== 1 || !open[order.at(-1)]) fail('sources left open: ' + open);
}

// 5 ms windows with their time on the page's clock (one computer, so it is the same for all pages).
function loudness(r) {
  const n = Math.round(r.rate * 0.005), out = [];
  for (let s = 0; s + n <= r.x.length; s += n) {
    let e = 0;
    for (let i = 0; i < n; i++) e += (r.x[s + i] / 32767) ** 2;
    out.push({ ms: r.startMs + s / r.rate * 1000, rms: Math.sqrt(e / n), long: 5 });
  }
  return out;
}
// The beat is never quiet for long.
function holes(r) {
  let silent = 0, longest = 0;
  for (const w of loudness(r)) { silent = w.rms < 0.0005 ? silent + 5 : 0; longest = Math.max(longest, silent); }
  return longest;
}

function apart(a, b, from, to) {
  const lags = compare(a, b, from, to);
  if (!lags.length) return null;
  const abs = lags.map(Math.abs).sort((x, y) => x - y);
  return { n: lags.length, mid: [...lags].sort((x, y) => x - y)[lags.length >> 1], p95: abs[Math.floor(abs.length * 0.95)], worst: abs.at(-1) };
}

// How much later b plays the same sound than a, in ms, for each quarter second between two times.
function compare(a, b, from = -Infinity, to = Infinity) {
  const rate = a.rate, win = rate / 4, reach = Math.round(rate * 0.06);
  const shift = Math.round((a.startMs - b.startMs) / 1000 * rate); // index in b of the sample a played at the same time
  const frac = (a.startMs - b.startMs) / 1000 * rate - shift;
  const out = [];
  for (let s = reach; s + win + reach < a.x.length; s += win) {
    const at = a.startMs + s / rate * 1000;
    if (at < from || at + 250 > to) continue;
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
