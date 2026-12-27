// A real satellite in WebKit against a host in the lab's Chrome, like dev/e2e.mjs. Muted, and on top of that turned down
// to a gain of 0.00005 behind the point where it is recorded.
//
//   node dev/webkit/e2e.mjs [--seconds=60] [--delay=film|music|auto|120] [--relayed] [--reload] [--steps] [--tap] [--root=…]
//
//   --relayed   no direct connection is possible: the sound has to go through our relay
//   --reload    the host's page is reloaded in the middle
//   --steps     changes the delay a few times and looks how fast the satellite follows
//   --tap       sound needs a tap first, as on an iPhone, and the button is really clicked
//   --root      another copy of the site than this folder
//
// getOutputTimestamp() means "leaves the speaker now" in Chrome but "is rendered now" in WebKit. What lies between the two
// on this Mac is not in the numbers printed here: they are constant if the sync holds, not zero.
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { lab } from '../lab.mjs';
import { webkit } from './webkit.mjs';
import { compare, summary, trackOf } from './compare.mjs';
import { clockOffset } from './clocks.mjs';
import { site } from './site.mjs';
import { endBy } from './deadline.mjs';

const opt = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const SECONDS = +(opt.seconds || 8);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(...a);
// MB, as Activity Monitor counts it.
const memory = pid => {
  const m = /phys_footprint: ([\d.]+) (KB|MB|GB)/.exec(execFileSync('/usr/bin/footprint', ['-p', String(pid)], { encoding: 'utf8' }));
  return m ? Math.round(m[1] * { KB: 0.001, MB: 1, GB: 1000 }[m[2]] * 10) / 10 : null;
};
const freePort = () => new Promise(done => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); });
});

const port = await freePort();
const relay = spawn('python3', [fileURLToPath(new URL('../../relay/relay.py', import.meta.url)), '--host', '127.0.0.1', '--port', String(port)],
  { stdio: ['ignore', 'inherit', 'inherit'] });
endBy(4 + SECONDS / 60, () => relay.kill());
await sleep(700);
const query = '&relay=' + encodeURIComponent(`ws://127.0.0.1:${port}/mqtt`);

const cut = () => {
  const { setRemoteDescription } = RTCPeerConnection.prototype;
  RTCPeerConnection.prototype.addIceCandidate = async () => {};
  RTCPeerConnection.prototype.setRemoteDescription = function (d) {
    return setRemoteDescription.call(this, { type: d.type, sdp: d.sdp.replace(/a=candidate.*\r\n/g, '') });
  };
};
// Whatever goes to the speaker goes through a gain far below hearing.
const whisper = () => {
  const { connect } = AudioNode.prototype;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (!(to instanceof AudioDestinationNode)) return connect.call(this, to, ...rest);
    const g = to.context.__whisper ??= (() => { const n = new GainNode(to.context, { gain: 0.00005 }); connect.call(n, to); return n; })();
    connect.call(this, g, ...rest);
    return to;
  };
};
const record = seconds => import(new URL('./dev/webkit/recorder.js', location.href).href).then(m => m.record(unison.engine, seconds));
const SYNCED = "unison.state.phase === 'playing' && unison.state.inSync";

