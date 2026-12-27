// Fresh satellites in WebKit, one after the other: is each one right from its first second on, or only later?
//
//   node dev/webkit/fresh.mjs [--count=10] [--root=another copy of the site] [--origin] [--alone]
//
//   --alone     nothing is recorded in the first ten seconds, only the latency the player assumes is noted. A recording
//               keeps the page busy, and that can hide a mistake: the player of 25 December (a04e82e), which took 13
//               blocks for one, was caught in 1 of 6 with it. Its assumed latency jumps from 122 to 26 ms
//   --origin    afterwards moves performance.timeOrigin under the last one, as WebKit does when the device's clock is
//               corrected or the device has slept: nothing may change
//
// Each is recorded from the moment it says "in sync" and once more some seconds later, against a host in the lab's Chrome.
// WebKit stamps when a sample was rendered, not when it is heard, so the right value is not 0. It is as much below as the
// way to the speaker is long, and differs from one sound card to the next.
// What counts is that all of them agree, at once and later. Muted, and at a gain of 0.00005. Exit code 1 if one is off.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { lab } from '../lab.mjs';
import { webkit } from './webkit.mjs';
import { site } from './site.mjs';
import { endBy } from './deadline.mjs';
import { compare, trackOf } from './compare.mjs';

const opt = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const COUNT = +(opt.count || 10), LIMIT = 4; // ms: beyond this two speakers are heard apart
const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = await new Promise(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const relay = spawn('python3', [fileURLToPath(new URL('../../relay/relay.py', import.meta.url)), '--host', '127.0.0.1', '--port', String(port)], { stdio: 'ignore' });
endBy(2 + COUNT * 0.6 + (opt.origin ? 2 : 0), () => relay.kill());
await sleep(700);
const query = '&relay=' + encodeURIComponent(`ws://127.0.0.1:${port}/mqtt`);
const middle = a => [...a].sort((x, y) => x - y)[a.length >> 1];
const show = v => (v === undefined ? 'nothing' : v.toFixed(2));

const l = await lab({ quiet: true });
const w = await webkit();
const s = await site(opt.root, 0);
console.log('site', s.root, '| WebKit', w.version, '|', new Date().toLocaleString('de-CH'));
const record = seconds => import(new URL('./dev/webkit/recorder.js', location.href).href).then(m => m.record(unison.engine, seconds));
const all = [];
let failed = false;
try {
  const host = l.page;
  await host.goto(`${s.url}/index.html?lab&host${query}`);
  await host.waitForFunction('window.unison');
  const room = await host.evaluate('unison.state.room');
  await host.evaluate("unison.chooseSource('test')");
  await host.waitForFunction("unison.state.phase === 'live'");
  await host.evaluate("unison.setDelay('manual', 350)");
  await sleep(3000);
  await host.evaluate(record, 0.5); // so that the first real one starts at once

  for (let i = 1; i <= COUNT; i++) {
    const sat = await w.newPage({ name: 'fresh' + i, width: 390, height: 844 });
    await sat.before(() => {
      const { connect } = AudioNode.prototype;
      AudioNode.prototype.connect = function (to, ...rest) {
        if (!(to instanceof AudioDestinationNode)) return connect.call(this, to, ...rest);
        const g = to.context.__whisper ??= (() => { const n = new GainNode(to.context, { gain: 0.00005 }); connect.call(n, to); return n; })();
        connect.call(this, g, ...rest);
        return to;
      };
    });
    await sat.goto(`${s.url}/index.html?lab${query}#${room}`);
    await sat.waitForFunction('window.unison');
    // Everything about the first seconds is noted by the page itself: questions from outside would disturb it.
    await sat.evaluate(async alone => {
      const { record } = await import(new URL('./dev/webkit/recorder.js', location.href).href);
      window.assumed = [];
      window.t0 = performance.now();
      window.early = new Promise(done => {
        const stop = unison.subscribe(() => {
          const { phase, inSync, outLatencyMs } = unison.state;
          if (outLatencyMs) assumed.push([Math.round(performance.now() - t0), outLatencyMs]);
          if (phase !== 'playing' || !inSync || window.syncedAt) return;
          window.syncedAt = performance.now() - t0;
          done(alone ? new Promise(r => setTimeout(r, 10_000)) : record(unison.engine, 4));
        });
      });
      void unison.attach({ name: 'WebKit' });
    }, !!opt.alone);
    // The host's recording starts earlier and ends later than the satellite's.
    const [a, b] = await Promise.all([opt.alone ? null : host.evaluate(record, 9), sat.evaluate('early')]);
    if (!opt.alone) await sleep(6000);
    const [c, d] = await Promise.all([host.evaluate(record, 4), sat.evaluate(record, 4)]);
    const first = opt.alone ? [] : compare(trackOf(b), trackOf(a), { reachMs: 200 }).map(v => -v), later = compare(trackOf(c), trackOf(d), { reachMs: 200 });
    const more = await sat.evaluate('({ syncedAt, assumed, d: unison.engine.player.diagnose?.() })');
    const from = more.assumed.map(p => p[1]);
    // The player is off by as much as it assumes another latency than it does in the end.
    const last = middle(from.slice(-8)), settled = middle(later);
    const worst = from.slice(4).reduce((m, v) => (Math.abs(v - last) > Math.abs(m - last) ? v : m), last);
    const row = opt.alone ? { early: settled - (worst - last), later: settled } : { first: first[0], early: middle(first), later: settled };
    all.push(row);
    console.log(`${String(i).padStart(2)}: contextTime ${d.blocks.toFixed(2)} blocks behind | in sync after ${Math.round(more.syncedAt)} ms | ${opt.alone ? 'worst in the first 10 s' : `first quarter second ${show(row.first)}, first 4 s`} ${show(row.early)}, later ${show(row.later)}`
      + ` | assumed latency ${Math.min(...from)} to ${Math.max(...from)}${more.d ? ` | ${more.d.rule}, block ${more.d.block}, backlog ${more.d.backlog}, stalls ${more.d.stalls}` : ''}`
      + (sat.log.length ? ' | console: ' + JSON.stringify(sat.log.map(e => e.text)) : ''));

    if (i === 1) console.log('    sound card:', JSON.stringify(await sat.evaluate('({ rate: unison.engine.ctx.sampleRate, outputLatencyMs: unison.engine.ctx.outputLatency * 1000 })')));
    if (i === COUNT && opt.origin) {
      const before = row.later;
      for (const ms of [-40, 0, 100, 0, 5000, 0]) {
        await sat.evaluate(ms => {
          const real = Object.getOwnPropertyDescriptor(Performance.prototype, 'timeOrigin').get;
          Object.defineProperty(performance, 'timeOrigin', { configurable: true, get: () => real.call(performance) + ms });
        }, ms);
        await sleep(6000);
        const [e, f] = await Promise.all([host.evaluate(record, 4), sat.evaluate(record, 4)]);
        const now = middle(compare(trackOf(e), trackOf(f), { reachMs: 200 }));
        const ok = now !== undefined && Math.abs(now - before) < LIMIT;
        failed ||= !ok;
        console.log(`    timeOrigin moved by ${String(ms).padStart(5)} ms: ${show(now)} (before: ${show(before)}) ${await sat.evaluate("unison.state.phase + (unison.state.inSync ? ', says in sync' : '')")} ${ok ? '' : '<-- OFF'}`);
      }
    }
    await sat.close();
  }
  const right = middle(all.map(r => r.later).filter(v => v !== undefined));
  const off = all.map((r, i) => [i + 1, Object.entries(r).filter(([, v]) => v === undefined || Math.abs(v - right) > LIMIT).map(([k]) => k)]).filter(([, k]) => k.length);
  const values = all.flatMap(r => Object.values(r));
  console.log(`settled value ${show(right)} ms; everything between ${show(Math.min(...values))} and ${show(Math.max(...values))}. Off by more than ${LIMIT} ms: ${off.length ? off.map(([i, k]) => `no. ${i} (${k.join(', ')})`).join('; ') : 'none'} of ${COUNT}`);
  failed ||= off.length > 0;
} catch (e) { failed = true; console.log(e.stack); }
await w.close();
await l.close();
s.close();
relay.kill();
console.log(failed ? 'FAILED' : 'OK');
process.exit(failed ? 1 : 0);
