// The two sessions (js/session/) between real pages: who plays, wishes, the stage, buttons at a distance, a microphone that
// lines everybody up. How well they are in sync is for dev/e2e.mjs. The stage and the listening are stand-ins here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lab.mjs';
import { startRelay } from './pipe-road.mjs';

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1';
const STAGE = `const fail = (code, m) => Object.assign(new Error(m), { code });
export const stage = { state: 'closed', onstate: null,
  async open() { if (this.state === 'open') return; this.to('opening'); await new Promise(r => setTimeout(r, 100)); this.to('open'); }, resume() {},
  to(s) { this.state = s; this.onstate?.(s); } };
export async function createStageSource({ ctx, link }) {
  if (link.includes('broken')) throw fail('link-failed', 'x');
  await stage.open();
  const node = new OscillatorNode(ctx);
  node.start();
  return { kind: 'stage', title: link, surface: 'browser', localMuted: true, node, stop() { node.stop(); },
    controls: { paused: false, position: 0, duration: 30000, index: 0, count: 1, preview: true, pause() {}, play() {} } };
}
window.stage = stage;`;
const CHECK = `export async function lineUpByEar({ devices, reference, signal, onprogress }) {
  window.asked = devices.map(d => [d.name, d.trim]);
  onprogress({ step: 'listening', done: 0, total: 1000 });
  const last = devices.at(-1);
  last.mute(true);
  await new Promise(r => setTimeout(r, 1200));
  signal.throwIfAborted();
  last.mute(false);
  onprogress({ step: 'checking', done: 900, total: 1000 });
  last.setTrim(12);
  return { changed: true, spreadMs: 0.7, beforeMs: 12, why: '', parts: devices.map(d => ({ id: d.id, heard: true, confidence: 1 })), trims: {} };
}`;

let l, relay;
before(async () => { relay = await startRelay(); l = await lab({ quiet: true }); });
after(async () => { await l?.close(); await relay?.stop(); });

async function page(code, { phone = false, name, url = relay.url } = {}) {
  const context = await l.browser.createBrowserContext(); // storage of its own, like another device
  const p = l.watch(await context.newPage());
  if (phone) await p.setUserAgent(PHONE);
  await p.setRequestInterception(true);
  p.on('request', r => {
    const { pathname } = new URL(r.url());
    const js = body => r.respond({ contentType: 'text/javascript', body });
    if (pathname === '/js/stage/stage.js') js(STAGE);
    else if (pathname === '/js/sync/check.js') js(CHECK);
    else r.continue();
  });
  await p.goto(`${l.url}/index.html?lab${code ? '' : '&host'}&relay=${encodeURIComponent(url)}${code ? '#' + code : ''}`);
  await p.waitForFunction('window.unison');
  await p.evaluate(() => { window.wishes = []; let was; unison.subscribe(s => { if (s.wish?.state !== was) wishes.push(was = s.wish?.state); }); });
  if (code) {
    await p.evaluate(n => { unison.attach({ name: n }); }, name);
    await p.waitForFunction("['quiet', 'playing'].includes(unison.state.phase)", { timeout: 20_000, polling: 50 });
  } else await p.evaluate('unison.start()');
  return p;
}
const get = (p, what) => p.evaluate(`unison.state.${what}`);
const until = (p, what, ms = 8000) => p.waitForFunction(what, { timeout: ms, polling: 30 }).catch(async () => {
  assert.fail(`never: ${what}\n${JSON.stringify(await p.evaluate('unison.state'))}`);
});
async function room(t, ...others) {
  const host = await page('');
  const all = [host];
  for (const o of others) all.push(await page(await get(host, 'room'), o));
  t.after(() => Promise.all(all.map(p => p.browserContext().close().catch(() => {}))));
  return all;
}

