// A satellite in WebKit is the one that plays, as a phone would: the hub is the lab's Chrome, a second satellite another
// Chrome tab. Does its sound reach everybody, and do all of them play it at the same moment?
//
//   node dev/webkit/play.mjs [--kinds=radio,song,file] [--seconds=20] [--delay=350] [--relayed] [--root=another copy]
//
// WebKit stamps when a sample is rendered, Chrome when it is heard. So WebKit against the hub is first measured while the
// hub plays its own beat: `right` is that value, and every line says how far from it things are. Chrome against Chrome needs
// no such help. Muted, WebKit besides at a gain of 0.00005.
//
// A muted page gives Web Audio nothing from a media element after 4.5 s (see webkit.mjs). Songs and files are therefore
// listened to at once and only shortly; the station, which we decode ourselves, for as long as wanted.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { lab } from '../lab.mjs';
import { linkServer } from '../test/link-server.mjs';
import { compare, summary, trackOf } from './compare.mjs';
import { endBy } from './deadline.mjs';
import { site } from './site.mjs';
import { webkit } from './webkit.mjs';

const opt = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const SECONDS = +(opt.seconds || 20), KINDS = (opt.kinds || 'radio,song,file').split(','), LIMIT = 4;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = await new Promise(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
const relay = spawn('python3', [fileURLToPath(new URL('../../relay/relay.py', import.meta.url)), '--host', '127.0.0.1', '--port', String(port)], { stdio: 'ignore' });
endBy(4 + SECONDS / 60, () => relay.kill());
await sleep(700);
const query = '&relay=' + encodeURIComponent(`ws://127.0.0.1:${port}/mqtt`);

const server = await linkServer();
// Noise that never repeats: tones and beats look alike at more than one place.
const noise = fileURLToPath(new URL('../out/link/noise.mp3', import.meta.url));
if (!existsSync(noise)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=color=pink:sample_rate=48000:duration=60:amplitude=0.5:seed=4', '-ac', '2', '-b:a', '128k', noise]);

const s = await site(opt.root, 0), l = await lab({ quiet: true }), w = await webkit();
const cut = () => {
  const { setRemoteDescription } = RTCPeerConnection.prototype;
  RTCPeerConnection.prototype.addIceCandidate = async () => {};
  RTCPeerConnection.prototype.setRemoteDescription = function (d) { return setRemoteDescription.call(this, { type: d.type, sdp: d.sdp.replace(/a=candidate.*\r\n/g, '') }); };
};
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
let failed = false;
try {
  console.log('site', s.root, '| WebKit', w.version);
  const hub = l.page, other = await l.newPage(), phone = await w.newPage({ name: 'phone', width: 390, height: 844 });
  if (opt.relayed) { await hub.evaluateOnNewDocument(cut); await phone.before(cut); }
  await phone.before(whisper);
  await hub.goto(`${s.url}/index.html?lab&host${query}`);
  await hub.waitForFunction('window.unison');
  const room = await hub.evaluate('unison.state.room');
  await hub.evaluate("unison.chooseSource('test')");
  if (opt.delay) await hub.evaluate(d => unison.setDelay('manual', d), +opt.delay);
  for (const [p, name] of [[other, 'Chrome'], [phone, 'WebKit']]) {
    await p.goto(`${s.url}/index.html?lab${query}#${room}`);
    await p.waitForFunction('window.unison');
    await p.evaluate(n => void unison.attach({ name: n }), name);
  }
  for (const p of [other, phone]) await p.waitForFunction(SYNCED, { timeout: 30_000, polling: 100 });
  await sleep(3000);
  const measure = async seconds => {
    const [a, b, c] = await Promise.all([hub, phone, other].map(p => p.evaluate(record, seconds)));
    return { phone: summary(compare(trackOf(a), trackOf(b)), { a, b }), other: summary(compare(trackOf(a), trackOf(c)), { a, b: c }) };
  };
  const base = await measure(6), right = base.phone.medianMs;
  console.log(`the hub plays: WebKit ${right} ms (this is "right"), Chrome satellite ${base.other.medianMs} ms`);

  for (const kind of KINDS) {
    // A title of its own each time: only so is it sure that this one is heard and not the one before.
    const title = `Noise ${kind}`;
    const options = kind === 'radio' ? { link: server.url('radio/noise.mp3'), title } : { link: server.url('open/noise.mp3'), title };
    const t = Date.now();
    await phone.evaluate(async (kind, options) => {
      window.trouble = '';
      const { title } = options;
      if (kind === 'file') options = { files: [new File([await (await fetch(options.link)).blob()], title + '.mp3', { type: 'audio/mpeg' })] };
      void Promise.resolve(unison.chooseSource(kind === 'file' ? 'file' : 'link', options)).catch(e => { trouble = String(e); });
    }, kind, options);
    // Everybody names it as the one that plays, and the hub hears it.
    const got = await hub.waitForFunction(`unison.state.playing?.title === '${title}' && unison.state.phase === 'live'`, { timeout: 15_000, polling: 20 }).then(() => true, () => false);
    if (!got) {
      failed = true;
      console.log(`${kind}: did NOT reach the hub.`, JSON.stringify(await phone.evaluate('({ trouble, error: unison.state.error, source: unison.state.source?.title, playing: unison.state.playing })')), 'hub:', JSON.stringify(await hub.evaluate('({ phase: unison.state.phase, playing: unison.state.playing })')));
      continue;
    }
    const reached = Date.now() - t;
    await sleep(kind === 'radio' ? 2500 : 600);
    const m = await measure(kind === 'radio' ? SECONDS : 2.5);
    const off = m.phone.windows ? m.phone.medianMs - right : NaN;
    const ok = Math.abs(off) < LIMIT && Math.abs(m.other.medianMs) < LIMIT && m.phone.p95FromMedian < 2 && m.other.p95FromMedian < 2;
    failed ||= !ok;
    console.log(`${ok ? 'ok ' : 'BAD'} ${kind}: at the hub after ${reached} ms | WebKit itself ${off.toFixed(2)} ms off, spread ${m.phone.p95FromMedian} | Chrome satellite ${m.other.medianMs} ms off, spread ${m.other.p95FromMedian} | ${m.phone.windows} windows`);
    const seen = p => p.evaluate("({ by: unison.state.playing?.name, kind: unison.state.playing?.kind, title: unison.state.playing?.title, live: unison.state.playing?.controls?.live, err: unison.state.errorMs ?? null, lost: unison.state.lost ?? null })");
    console.log('     ', JSON.stringify({ hub: await seen(hub), other: await seen(other), phone: await seen(phone), delay: await hub.evaluate('unison.state.delay'), path: await phone.evaluate('unison.state.path') }));
  }
  // The hub takes over again.
  const t = Date.now();
  await hub.evaluate("unison.chooseSource('test')");
  await phone.waitForFunction("unison.state.source === null && unison.state.phase === 'playing' && unison.state.inSync", { timeout: 15_000, polling: 50 });
  console.log(`the hub takes over: WebKit follows after ${Date.now() - t} ms`);
  await sleep(2500);
  const back = await measure(4);
  console.log(`      WebKit ${(back.phone.medianMs - right).toFixed(2)} ms off, Chrome satellite ${back.other.medianMs} ms`);
  console.log('console of WebKit:', phone.log.length ? JSON.stringify(phone.log.map(e => e.type + ': ' + e.text)) : 'empty');
} catch (e) { failed = true; console.log(e.stack); }
await w.close(); await l.close(); s.close(); server.close(); relay.kill();
console.log(failed ? 'FAILED' : 'OK');
process.exit(failed ? 1 : 0);
