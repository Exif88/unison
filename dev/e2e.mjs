// The whole thing for real: one host page, several satellite pages, real WebRTC, real sound engines, our own relay on this
// computer. Every page records what it sends to its speaker; the recordings are laid over each other.
//
//   node dev/e2e.mjs [--sats=3] [--seconds=8] [--delay=film|music|auto|120] [--live] [--relayed] [--reload] [--clicks]
//
//   --player=1  satellite 1 plays, not the host
//   --takeover  one after the other takes over while everybody listens: the host, 1, 2, the host, 1. Measures the gap
//   --trace     and after each one: how far from the host every device is, every 100 ms, and what the delay does
//   --carry-on  the host's page is closed; somebody else carries on, the others find it, and later the host comes back. With
//               --player=2 that one plays all the time. --carry-on=2: two tap at the same time
//   --idle=40   something plays, stops, and then nobody plays for so many seconds before it begins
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
const APART = opt.road ? 2 : 1; // ms two devices may be apart. A far road is never equally long in both directions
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

// Brings the recordings of all pages to the time of the first one.
async function align(pages, recs) {
  const inPage = (p, what, n) => p.evaluate(async (what, n) => (await import(new URL('./dev/lab/e2e-recorder.js', location.href).href))[what](n), what, n);
  for (let i = 1; i < pages.length; i++) await inPage(pages[i], 'answer', i);
  const offs = [];
  for (let i = 1; i < pages.length; i++) {
    const { off } = await inPage(pages[0], 'ask', i);
    recs[i].startMs += off;
    offs.push(off.toFixed(2));
  }
  if (offs.some(o => Math.abs(o) > 0.3)) log(' the pages count their time apart by', offs.join(' '), 'ms: taken out');
  return recs;
}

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
  if (opt.idle) {
    await host.evaluate("unison.chooseSource('test')");
    await Promise.all(sats.map(p => inSync(p)));
    await sleep(1000);
    await host.evaluate('unison.stopSource()');
    await sleep(+opt.idle * 1000);
  }

  if (opt.takeover) await takeovers(pages, names);
  else {
    if (PLAYER || opt.idle) {
      const t = Date.now();
      if (opt.clicks) await clickBeat(pages[PLAYER]); else await pages[PLAYER].evaluate("unison.chooseSource('test')");
      await Promise.all(sats.map(p => inSync(p)));
      log(`${names[PLAYER]} plays, everybody in sync after ${Date.now() - t} ms`);
      if (opt.idle && Date.now() - t > 2500) fail('silent for too long after the pause');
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
    if (opt['carry-on']) pages.push(...await carryOn(pages.splice(0), names, room));
    await sleep(opt.road || opt.thin ? 20_000 : opt.relayed ? 6000 : 3000);
    const recs = await align(pages, await Promise.all(pages.map(p => recordOn(p, SECONDS))));
    if (!opt['carry-on']) await tellState(host); // before the comparing: it keeps this process busy, and the far road runs in it
    log(`host recording: ${(recs[0].x.length / recs[0].rate).toFixed(1)} s, loudest ${Math.max(...recs[0].x.slice(0, 48000).map(Math.abs))}, clock spread ${recs[0].spreadMs.toFixed(2)} ms`);
    for (let i = 1; i < recs.length; i++) {
      const s = apart(recs[0], recs[i]);
      if (!s) { log(` satellite ${i}: nothing to compare (silent?)`); fail('silent'); continue; }
      log(` satellite ${i} against host: median ${s.mid.toFixed(3)} ms, p95 ${s.p95.toFixed(3)} ms, worst ${s.worst.toFixed(3)} ms (${s.n} windows)`);
      if (s.p95 > APART) fail(`satellite ${i} is ${s.p95.toFixed(2)} ms off`);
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

// Returns the pages in their new order: the one that carries on, the others, the host that came back.
async function carryOn([host, first, ...rest], names, room) {
  const others = [first, ...rest], state = p => p.evaluate(() => { const { phase, orphan, hub, hostName, playing, devices, name, color } = unison.state; return { phase, orphan, hub, hostName, playing: playing?.name, name, color, devices: devices.map(d => [d.name, d.state].join(' ')) }; });
  const before = await Promise.all(others.map(state));
  await sleep(1500);
  const t = Date.now();
  await host.goto('about:blank');
  await Promise.all(others.map(p => p.waitForFunction('unison.state.orphan', { timeout: 20_000, polling: 50 })));
  log(`host closed, everybody offers to carry on after ${Date.now() - t} ms`);
  const tapped = Date.now();
  await Promise.all(others.slice(0, opt['carry-on'] === '2' ? 2 : 1).map(p => p.evaluate('unison.carryOn()')));
  if (opt['carry-on'] === '2') {
    await sleep(2500);
    if (!(await state(first)).hub) { others.reverse(); others.push(others.shift()); [names[1], names[2]] = [names[2], names[1]]; before.reverse(); before.push(before.shift()); first = others[0]; }
  }
  if (!PLAYER || PLAYER === 1) await first.evaluate("unison.chooseSource('test')");
  await Promise.all(others.map(p => inSync(p)));
  log(`${names[1]} carries on, music and everybody in sync after ${Date.now() - tapped} ms`);
  const after = await Promise.all(others.map(state));
  for (const [i, s] of after.entries()) {
    if (s.orphan || s.hub !== (i === 0) || s.name !== before[i].name || s.color !== before[i].color || s.hostName !== names[1]) fail('wrong after carrying on: ' + JSON.stringify([before[i], s]));
  }
  await host.goto(`${site}/index.html?lab&host${query}`);
  await host.waitForFunction("window.unison && document.body.dataset.view === 'sat'", { timeout: 10_000, polling: 50 }).catch(async () => {
    throw new Error('the host did not notice that the room has moved: ' + JSON.stringify([await state(host), await state(first)]));
  });
  if (await host.evaluate('location.hash') !== '#' + room) fail('the host came back to another room');
  await host.evaluate('unison.attach()');
  await inSync(host);
  log('the host came back as', JSON.stringify(await state(host)));
  return [...others, host];
}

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
    let was = null, delay = 0;
    const { now } = await import(new URL('./js/time.js', location.href).href);
    window.delays = [];
    unison.subscribe(s => { const ms = s.delay.ms ?? s.delay; if (ms !== delay) delays.push([now(), delay = ms]); });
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
  const recs = await align(pages, await recording);
  await tellState(pages[0]);
  const levels = recs.map(r => loudness(r));
  if (opt.trace) await trace(pages, recs, levels, clicks, names);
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
    if (Math.max(...off.map(s => s.p95)) > APART) fail('not in sync after a takeover');
  });
  const want = order.map(i => names[i]).join();
  const told = await Promise.all(pages.slice(0, 3).map(p => p.evaluate('told.filter(Boolean).join()')));
  if (told.some(t => t !== want)) fail(`playing went ${told.join(' / ')} instead of ${want}`);
  const open = await Promise.all(pages.map(p => p.evaluate('!!unison.state.source')));
  if (open.filter(Boolean).length !== 1 || !open[order.at(-1)]) fail('sources left open: ' + open);
}