let failed = null;
const l = await lab({ quiet: true });
const w = await webkit();
const s = await site(opt.root);
log('site', s.root, '| WebKit', w.version);
try {
  const host = l.page;
  if (opt.relayed) await host.evaluateOnNewDocument(cut);
  await host.goto(`${s.url}/index.html?lab&host${query}`);
  await host.waitForFunction('window.unison');
  const room = await host.evaluate('unison.state.room');
  await host.evaluate("unison.chooseSource('test')");
  await host.waitForFunction("unison.state.phase === 'live'", { timeout: 10_000 });
  if (opt.delay) await host.evaluate(d => isNaN(d) ? unison.setDelay(d) : unison.setDelay('manual', +d), opt.delay);

  const sat = await w.newPage({ name: 'sat', width: 390, height: 844, gesture: !!opt.tap });
  await sat.before(whisper);
  if (opt.relayed) await sat.before(cut);
  // Every change of phase with its time, seen from inside the page.
  await sat.goto(`${s.url}/index.html?lab${query}#${room}`);
  await sat.waitForFunction('window.unison');
  await sat.evaluate(() => {
    window.trail = [];
    let last = '';
    unison.subscribe(() => {
      const { phase, inSync } = unison.state, now = phase + (inSync ? ' in sync' : '');
      if (now !== last) trail.push([Math.round(performance.now() - window.t0), last = now]);
    });
  });
  if (opt.tap) {
    await sat.evaluate('void (window.t0 = performance.now())');
    await sat.click('Attach');
    await sleep(500); // see tapAt() in webkit.mjs
  } else await sat.evaluate("(window.t0 = performance.now(), void unison.attach({ name: 'WebKit' }))");
  await sat.waitForFunction(SYNCED, { timeout: 30_000, polling: 50 }).catch(async e => {
    log('did not get there:', JSON.stringify(await sat.evaluate('({ trail, state: unison.state, ctx: unison.engine?.ctx.state })')), '\nconsole:', JSON.stringify(sat.log));
    throw e;
  });
  log('attached', JSON.stringify(await sat.evaluate('trail')));
  log('page', JSON.stringify(await sat.state()), await sat.evaluate('({ rate: unison.engine.ctx.sampleRate, base: unison.engine.ctx.baseLatency, out: unison.engine.ctx.outputLatency, codec: unison.state.codec, path: unison.state.path })'));

  if (opt.reload) {
    await sleep(3000);
    await sat.evaluate('void (trail.length = 0, t0 = performance.now())');
    const t = Date.now();
    await host.reload();
    await host.waitForFunction('window.unison');
    if (await host.evaluate('unison.state.room') !== room) throw new Error('the room changed with the reload');
    await host.evaluate("unison.chooseSource('test')");
    await sleep(1000);
    await sat.waitForFunction(SYNCED, { timeout: 30_000, polling: 50 });
    log(`host reloaded, back after ${Date.now() - t} ms`, JSON.stringify(await sat.evaluate('trail')));
  }
  await sleep(opt.relayed ? 6000 : 3000);

  if (opt.steps) {
    for (const d of [150, 600, 90, 1200, 350]) {
      await sat.evaluate('void (window.worst = 0, window.lostAt = unison.state.lost, trail.length = 0, t0 = performance.now())');
      await host.evaluate(d => unison.setDelay('manual', d), d);
      await sat.waitForFunction(`unison.state.delay === ${d}`, { timeout: 5000, polling: 20 });
      await sleep(2500);
      log(`delay ${d}`, JSON.stringify(await sat.evaluate('({ error: unison.state.errorMs, lost: unison.state.lost - lostAt, buffer: unison.state.bufferMs, needs: unison.state.needMs, inSync: unison.state.inSync, trail })')));
    }
    if (opt.delay) await host.evaluate(d => isNaN(d) ? unison.setDelay(d) : unison.setDelay('manual', +d), opt.delay);
    await sleep(2000);
  }

  // The clocks are compared only after a recording: a hundred requests keep the page busy, and that changes how it behaves.
  const offsets = [];
  const measure = async seconds => {
    const [a, b] = await Promise.all([host.evaluate(record, seconds), sat.evaluate(record, seconds)]);
    offsets.push(await clockOffset(host, sat));
    return summary(compare(trackOf(a), trackOf(b)), { a, b });
  };
  log('sync, raw time stamps', JSON.stringify(await measure(8)));
  if (SECONDS > 8) {
    const { web, gpu } = await sat.state(), rows = [], mem = [[memory(web), memory(gpu)]];
    for (let t = 0; t < SECONDS; t += 5) {
      await sleep(5000);
      rows.push(await sat.evaluate('({ e: unison.state.errorMs, lost: unison.state.lost, buf: unison.state.bufferMs, need: unison.state.needMs, rtt: unison.state.rtt, lat: unison.state.outLatencyMs, p: unison.state.phase, off: unison.engine.clock.stats.offset, ppm: unison.engine.clock.stats.skewPpm })'));
    }
    mem.push([memory(web), memory(gpu)]);
    for (const r of rows) log(' ', JSON.stringify(r));
    log(`memory in MB, page and sound process: ${mem[0].join(' + ')} at first, ${mem[1].join(' + ')} after ${SECONDS} s`);
    log('sync, raw, at the end', JSON.stringify(await measure(8)));
  }
  log('clocks: WebKit page minus Chrome page, ms', offsets.map(o => `${o.ms.toFixed(3)} ±${o.within.toFixed(3)}`).join('  '),
    '| what the satellite believes', await sat.evaluate('-unison.engine.clock.stats.offset'));
  const state = await host.evaluate('({ delay: unison.state.delay, devices: unison.state.devices })');
  log('delay', JSON.stringify(state.delay));
  for (const d of state.devices) log(` ${d.name}: ${d.state} ${d.codec} error ${d.errorMs} ms, rtt ${d.rtt}, needs ${Math.round(d.needMs)}, lost ${d.lost}, ${d.path}, latency ${d.outLatencyMs}`);
  log('console of the page:', sat.log.length ? sat.log.map(e => `${e.type}: ${e.text}`).join('\n  ') : 'empty');
} catch (e) { failed = e.stack; }
if (s.missing.length) log('not found on the site:', [...new Set(s.missing)].join(' '));
await w.close();
await l.close();
s.close();
relay.kill();
log(failed ? 'FAILED: ' + failed : 'OK');
process.exit(failed ? 1 : 0);