test('everybody sees who plays, the buttons reach it, and stopping or leaving ends it', { timeout: 60_000 }, async t => {
  const [host, a, b] = await room(t, { name: 'Mia', phone: true }, { name: 'Jonas', phone: true });
  assert.deepEqual((await get(a, 'devices')).map(d => [d.name, d.self, d.stage]), [['Mia', true, 'none'], [(await get(host, 'devices[0].name')), false, 'closed'], ['Jonas', false, 'none']]);
  await a.evaluate(async () => {
    const { noise } = await import('./dev/lab/e2e-recorder.js');
    unison.chooseSource('file', { files: ['One', 'Two'].map((name, i) => noise({ name, rms: 0.1, seconds: 20, seed: i + 1 })) });
  });
  for (const p of [host, b]) await until(p, "unison.state.playing?.title === 'One' && unison.state.playing.controls.count === 2");
  assert.deepEqual([await get(host, 'playing.name'), await get(host, 'playing.self'), await get(a, 'playing.self'), await get(b, 'source')], ['Mia', false, true, null]);
  await until(host, "unison.state.phase === 'live'");
  await until(b, "unison.state.phase === 'playing'");

  await b.evaluate("unison.transport('next')");
  await until(a, "unison.state.source.title === 'Two'");
  await until(b, "unison.state.playing.title === 'Two' && unison.state.playing.controls.index === 1");
  await host.evaluate("unison.transport('pause')");
  await until(b, 'unison.state.playing.controls.paused');
  await until(host, "unison.state.phase === 'paused'");
  await until(b, "unison.state.phase === 'quiet'");
  await a.evaluate("unison.transport('play')");
  await until(b, "unison.state.phase === 'playing'");

  await a.evaluate("unison.setName('Mia 2')");
  await until(b, "unison.state.playing.name === 'Mia 2'");

  await a.evaluate('unison.stopSource()');
  for (const p of [host, a, b]) await until(p, 'unison.state.playing === null');
  await until(host, "unison.state.phase === 'idle'");

  await b.evaluate("unison.chooseSource('test')");
  await until(host, "unison.state.playing?.name === 'Jonas'");
  await host.evaluate("unison.chooseSource('test')");
  await until(b, 'unison.state.source === null && unison.state.playing?.self === false');
  await b.evaluate("unison.chooseSource('test')");
  await until(host, "unison.state.source === null && unison.state.playing?.name === 'Jonas'");
  await b.evaluate('unison.detach()');
  await until(host, "unison.state.playing === null && unison.state.phase === 'idle'");
  assert.equal(await get(b, 'source'), null);
});

test('chooseSource before attaching attaches as well, and what cannot play says so', { timeout: 60_000 }, async t => {
  const [host] = await room(t);
  const code = await get(host, 'room');
  const a = await page(code, { name: 'Mia', phone: true });
  t.after(() => a.browserContext().close().catch(() => {}));
  await a.evaluate('unison.detach()');
  await until(a, "unison.state.phase === 'detached'");
  await a.evaluate("unison.chooseSource('test')");
  await until(host, "unison.state.playing?.name === 'Mia'");
  await a.evaluate("unison.chooseSource('file', { file: new File(['no sound'], 'x.txt', { type: 'text/plain' }) })");
  await until(a, "unison.state.error?.code === 'file-unsupported'");
  assert.equal(await get(host, 'playing.name'), 'Mia', 'what played before goes on');
  await a.evaluate('unison.dismissError()');
  assert.equal(await get(a, 'error'), null);
});

test('wishes: nobody, asks, an open stage, and one that fails', { timeout: 90_000 }, async t => {
  const [host, phone, computer] = await room(t, { name: 'Mia', phone: true }, { name: 'Desk' });
  const link = 'https://youtu.be/one';
  await phone.evaluate(u => unison.wish(u, 'One'), link);
  await until(host, `unison.state.asked?.link === '${link}'`);
  assert.deepEqual(await get(host, 'asked'), { link, by: 'Mia', title: 'One' });
  assert.equal(await get(computer, 'asked'), null);
  await until(phone, "unison.state.wish?.state === 'asks'");
  await host.evaluate("unison.chooseSource('stage', { link: unison.state.asked.link })");
  await until(phone, "unison.state.wish?.state === 'playing' && unison.state.playing?.kind === 'stage'");
  assert.equal(await get(host, 'asked'), null);

  // Its stage is open now, so the next one goes there without a question. Once it is closed, to the other computer.
  await until(phone, "unison.state.devices.find(d => d.stage === 'open')");
  await phone.evaluate("unison.wish('https://youtu.be/two')");
  await until(phone, "unison.state.wish?.state === 'playing' && unison.state.playing?.title === 'https://youtu.be/two'");
  await host.evaluate('unison.stopSource()');
  await until(phone, 'unison.state.wish === null');
  await host.evaluate('stage.to("closed")');
  await computer.evaluate('unison.openStage()');
  await until(phone, "unison.state.devices.find(d => d.name === 'Desk').stage === 'open'");
  assert.equal(await get(computer, 'stage'), 'open');
  await phone.evaluate(u => unison.wish(u), link);
  await until(phone, "unison.state.wish?.state === 'playing' && unison.state.playing?.name === 'Desk'");
  assert.deepEqual([await get(phone, 'wish.on'), await get(phone, 'wish.by'), await get(phone, 'playing.controls.preview')], ['Desk', 'Mia', true]);
  await phone.evaluate("unison.wish('https://youtu.be/broken')");
  await until(phone, "unison.state.wish?.state === 'failed'");
  await phone.evaluate("unison.chooseSource('test')");
  await until(computer, 'unison.state.source === null');

  // A computer that is asked by its own person needs no question.
  await computer.evaluate('stage.to("closed")');
  await until(host, "unison.state.devices.find(d => d.name === 'Desk').stage === 'closed'");
  await computer.evaluate(u => unison.wish(u), link);
  await until(phone, "unison.state.playing?.name === 'Desk' && unison.state.playing.kind === 'stage'");
  assert.equal(await get(host, 'asked'), null);
});

