// js/net/link.js between real tabs of a hidden Chrome: reloads, a host in the background, crashes, bad networks.
// What one page can show by itself is in dev/lab/link.html, which runs here too.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { lab } from '../lab.mjs';
import { pathOf } from '../../js/net/link.js';
import { startRelay } from './pipe-road.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
let l, front;
before(async () => {
  l = await lab({ quiet: true });
  // The lab's server says no-store, and such a page never enters the back/forward cache. GitHub Pages does not say it.
  front = createServer(async (req, res) => {
    const r = await fetch(l.url + req.url);
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'text/plain' });
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise(done => front.listen(0, '127.0.0.1', done));
  front.url = `http://localhost:${front.address().port}`;
});
after(async () => { front?.close(); await l?.close(); });

const quantile = (list, p) => {
  const a = [...list].sort((x, y) => x - y);
  return +a[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(1);
};

let room = 0;
// A room with tabs in it, gone when the test is over. `net`: the tabs get page.net(conditions). It has to be on before
// the first connection is made; from then on every change counts at once.
function open(t, { net = false, more = '' } = {}) {
  const name = ++room, pages = [];
  t.after(() => Promise.all(pages.map(p => p.close().catch(() => {}))));
  return async (role, id = '') => {
    const page = await l.newPage();
    pages.push(page);
    if (net) {
      const cdp = await page.createCDPSession();
      await cdp.send('Network.enable');
      page.net = o => cdp.send('Network.emulateNetworkConditions',
        { offline: false, latency: 1, downloadThroughput: -1, uploadThroughput: -1, ...o });
      await page.net({});
    }
    await page.goto(`${front.url}/dev/lab/link-tab.html?room=${name}&role=${role}&id=${id || role}${more}`);
    return page;
  };
}
const isOpen = page => page.waitForFunction('window.lab?.link.state === "open"', { timeout: 15_000, polling: 50 });
const texts = page => page.evaluate('lab.texts()');
const clear = page => page.evaluate('void (lab.log.length = 0)');

for (const name of ['link', 'link-relay']) test(`lab page ${name}`, { timeout: 120_000 }, async t => {
  const page = await l.newPage();
  t.after(() => page.close());
  await page.goto(`${l.url}/dev/lab/${name}.html`);
  await page.waitForFunction('window.done', { timeout: 100_000, polling: 200 });
  const done = await page.evaluate('window.done');
  assert.ok(done.ok, JSON.stringify(done));
});

test('host in a background tab: joins, sound and answers go on', { timeout: 60_000 }, async t => {
  const tab = open(t);
  const host = await tab('host');
  const a = await tab('sat', 'a'), b = await tab('sat', 'b');
  await b.bringToFront();
  await Promise.all([isOpen(a), isOpen(b)]);
  t.diagnostic('host is ' + await host.evaluate('document.visibilityState'));
  await host.evaluate('lab.play(400)');
  await wait(6000);
  const { sent, dropped } = await host.evaluate('lab.stop()');
  await wait(300);
  const got = await b.evaluate('lab.got()');
  t.diagnostic(`one way, ms: p50 ${quantile(got.map(g => g[1]), 0.5)} p99 ${quantile(got.map(g => g[1]), 0.99)} max ${quantile(got.map(g => g[1]), 1)}, ${got.length} of ${sent}`);
  assert.equal(got.length, sent);
  assert.equal(dropped, 0);
  const list = await host.evaluate('lab.list()');
  assert.ok(list.every(p => p.state === 'open' && p.path === 'direct' && p.rtt > 0), JSON.stringify(list));
});

test('reloads: the satellite keeps its place, the host gets everybody back', { timeout: 60_000 }, async t => {
  const tab = open(t);
  const host = await tab('host');
  const a = await tab('sat', 'a'), b = await tab('sat', 'b');
  await Promise.all([isOpen(a), isOpen(b)]);
  await clear(host);
  await a.reload();
  await isOpen(a);
  await wait(300);
  assert.deepEqual(await texts(host), ['leave a left', 'join a']);

  await clear(a); await clear(b);
  await host.reload();
  const from = Date.now();
  await Promise.all([isOpen(a), isOpen(b)]);
  t.diagnostic(`back ${Date.now() - from} ms after the reload`);
  assert.equal((await texts(b))[0], 'lost');
  assert.equal((await host.evaluate('lab.list()')).length, 2);

  await clear(host);
  await b.close();
  await host.waitForFunction('lab.log.length', { timeout: 1000, polling: 50 });
  assert.deepEqual(await texts(host), ['leave b left'], 'a closed tab is known at once');
});

test('back/forward cache, both sides', { timeout: 60_000 }, async t => {
  const tab = open(t);
  const host = await tab('host'), a = await tab('sat', 'a');
  await isOpen(a);
  for (const page of [a, host]) {
    await clear(page);
    await page.goto(`${front.url}/package.json`);
    await wait(500);
    await page.goBack();
    await page.waitForFunction('window.lab', { timeout: 5000 });
    t.diagnostic('restored from the cache: ' + (await texts(page)).includes('from the cache'));
    await isOpen(a);
    await wait(300);
    const list = await host.evaluate('lab.list()');
    assert.deepEqual(list.map(p => p.id + p.state), ['aopen']);
  }
});

test('the host crashes: noticed without a goodbye, and back with a new host', { timeout: 60_000 }, async t => {
  const tab = open(t);
  const host = await tab('host'), a = await tab('sat', 'a');
  await isOpen(a);
  const from = Date.now();
  host.goto('chrome://crash').catch(() => {});
  await a.waitForFunction('lab.link.state === "lost"', { timeout: 8000, polling: 50 });
  t.diagnostic(`noticed after ${Date.now() - from} ms`);
  const again = await tab('host');
  await isOpen(a);
  assert.equal((await again.evaluate('lab.list()')).length, 1);
});

test('Wi-Fi gone for a while, no goodbye possible', { timeout: 90_000 }, async t => {
  const tab = open(t, { net: true });
  const host = await tab('host'), a = await tab('sat', 'a');
  await isOpen(a);
  await host.evaluate('lab.play(400)');
  for (const gone of [1500, 6000, 20_000]) {
    await clear(a); await clear(host);
    await a.evaluate('lab.clear()');
    await wait(500);
    await Promise.all([host.net({ packetLoss: 100 }), a.net({ packetLoss: 100 })]);
    await wait(gone);
    await Promise.all([host.net({}), a.net({})]);
    const back = await a.evaluate('lab.now()');
    await isOpen(a);
    await wait(2500);
    const first = (await a.evaluate('lab.got()')).find(g => g[2] > back);
    t.diagnostic(`gone ${gone} ms: sound again ${Math.round(first[2] - back)} ms after it is back, satellite ${await texts(a)}, host ${await texts(host)}`);
    const list = await host.evaluate('lab.list()');
    assert.deepEqual(list.map(p => p.id + p.state), ['aopen']);
    assert.ok(first[2] - back < 5000);
  }
});

test('no direct way: through the real relay, also after the host reloads', { timeout: 60_000 }, async t => {
  const relay = await startRelay();
  t.after(() => relay.stop());
  const tab = open(t, { more: `&apart&relay=${encodeURIComponent(relay.url)}` });
  const host = await tab('host');
  const a = await tab('sat', 'a'), b = await tab('sat', 'b');
  await Promise.all([isOpen(a), isOpen(b)]);
  await host.evaluate('lab.play(400)');
  await wait(4000);
  const { sent, dropped } = await host.evaluate('lab.stop()');
  await wait(500);
  const got = await a.evaluate('lab.got()');
  t.diagnostic(`${got.length} of ${sent}, ${dropped} dropped, one way, ms: p50 ${quantile(got.map(g => g[1]), 0.5)} p99 ${quantile(got.map(g => g[1]), 0.99)}`);
  assert.ok(got.length >= sent - 2);
  const list = await host.evaluate('lab.list()');
  assert.ok(list.length === 2 && list.every(p => p.path === 'relay' && p.rtt > 0), JSON.stringify(list));

  await clear(a);
  const from = Date.now();
  await host.reload();
  await host.waitForFunction('window.lab?.list().length === 2', { timeout: 15_000, polling: 50 });
  t.diagnostic(`both back ${Date.now() - from} ms after the reload, ${await texts(a)}`);
  assert.deepEqual((await texts(a)).slice(-1), ['open'], 'the session has to hear of the new host');
  assert.equal((await texts(a))[0], 'lost');
  await host.evaluate('lab.play(400)');
  await a.evaluate('lab.clear()');
  await wait(1000);
  assert.ok(await a.evaluate('lab.got().length') > 50);

  await a.close();
  await host.waitForFunction('lab.list().length === 1', { timeout: 6000, polling: 50 });
});

test('a lossy Wi-Fi: nearly every lost packet is repaired within the delay', { timeout: 60_000 }, async t => {
  const tab = open(t, { net: true });
  const host = await tab('host'), a = await tab('sat', 'a');
  await isOpen(a);
  await Promise.all([host.net({ latency: 3, packetLoss: 3 }), a.net({ latency: 3, packetLoss: 3 })]);
  await wait(300);
  await a.evaluate('lab.clear()');
  await host.evaluate('lab.play(400)');
  await wait(10_000);
  const { sent } = await host.evaluate('lab.stop()');
  await wait(600);
  const got = await a.evaluate('lab.got()');
  const inTime = got.filter(g => g[1] < 150).length / sent;
  t.diagnostic(`6 % lost on the way: ${(100 * inTime).toFixed(2)} % there within 150 ms, p95 ${quantile(got.map(g => g[1]), 0.95)} ms`);
  assert.ok(inTime > 0.98);
});

test('a line that is too slow: dropped, never queued', { timeout: 60_000 }, async t => {
  const tab = open(t, { net: true });
  const host = await tab('host'), a = await tab('sat', 'a');
  await isOpen(a);
  await host.net({ uploadThroughput: 60_000, packetQueueLength: 20 }); // bytes per second, a third of what PCM needs
  await wait(300);
  await a.evaluate('lab.clear()');
  await host.evaluate('lab.play(1920)');
  await wait(6000);
  const { sent, dropped } = await host.evaluate('lab.stop()');
  await wait(600);
  const got = await a.evaluate('lab.got()');
  t.diagnostic(`${sent} packets, ${dropped} dropped, ${got.length} arrived, p95 ${quantile(got.map(g => g[1]), 0.95)} ms, max ${quantile(got.map(g => g[1]), 1)} ms`);
  assert.ok(dropped > sent * 0.2);
  assert.ok(quantile(got.map(g => g[1]), 1) < 1500, 'no growing queue');
});

// The shapes browsers really report. Chrome hides addresses it did not learn from us, Firefox has no transport.
test('which way the packets take', () => {
  const stats = (here, there, more = []) => new Map([
    { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
    { id: 'P', type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'L', remoteCandidateId: 'R' },
    { id: 'L', type: 'local-candidate', ...here }, { id: 'R', type: 'remote-candidate', ...there },
    ...more.map((m, i) => ({ id: 'M' + i, type: 'local-candidate', ...m })),
  ].map(s => [s.id, s]));
  const host = address => ({ candidateType: 'host', address });
  const srflx = address => ({ candidateType: 'srflx', address });
  const prflx = address => ({ candidateType: 'prflx', address });

  assert.equal(pathOf(stats(host(''), host(''))), 'direct', 'names resolved in the same network');
  assert.equal(pathOf(stats(host('abc.local'), prflx(''))), 'direct');
  assert.equal(pathOf(stats(host('192.168.1.4'), host('192.168.1.7'))), 'direct');
  assert.equal(pathOf(stats(host(null), srflx('203.0.113.9'), [srflx('203.0.113.9')])), 'direct', 'around our own router');
  assert.equal(pathOf(stats(srflx('198.51.100.2'), srflx('203.0.113.9'))), 'internet');
  assert.equal(pathOf(stats(srflx('198.51.100.2'), prflx(''))), 'internet');
  assert.equal(pathOf(stats({ candidateType: 'relay', address: '10.0.0.1' }, host(''))), 'internet');
  assert.equal(pathOf(stats(host(''), srflx('2003:e7:bf1a:4500::12'), [srflx('2003:e7:bf1a:4500:1c2d:3e4f:5a6b:7c8d')])), 'direct');
  assert.equal(pathOf(stats(host(''), srflx('2a02:8109::12'), [srflx('2003:e7:bf1a:4500:1c2d:3e4f:5a6b:7c8d')])), 'internet');
  assert.equal(pathOf(new Map()), 'unknown');
  const firefox = stats(host('192.168.1.4'), host('192.168.1.7'));
  firefox.delete('T');
  assert.equal(pathOf(firefox), 'direct');
});
