// Finding each other, against our own relay (relay/relay.py) on this computer. The public ones are only looked at by
// hand: dev/lab/signal-live.html.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { MqttClient, packet, parse } from '../../js/net/mqtt.js';
import { deriveRoom, seal, unseal } from '../../js/net/crypto.js';
import { createFilter, openSignal } from '../../js/net/signal.js';

const RELAY = fileURLToPath(new URL('../../relay/relay.py', import.meta.url));
const wait = ms => new Promise(r => setTimeout(r, ms));

const running = new Set();
async function relay(port = 0) {
  const child = spawn(process.env.PYTHON || 'python3', [RELAY, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  running.add(child);
  const [line] = await once(child.stdout, 'data');
  const at = +/:(\d+)\s*$/.exec(line)[1];
  return {
    port: at, url: `ws://127.0.0.1:${at}/mqtt`,
    async stop() { child.kill(); await once(child, 'exit'); running.delete(child); },
    freeze() { child.kill('SIGSTOP'); }, // looks connected, says nothing: what a phone finds after sleep
    thaw() { child.kill('SIGCONT'); },
  };
}

const signals = new Set();
function peer(options) {
  const s = openSignal(options);
  const p = { s, got: [], state: null, send: (to, data) => s.send(to, data) };
  s.onmessage = m => p.got.push(m);
  s.onstate = x => { p.state = x; };
  signals.add(s);
  return p;
}

async function until(check, what, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(10)) if (check()) return;
  assert.fail('never happened: ' + what);
}

after(() => {
  for (const s of signals) s.close();
  for (const c of running) c.kill();
});

test('two devices find each other, whoever comes first', async () => {
  const r = await relay();
  const sat = peer({ room: 'K7MX2P', role: 'sat', id: 's1', relays: [r.url] });
  sat.send('host', { offer: 1 }); // nothing is connected yet
  await until(() => sat.state?.up === 1, 'satellite connected');
  const host = peer({ room: 'K7MX2P', role: 'host', id: 'h1', relays: [r.url] });
  await until(() => host.state?.up === 1, 'host connected');
  assert.deepEqual(host.got, []); // was not there: the link repeats its offers for this
  sat.send('host', { offer: 2 });
  await until(() => host.got.length, 'offer');
  assert.deepEqual(host.got, [{ from: 's1', data: { offer: 2 } }]);
  host.send('s1', { answer: 2 });
  await until(() => sat.got.length, 'answer');
  assert.deepEqual(sat.got, [{ from: 'h1', data: { answer: 2 } }]);
  assert.equal(host.got.length, 1, 'does not hear itself');
});

test('what is sent before anything is connected goes out in order', async () => {
  const r = await relay();
  const host = peer({ room: 'AAAAAA', role: 'host', id: 'h', relays: [r.url] });
  await until(() => host.state?.up === 1, 'host connected');
  const sat = peer({ room: 'AAAAAA', role: 'sat', id: 's', relays: [r.url] });
  for (let i = 0; i < 20; i++) sat.send('host', i);
  await until(() => host.got.length === 20, 'all twenty');
  assert.deepEqual(host.got.map(m => m.data), Array.from({ length: 20 }, (_, i) => i));
});

test('several relays: each message arrives once, a dead relay does not matter', async () => {
  const [a, b, c] = [await relay(), await relay(), await relay()];
  await c.stop();
  const relays = [a.url, b.url, c.url, 'nonsense'];
  const host = peer({ room: 'BBBBBB', role: 'host', id: 'h', relays });
  const s1 = peer({ room: 'BBBBBB', role: 'sat', id: 's1', relays });
  const s2 = peer({ room: 'BBBBBB', role: 'sat', id: 's2', relays });
  await until(() => [host, s1, s2].every(p => p.state?.up === 2), 'two relays up everywhere');
  assert.equal(host.state.total, 4);
  assert.equal(host.state.relays[2].state, 'waiting');
  for (let i = 0; i < 10; i++) { s1.send('host', i); host.send('s2', i); }
  await until(() => host.got.length >= 10 && s2.got.length >= 10, 'messages');
  await wait(200);
  assert.equal(host.got.length, 10);
  assert.equal(s2.got.length, 10);
  assert.equal(s1.got.length, 0, 'not for this one');
});

test('two devices that share only one relay, and it comes up late', async () => {
  const a = await relay(), b = await relay();
  const { port } = b;
  await b.stop();
  const sat = peer({ room: 'CCCCCC', role: 'sat', id: 's', relays: [a.url, b.url] });
  sat.send('host', 'hello');
  await until(() => sat.state?.up === 1, 'first relay');
  await wait(100); // it has gone out there
  await relay(port);
  const host = peer({ room: 'CCCCCC', role: 'host', id: 'h', relays: [b.url] });
  await until(() => host.got.length, 'the message through the other relay');
  assert.equal(host.got[0].data, 'hello');
});

test('a wrong code hears nothing, and a watcher can neither read, fake nor repeat', async () => {
  const r = await relay();
  const host = peer({ room: 'DDDDDD', role: 'host', id: 'h', relays: [r.url] });
  const sat = peer({ room: 'DDDDDD', role: 'sat', id: 's', relays: [r.url] });
  const other = peer({ room: 'DDDDDE', role: 'host', id: 'h', relays: [r.url] });
  await until(() => [host, sat, other].every(p => p.state?.up === 1), 'all connected');

  const { topic } = await deriveRoom('DDDDDD');
  assert.match(topic, /^unison1\/[0-9a-f]{32}$/);
  const watcher = new MqttClient(r.url), seen = [];
  watcher.onmessage = (_, bytes) => seen.push(bytes);
  await watcher.open();
  await watcher.subscribe(topic);

  sat.send('host', { sdp: 'secret-word' });
  await until(() => host.got.length && seen.length, 'message');
  assert.equal(other.got.length, 0);
  assert.ok(!Buffer.from(seen[0]).toString('latin1').includes('secret'));

  watcher.publish(topic, seen[0]);                                       // again, as it was
  const bent = seen[0].slice(); bent[40] ^= 1;
  watcher.publish(topic, bent);                                          // changed
  watcher.publish(topic, await seal(await deriveRoom('DDDDDE'), {}));    // made with another key
  watcher.publish(topic, new Uint8Array(0));
  watcher.publish(topic, crypto.getRandomValues(new Uint8Array(5000)));  // noise
  sat.send('host', 'still fine');
  await until(() => host.got.length > 1, 'the next real one');
  assert.deepEqual(host.got.map(m => m.data), [{ sdp: 'secret-word' }, 'still fine']);
  watcher.close();
});

test('comes back after the relay restarts and brings what was sent meanwhile', async () => {
  let r = await relay();
  const { port } = r;
  const host = peer({ room: 'EEEEEE', role: 'host', id: 'h', relays: [r.url] });
  const sat = peer({ room: 'EEEEEE', role: 'sat', id: 's', relays: [r.url] });
  await until(() => host.state?.up === 1 && sat.state?.up === 1, 'connected');
  sat.send('host', 'before');
  await until(() => host.got.length === 1, 'first message');
  await r.stop();
  await until(() => host.state.up === 0 && sat.state.up === 0, 'loss noticed');
  sat.send('host', 'meanwhile');
  r = await relay(port);
  await until(() => host.state.up === 1 && sat.state.up === 1, 'back');
  sat.send('host', 'after');
  await until(() => host.got.some(m => m.data === 'after'), 'message after the restart');
  // 'meanwhile' may have left before the host was back. Its twin would have come through a second relay.
  assert.equal(host.got.filter(m => m.data === 'before').length, 1);
  assert.equal(host.got.filter(m => m.data === 'after').length, 1);
});

test('a page that is looked at again does not wait for its next attempt', async () => {
  const r = await relay();
  const { port } = r;
  await r.stop();
  // As in a browser: the page tells when it becomes visible.
  const page = globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  const network = new EventTarget();
  globalThis.addEventListener = network.addEventListener.bind(network);
  globalThis.removeEventListener = network.removeEventListener.bind(network);
  const { random } = Math;
  Math.random = () => 0.5; // no spread between attempts
  try {
    for (const [i, wake] of [
      () => { page.visibilityState = 'visible'; page.dispatchEvent(new Event('visibilitychange')); },
      () => { page.visibilityState = 'hidden'; network.dispatchEvent(new Event('online')); },
    ].entries()) {
      const p = peer({ room: 'FFFFFF', role: 'sat', id: 's' + i, relays: [r.url] });
      await wait(4500); // tried at 0, 1 and 3 seconds; the next one is at 7
      assert.equal(p.state.relays[0].state, 'waiting');
      const again = await relay(port);
      const from = Date.now();
      wake();
      await until(() => p.state.up === 1, 'connected', 600);
      assert.ok(Date.now() - from < 600);
      again.freeze();
      wake();
      await until(() => p.state.up === 0, 'the dead connection noticed', 5000);
      again.thaw();
      await until(() => p.state.up === 1, 'connected again', 3000);
      p.s.close();
      await again.stop();
    }
  } finally {
    Math.random = random;
    delete globalThis.document;
    delete globalThis.addEventListener;
    delete globalThis.removeEventListener;
  }
});

test('big messages', async () => {
  const r = await relay();
  const host = peer({ room: 'GGGGGG', role: 'host', id: 'h', relays: [r.url] });
  const sat = peer({ room: 'GGGGGG', role: 'sat', id: 's', relays: [r.url] });
  await until(() => host.state?.up === 1 && sat.state?.up === 1, 'connected');
  for (const n of [100, 6000, 25_000]) {
    const data = { sdp: 'ä'.repeat(n / 2) };
    sat.send('host', data);
    await until(() => host.got.at(-1)?.data.sdp === data.sdp, n + ' characters');
  }
  assert.throws(() => sat.send('host', 'x'.repeat(40_000)), /Too much/);
});

test('what was sent just before closing still goes out', async () => {
  const r = await relay();
  const host = peer({ room: 'HHHHHH', role: 'host', id: 'h', relays: [r.url] });
  const sat = peer({ room: 'HHHHHH', role: 'sat', id: 's', relays: [r.url] });
  await until(() => host.state?.up === 1 && sat.state?.up === 1, 'connected');
  host.send('s', 'bye');
  host.s.close();
  await until(() => sat.got.length, 'the last word');
  assert.equal(sat.got[0].data, 'bye');
});

test('the filter: clocks may be wrong or jump, held-up messages are dropped', () => {
  const MIN = 60_000;
  const f = createFilter({ id: 'h', role: 'host', session: 'me' });
  let n = 0;
  // sent and here: [wall clock, page clock] of the sender when it left, and of us when it arrived
  const msg = (sent, here, more) => f({ id: 'm' + n++, session: 'a', from: 's', to: 'host', time: sent, ...more }, ...here);
  assert.ok(msg([0, 0], [7 * MIN, 1000]), 'clock seven minutes behind');
  assert.ok(msg([MIN, MIN], [8 * MIN, MIN + 1000]));
  assert.ok(!msg([MIN, MIN], [10 * MIN, 3 * MIN]), 'two minutes on the way');
  assert.ok(msg([4 * MIN, 4 * MIN], [11 * MIN, 4 * MIN + 1000]), 'the next one is in time');
  assert.ok(msg([-60 * MIN, 5 * MIN], [12 * MIN, 5 * MIN + 1000]), 'its wall clock was set back an hour');
  assert.ok(msg([8 * MIN, 6 * MIN], [15 * MIN, 9 * MIN]), 'its page clock stood still while it slept');
  assert.ok(msg([-50 * MIN, 10 * MIN], [22 * MIN, 13 * MIN]), 'set back once more, long after it slept');
  assert.ok(!msg([-49 * MIN, 11 * MIN], [25 * MIN, 16 * MIN]), 'held up is still held up');
  assert.ok(!msg([20 * MIN, 9 * MIN], [27 * MIN, 9 * MIN], { session: 'me' }), 'our own');
  assert.ok(!msg([20 * MIN, 9 * MIN], [27 * MIN, 9 * MIN], { to: 'somebody' }), 'for somebody else');
  assert.ok(msg([20 * MIN, 9 * MIN], [27 * MIN, 9 * MIN], { to: 'h' }), 'by its id');
  assert.ok(msg([20 * MIN, 9 * MIN], [27 * MIN, 9 * MIN], { from: 'h' }), 'another tab with the same id');
  assert.ok(msg([20 * MIN, 9 * MIN], [27 * MIN, 9 * MIN], { id: 'twice' }));
  assert.ok(!msg([20 * MIN, 9 * MIN], [27 * MIN, 9 * MIN], { id: 'twice' }), 'came through another relay already');
  for (const bad of [null, 1, 'x', {}, { id: 'q', to: 'host' }]) assert.ok(!f(bad));
});

test('packets split and joined at any place', () => {
  const sizes = [0, 1, 127, 128, 16_383, 16_384, 70_000];
  const all = Buffer.concat(sizes.map((n, i) => packet(0x30 + i % 2, [], new Uint8Array(n).fill(i))));
  for (const step of [1, 2, 3, 1000, all.length]) {
    const got = [];
    let left = new Uint8Array(0);
    for (let i = 0; i < all.length; i += step) {
      left = parse(Buffer.concat([left, all.subarray(i, i + step)]), (first, body) => {
        got.push(body.length);
        assert.ok(body.every(b => b === got.length - 1));
      });
    }
    assert.deepEqual(got, sizes);
    assert.equal(left.length, 0);
  }
  assert.throws(() => parse(Uint8Array.of(0x30, 255, 255, 255, 255, 1), () => {}), /bad length/);
  assert.throws(() => parse(Uint8Array.of(0x30, 255, 255, 255, 127), () => {}), /too big/);
});

test('the same code always gives the same room, another one never', async () => {
  const [a, b, c] = await Promise.all(['K7MX2P', 'K7MX2P', 'K7MX2Q'].map(deriveRoom));
  // Written down here, because devices with an older version of the page must still meet the others.
  assert.equal(a.topic, 'unison1/0a4668b741f7c2afe1d7e9a31f5d2fc2');
  assert.equal(a.pass, 'b6408e10724f8c2b7262e2ebb6e61c94');
  assert.notEqual(a.topic, c.topic);
  const sealed = await seal(a, { hello: 'you' });
  assert.deepEqual(await unseal(b, sealed), { hello: 'you' });
  assert.equal(await unseal(c, sealed), null);
});