test('a wish where no computer is', { timeout: 60_000 }, async t => {
  const [host, phone] = await room(t, { name: 'Mia', phone: true });
  await host.evaluate(() => { Object.defineProperty(navigator, 'userAgentData', { value: null }); });
  await host.setUserAgent(PHONE);
  await host.reload();
  await host.waitForFunction('window.unison');
  await until(phone, "unison.state.phase === 'quiet' && unison.state.devices.every(d => d.stage === 'none')");
  await phone.evaluate("unison.wish('https://youtu.be/one')");
  await until(phone, "unison.state.wish?.state === 'nobody'");
});

test('a phone lines everybody up', { timeout: 60_000 }, async t => {
  const [host, phone, other] = await room(t, { name: 'Mia', phone: true }, { name: 'Jonas', phone: true });
  await host.evaluate("unison.chooseSource('test')");
  await until(other, "unison.state.phase === 'playing' && unison.state.inSync");
  const isMuted = () => other.evaluate('unison.engine.player.muted');
  phone.evaluate('unison.lineUp()');
  await until(other, 'unison.engine.player.muted');
  assert.equal(await get(other, 'muted'), false, 'not the person’s own setting');
  await host.evaluate('unison.lineUp()');
  assert.deepEqual([await get(host, 'lineup.step'), await get(host, 'lineup.why')], ['failed', 'busy']);
  await until(phone, "unison.state.lineup?.step === 'done'");
  assert.deepEqual(await phone.evaluate('asked.map(d => d[0]).slice(1)'), ['Mia', 'Jonas']);
  assert.deepEqual([await get(phone, 'lineup.spreadMs'), await get(phone, 'lineup.beforeMs')], [0.7, 12]);
  await until(other, 'unison.state.tuned && unison.state.trim === 12');
  assert.equal(await isMuted(), false);
  assert.ok((await get(host, 'devices')).every(d => d.tuned));

  // It goes in the middle: nobody stays silent.
  await phone.evaluate('unison.dismissLineUp()');
  phone.evaluate('unison.lineUp()').catch(() => {});
  await until(other, 'unison.engine.player.muted');
  await phone.close();
  await until(other, '!unison.engine.player.muted', 6000);
});

test('clicks need two devices that can be heard', { timeout: 60_000 }, async t => {
  const [host] = await room(t);
  await host.evaluate('unison.tune()');
  assert.deepEqual([await get(host, 'tuning.step'), await get(host, 'tuning.message')], ['failed', 'alone']);
  assert.equal(await get(host, 'devices[0].tuned'), false);
});

const kept = p => p.evaluate(() => { const { name, color, role, trim, layout, gain } = unison.state; return { name, color, role, trim, layout, gain }; });
const orphans = pages => Promise.all(pages.map(p => until(p, "unison.state.orphan && unison.state.phase === 'lost'", 15_000)));

