// The satellite in WebKit is the one that plays: a host and a second satellite in the lab's Chrome hear it. Then the host
// takes over, and WebKit once more. Muted and turned down like e2e.mjs.
//
//   node dev/webkit/player.mjs [--relayed]
//
// Between Chrome and WebKit only a constant difference can be told here (see e2e.mjs); the two in Chrome have to be together.
import { lab } from '../lab.mjs';
import { startRelay } from '../test/pipe-road.mjs';
import { webkit } from './webkit.mjs';
import { compare, summary, trackOf } from './compare.mjs';
import { site } from './site.mjs';
import { endBy } from './deadline.mjs';

const RELAYED = process.argv.includes('--relayed');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const relay = await startRelay();
endBy(4, () => relay.stop());
const query = '&relay=' + encodeURIComponent(relay.url);

const cut = () => {
  const { setRemoteDescription } = RTCPeerConnection.prototype;
  RTCPeerConnection.prototype.addIceCandidate = async () => {};
  RTCPeerConnection.prototype.setRemoteDescription = function (d) {
    return setRemoteDescription.call(this, { type: d.type, sdp: d.sdp.replace(/a=candidate.*\r\n/g, '') });
  };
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
const who = "unison.state.playing && unison.state.playing.name + (unison.state.playing.self ? ' (self)' : '')";

let failed = null;
const l = await lab({ quiet: true });
const w = await webkit();
const s = await site();
log('WebKit', w.version);
try {
  const host = l.page, other = await l.newPage();
  for (const p of [host, other]) if (RELAYED) await p.evaluateOnNewDocument(cut);
  await host.goto(`${s.url}/index.html?lab&host${query}`);
  await host.waitForFunction('window.unison', { polling: 50 });
  await host.evaluate('unison.start()');
  const room = await host.evaluate('unison.state.room');
  await other.goto(`${s.url}/index.html?lab${query}#${room}`);
  await other.waitForFunction('window.unison', { polling: 50 });
  await other.evaluate("void unison.attach({ name: 'Chrome' })");
  const sat = await w.newPage({ name: 'sat', width: 390, height: 844, gesture: false });
  await sat.before(whisper);
  if (RELAYED) await sat.before(cut);
  await sat.goto(`${s.url}/index.html?lab${query}#${room}`);
  await sat.waitForFunction('window.unison', { polling: 50 });
  await sat.evaluate("void unison.attach({ name: 'WebKit' })");
  for (const p of [other, sat]) await p.waitForFunction("unison.state.phase === 'quiet'", { timeout: 30_000, polling: 50 });
  log('page', await sat.evaluate('({ rate: unison.engine.ctx.sampleRate, can: unison.state.can })'));

  for (const [name, page] of [['WebKit', sat], ['host', host], ['WebKit', sat]]) {
    const t = Date.now();
    await page.evaluate("void unison.chooseSource('test')");
    await Promise.all([host, other, sat].map(p => p.waitForFunction(page === host ? "unison.state.playing && !unison.state.playing.name.includes('WebKit')" : "unison.state.playing?.name === 'WebKit'", { timeout: 10_000, polling: 30 })));
    await other.waitForFunction(SYNCED, { timeout: 15_000, polling: 50 });
    log(`${name} plays after ${Date.now() - t} ms:`, await host.evaluate(who), '|', await other.evaluate(who), '|', await sat.evaluate(who));
    await sleep(RELAYED ? 6000 : 3000);
    const [a, b, c] = await Promise.all([host.evaluate(record, 4), other.evaluate(record, 4), sat.evaluate(record, 4)]);
    log('  the two in Chrome', JSON.stringify(summary(compare(trackOf(a), trackOf(b)), { a, b })));
    log('  WebKit against the host', JSON.stringify(summary(compare(trackOf(a), trackOf(c)), { a, b: c })));
    log('   one after the other:', compare(trackOf(a), trackOf(c)).map(v => (v.ms ?? v).toFixed(1)).join(' '), '| stalls', await sat.evaluate('JSON.stringify((({ stalls, backlog, block, correction, lead, missed, stampSpread }) => ({ stalls, backlog, block, correction, lead, missed, stampSpread }))(unison.engine.player.diagnose()))'));
  }
  const state = await host.evaluate('({ delay: unison.state.delay, devices: unison.state.devices })');
  log('delay', JSON.stringify(state.delay));
  for (const d of state.devices) log(` ${d.name}: ${d.state} ${d.codec} error ${d.errorMs.toFixed(2)} ms, needs ${Math.round(d.needMs)}, lost ${d.lost}, ${d.path}`);
  log('error over there:', await sat.evaluate('unison.state.error'), '| console:', sat.log.length ? sat.log.map(e => `${e.type}: ${e.text}`).join('\n  ') : 'empty');
} catch (e) { failed = e.stack; }
await w.close();
await l.close();
s.close();
await relay.stop();
log(failed ? 'FAILED: ' + failed : 'OK');
process.exit(failed ? 1 : 0);