async function trace(pages, recs, levels, clicks, names) {
  const delays = await Promise.all(pages.slice(0, 3).map(p => p.evaluate('delays')));
  for (const { who, at } of clicks) {
    log(`-- ${names[who]}, ms after the click`);
    for (const [i, list] of delays.entries()) log(`   delay on ${names[i]}:`, list.filter(([t]) => t > at && t < at + 3500).map(([t, ms]) => `${Math.round(t - at)}: ${ms}`).join('  '));
    for (let ms = 300; ms < 3300; ms += 100) {
      const quiet = levels.map(all => all.filter(w => w.ms >= at + ms && w.ms < at + ms + 100 && w.rms < 0.012).length * 5);
      const off = recs.slice(1).map(r => compare(recs[0], r, at + ms, at + ms + 100, { ms: 100, reachMs: 150 })[0]);
      log(`   ${String(ms).padStart(5)}  silent ${quiet.map(q => String(q).padStart(3)).join(' ')}   apart ${off.map(o => (o === undefined ? '-' : o.toFixed(1)).padStart(7)).join(' ')}`);
    }
  }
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
function compare(a, b, from = -Infinity, to = Infinity, { ms = 250, reachMs = 60 } = {}) {
  const rate = a.rate, win = rate * ms / 1000, reach = Math.round(rate * reachMs / 1000);
  const shift = Math.round((a.startMs - b.startMs) / 1000 * rate); // index in b of the sample a played at the same time
  const frac = (a.startMs - b.startMs) / 1000 * rate - shift;
  const out = [];
  // Quarters of a second from the beginning; a part of the recording from its own beginning.
  const begin = from > a.startMs && ms !== 250 ? Math.max(reach, Math.round((from - a.startMs) / 1000 * rate)) : reach;
  for (let s = begin; s + win + reach < a.x.length; s += win) {
    const at = a.startMs + s / rate * 1000;
    if (at < from - 0.1) continue;
    if (at + ms > to + 0.1) break;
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
    // Where b is silent there is nothing to compare: that is a hole, and holes are counted elsewhere.
    let quiet = 0;
    for (let k = 0; k < 20; k++) {
      let e = 0;
      for (let i = Math.round(k * win / 20); i < (k + 1) * win / 20; i++) e += (b.x[s + i + shift] || 0) ** 2;
      if (e / (win / 20) < 15 ** 2) quiet++;
    }
    if (quiet > 1) continue;
    let best = 0, top = -Infinity;
    for (let lag = -reach; lag <= reach; lag++) { const v = score(lag); if (v > top) { top = v; best = lag; } }
    const l0 = score(best - 1), l1 = score(best + 1);
    const sub = (l0 - l1) / (2 * (l0 - 2 * top + l1)) || 0;
    out.push((best + sub - frac) / rate * 1000);
  }
  return out;
}