test('the host is gone: two tap at once, one carries on, everything is kept; then that one goes as well', { timeout: 120_000 }, async t => {
  const [host, a, b, c] = await room(t, { name: 'Mia', phone: true }, { name: 'Jonas', phone: true }, { name: 'Ada', phone: true });
  await host.evaluate(() => {
    const id = name => unison.state.devices.find(d => d.name === name).id;
    unison.setDevice(id('Mia'), { x: -0.8, y: -0.6, trim: 7 });
    unison.setDevice(id('Jonas'), { role: 'sub', gain: 0.5 });
    unison.setDevice(id('Ada'), { x: 0.8, y: 0.7, name: 'Kitchen' });
    unison.setLayout('surround');
  });
  await until(c, "unison.state.name === 'Kitchen' && unison.state.layout === 'surround'");
  await new Promise(r => setTimeout(r, 1500)); // everybody hears what to keep at most a second later
  const before = await Promise.all([a, b, c].map(kept));
  assert.equal(before[0].trim, 7);
  await a.evaluate("unison.chooseSource('test')");
  await until(c, "unison.state.phase === 'playing'");
  const hostName = await get(host, 'devices[0].name');

  await host.goto('about:blank');
  await orphans([a, b, c]);
  await Promise.all([a, b].map(p => p.evaluate('unison.carryOn()')));
  await until(c, "!unison.state.orphan && unison.state.phase === 'playing'");
  for (const p of [a, b]) await until(p, "unison.state.phase === 'playing' && unison.state.playing.name === 'Mia'");
  await new Promise(r => setTimeout(r, 2500)); // whoever was second has noticed by now
  const hubs = await Promise.all([a, b, c].map(p => get(p, 'hub')));
  assert.equal(hubs.filter(Boolean).length, 1, JSON.stringify(hubs));
  assert.deepEqual(await Promise.all([a, b, c].map(kept)), before);
  const holder = [a, b][hubs.indexOf(true)], other = [a, b][hubs.indexOf(false)], names = ['Mia', 'Jonas'];
  assert.equal(await get(c, 'hostName'), names[hubs.indexOf(true)]);
  assert.deepEqual((await get(holder, 'devices')).map(d => d.state === 'away').filter(Boolean).length, 1, 'only the first host is missing');
  assert.ok((await get(c, 'devices')).some(d => d.name === hostName && d.state === 'away'));

  // Everything goes on as before: somebody takes over, the buttons, a new name.
  await c.evaluate("unison.chooseSource('test')");
  for (const p of [a, b]) await until(p, "unison.state.playing?.name === 'Kitchen' && unison.state.source === null");
  await holder.evaluate("unison.setName('Boss')");
  await until(c, "unison.state.hostName === 'Boss'");
  await holder.evaluate("unison.chooseSource('test')");
  await until(c, "unison.state.playing?.name === 'Boss' && unison.state.source === null");

  await holder.evaluate('unison.detach()');
  assert.equal(await get(holder, 'hub'), false);
  await orphans([other, c]);
  await c.evaluate('unison.carryOn()');
  await until(other, "unison.state.hostName === 'Kitchen' && unison.state.phase === 'quiet'");
  // The one that left attaches again, like anybody.
  holder.evaluate('unison.attach()');
  await until(holder, "unison.state.phase === 'quiet' && unison.state.hostName === 'Kitchen' && !unison.state.hub");
});

test('a page that was loaded again can carry on, and a reloaded host gets its room back when nobody did', { timeout: 120_000 }, async t => {
  const [host, a, b] = await room(t, { name: 'Mia', phone: true }, { name: 'Jonas', phone: true });
  await host.reload();
  await host.waitForFunction('window.unison', { polling: 50 });
  for (const p of [a, b]) await until(p, "unison.state.phase === 'quiet'");
  assert.deepEqual([await get(a, 'orphan'), await get(host, 'hub')], [false, true]);

  await host.goto('about:blank');
  await a.reload();
  await a.waitForFunction('window.unison', { polling: 50 });
  a.evaluate('unison.attach()');
  await orphans([a, b]);
  await a.evaluate('unison.carryOn()');
  await until(b, "unison.state.phase === 'quiet' && unison.state.hostName === 'Mia'");

  await host.goBack();
  await host.waitForFunction("window.unison && document.body.dataset.view === 'sat'", { polling: 50, timeout: 10_000 });
  host.evaluate('unison.attach()');
  await until(host, "unison.state.phase === 'quiet' && unison.state.hostName === 'Mia'");
});

test('nobody offers to carry on while the meeting points are out of reach: it may only be this device', { timeout: 90_000 }, async t => {
  const own = await startRelay();
  t.after(() => own.stop());
  const host = await page('', { url: own.url }), a = await page(await get(host, 'room'), { name: 'Mia', phone: true, url: own.url });
  t.after(() => Promise.all([host, a].map(p => p.browserContext().close().catch(() => {}))));
  await own.stop();
  await new Promise(r => setTimeout(r, 1500));
  await host.goto('about:blank');
  await until(a, "unison.state.phase === 'lost'");
  await new Promise(r => setTimeout(r, 8000));
  assert.equal(await get(a, 'orphan'), false);
});
