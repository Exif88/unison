// Sound through our own relay (js/net/pipe.js and /sound in relay/relay.py), over good and bad roads.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { openPipe } from '../../js/net/pipe.js';
import { deriveRoom } from '../../js/net/crypto.js';
import { decodePacket } from '../../js/net/packet.js';
import { now } from '../../js/time.js';
import { percentile, play, startRelay, startRoad, wait } from './pipe-road.mjs';

const cleanup = [];
after(async () => { for (const fn of cleanup.reverse()) await fn(); });

async function relay(...args) {
  const r = await startRelay(...args);
  cleanup.push(() => r.stop());
  return r;
}
async function road(...args) {
  const r = await startRoad(...args);
  cleanup.push(() => r.close());
  return r;
}

function peer(options) {
  const pipe = openPipe({ room: 'K7MX2P', ...options });
  const p = { pipe, ctrl: [], sound: [], states: [], clocks: [] };
  pipe.onstate = s => p.states.push(s);
  pipe.onmessage = ({ channel, from, data, at }) => {
    if (channel === 'ctrl') p.ctrl.push({ from, data });
    if (channel === 'audio') { const s = decodePacket(data); p.sound.push({ seq: s.seq, late: at - s.pts, prev: s.prev, size: s.data.length }); }
    if (channel === 'clock') p.clocks.push({ from, data, at });
  };
  cleanup.push(() => pipe.close());
  return p;
}
// The relay as it ran before a satellite could play: it hangs up on one that sends sound (kind 1).
async function oldRelay() {
  const file = new URL('../out/relay-old.py', import.meta.url);
  const now = await readFile(new URL('../../relay/relay.py', import.meta.url), 'utf8');
  const old = now.replace(", 'up': 1}", '}').replace('        if len(data) < 5:\n', '        if self.seat != HOST or len(data) < 5:\n');
  assert.equal(now.length - old.length, ", 'up': 1".length - 'self.seat != HOST or '.length, 'relay.py looks different now');
  await writeFile(file, old);
  return relay(0, [], file);
}

const host = (url, more) => peer({ url, role: 'host', id: 'h', ...more });
const sat = (url, n, more) => peer({ url, role: 'sat', id: 's' + n, ...more });

async function until(check, what, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(10)) if (check()) return;
  assert.fail('never happened: ' + what);
}
const bytes = (...b) => new Uint8Array(b).buffer;

// The host answers every clock message, like the hub does. Returns the round trips measured by one satellite.
function clocks(h, s, everyMs = 100) {
  const trips = [], old = h.pipe.onmessage, sOld = s.pipe.onmessage;
  h.pipe.onmessage = m => { if (m.channel === 'clock') h.pipe.send('clock', m.data, [m.from]); else old(m); };
  s.pipe.onmessage = m => { if (m.channel === 'clock') trips.push(m.at - new Float64Array(m.data)[1]); else sOld(m); };
  const timer = setInterval(() => s.pipe.send('clock', Float64Array.of(2, now()).buffer, 'host'), everyMs).unref();
  return { trips, stop: () => clearInterval(timer) };
}

test('one upload reaches five devices, and only those it is meant for', async () => {
  const r = await relay(), up = await road(r.port);
  const h = host(up.url), sats = [1, 2, 3, 4, 5, 6].map(n => sat(r.url, n));
  await until(() => h.pipe.peers.length === 6 && sats.every(s => s.pipe.peers[0] === 'h'), 'everybody there');
  assert.deepEqual(h.pipe.peers.toSorted(), ['s1', 's2', 's3', 's4', 's5', 's6']);
  const five = ['s1', 's2', 's3', 's4', 's5'];
  const before = up.bytesUp;
  const music = play(buf => h.pipe.send('audio', buf, five));
  await wait(2000);
  music.stop();
  await until(() => sats[4].sound.length === music.sent, 'the end of the music');
  for (const s of sats.slice(0, 5)) {
    assert.deepEqual(s.sound.map(p => p.seq), Array.from({ length: music.sent }, (_, i) => i));
    assert.ok(s.sound.every(p => p.size === 200 && !p.prev), 'whole, without the copy of the one before');
  }
  assert.equal(sats[5].sound.length, 0);
  const each = (up.bytesUp - before) / music.sent;
  assert.ok(each < 260, `${each.toFixed()} bytes uploaded for each packet of 224`);

  for (const s of sats) s.pipe.send('ctrl', { hi: s.pipe.peers[0] }, 'host');
  for (let i = 0; i < 50; i++) h.pipe.send('ctrl', i, 's6');
  h.pipe.send('clock', bytes(9, 2, 3), ['s1', 's6', 'nobody']);
  await until(() => h.ctrl.length === 6 && sats[5].ctrl.length === 50 && sats[5].clocks.length, 'the small ones');
  assert.deepEqual(h.ctrl.map(m => m.from).toSorted(), [...five, 's6']);
  assert.deepEqual(sats[5].ctrl.map(m => m.data), Array.from({ length: 50 }, (_, i) => i));
  assert.equal(sats[5].ctrl[0].from, 'h');
  assert.deepEqual([...new Uint8Array(sats[0].clocks[0].data)], [9, 2, 3]);
  assert.equal(sats[1].clocks.length, 0);
  assert.equal(h.pipe.send('ctrl', 1, ['nobody']), false);
  sats[5].pipe.close();
  await until(() => h.pipe.peers.length === 5, 'one has left');
});

test('a receiver that stalls holds nobody up, loses the oldest sound and no word', async () => {
  const r = await relay(), bad = await road(r.port, { delay: 40 });
  const h = host(r.url), good = sat(r.url, 1), poor = sat(bad.url, 2);
  await until(() => h.pipe.peers.length === 2 && poor.pipe.state === 'open', 'everybody there');
  const music = play(buf => h.pipe.send('audio', buf, ['s1', 's2']));
  await wait(1500);
  const seen = poor.sound.length;
  bad.stall();
  const talk = setInterval(() => h.pipe.send('ctrl', now(), ['s2']), 100);
  await wait(1500);
  clearInterval(talk);
  bad.go();
  await wait(1500);
  music.stop();
  await wait(300);

  assert.equal(good.sound.length, music.sent);
  assert.ok(percentile(good.sound.map(p => p.late), 0.99) < 40, 'the other one noticed nothing');
  assert.ok(poor.ctrl.length >= 14, 'every word arrived');
  assert.deepEqual(poor.ctrl.map(m => m.data), poor.ctrl.map(m => m.data).toSorted((a, b) => a - b));
  const gone = music.sent - poor.sound.length;
  assert.ok(gone > 90 && gone < 145, `${gone} of the 150 packets of the hole dropped`);
  // On the way when it began, plus what was allowed to wait. After that it is as quick as before, no queue stays.
  const during = poor.sound.slice(seen);
  const kept = during.filter(p => p.late > 150).length;
  assert.ok(kept < 60, `${kept} old packets delivered`);
  assert.ok(percentile(poor.sound.slice(-100).map(p => p.late), 0.95) < 100, 'back to normal');
});

test('with a longer hold a short hole costs nothing', async () => {
  const r = await relay(), bad = await road(r.port, { delay: 40 });
  const h = host(r.url), s = sat(bad.url, 1);
  await until(() => h.pipe.peers.length === 1 && s.pipe.state === 'open', 'both there');
  h.pipe.hold = 800;
  const music = play(buf => h.pipe.send('audio', buf, ['s1']));
  await wait(1000);
  bad.stall();
  await wait(600);
  bad.go();
  await wait(1200);
  music.stop();
  await wait(300);
  assert.equal(s.sound.length, music.sent);
  assert.ok(Math.max(...s.sound.map(p => p.late)) < 800);
  assert.ok(percentile(s.sound.slice(-50).map(p => p.late), 0.95) < 100, 'and it has caught up');
});

test('the clock is quick while sound flows, also through a thin and a clogged road', async () => {
  const r = await relay();
  // 100 packets of 224 bytes a second need about 210 kbit/s.
  for (const [what, kbit, size, most] of [['wide enough', 500, 200, 130], ['three times too thin', 500, 1920, 1000]]) {
    const thin = await road(r.port, { delay: 50, kbit });
    const h = host(r.url, { room: 'AAAAA' + (size === 200 ? 'A' : 'B') }), s = sat(thin.url, 1, { room: 'AAAAA' + (size === 200 ? 'A' : 'B') });
    await until(() => h.pipe.peers.length === 1 && s.pipe.state === 'open', 'both there');
    const music = play(buf => h.pipe.send('audio', buf, ['s1']), { size });
    await wait(1000);
    const c = clocks(h, s);
    await wait(4000);
    c.stop();
    music.stop();
    const median = percentile(c.trips, 0.5), quickest = Math.min(...c.trips);
    console.log(`clock, road ${what}: quickest ${quickest.toFixed()} ms, median ${median.toFixed()} ms (the road alone: 100), `
      + `${s.sound.length} of ${music.sent} packets, median ${percentile(s.sound.map(p => p.late), 0.5).toFixed()} ms on the way`);
    assert.ok(c.trips.length > 25, `${what}: ${c.trips.length} answers`);
    assert.ok(median < most, `median ${median}`);
    assert.deepEqual(s.states, ['open'], 'and it does not take the crowd for a dead connection');
    h.pipe.close();
    s.pipe.close();
  }
});

test('comes back: after a restart of the relay, and after a change of network nobody was told about', async () => {
  let r = await relay();
  const cell = await road(r.port);
  const h = host(r.url), s = sat(cell.url, 1);
  await until(() => h.pipe.peers.length === 1 && s.pipe.state === 'open', 'both there');
  await r.stop();
  await until(() => h.pipe.state === 'lost' && s.pipe.state === 'lost', 'loss noticed');
  assert.equal(h.pipe.send('ctrl', 'nobody hears this', ['s1']), false);
  r = await relay(r.port);
  await until(() => h.pipe.state === 'open' && s.pipe.state === 'open' && h.pipe.peers.length === 1, 'both back');
  s.pipe.send('ctrl', 'back', 'host');
  await until(() => h.ctrl.at(-1)?.data === 'back', 'a word');

  const music = play(buf => h.pipe.send('audio', buf, ['s1']));
  await wait(1200);
  const from = Date.now();
  s.states.length = 0;
  cell.cut();
  await until(() => s.states.join() === 'lost,open', 'silence noticed and open again', 4000);
  const took = Date.now() - from;
  const heard = s.sound.length;
  await until(() => s.sound.length > heard + 20, 'sound again', 1000);
  music.stop();
  console.log(`back ${took} ms after the network changed`);
  assert.ok(took < 2400);
  assert.deepEqual(h.pipe.peers, ['s1'], 'the same place, not a second one');
});

test('limits: devices, rooms, one place per device, and nothing without a host', async () => {
  const r = await relay();
  const lonely = sat(r.url, 1);
  await until(() => lonely.pipe.state === 'open', 'open without a host');
  assert.equal(lonely.pipe.send('ctrl', 1, 'host'), false);
  const h = host(r.url);
  const others = Array.from({ length: 11 }, (_, i) => sat(r.url, i + 2));
  await until(() => h.pipe.peers.length === 12, 'twelve devices');
  const thirteenth = sat(r.url, 13);
  await until(() => thirteenth.pipe.why === 'full', 'refused');
  assert.notEqual(thirteenth.pipe.state, 'open');

  const second = host(r.url, { room: 'BBBBBB' });
  await until(() => second.pipe.state === 'open', 'a second room');
  const third = host(r.url, { room: 'CCCCCC' });
  await until(() => third.pipe.why === 'full', 'no third one from the same address');

  const twin = sat(r.url, 5);
  await until(() => twin.pipe.state === 'open' && others[3].pipe.state === 'closed', 'a second tab takes the place');
  assert.equal(others[3].pipe.why, 'replaced');
  assert.equal(h.pipe.peers.length, 12);
  h.pipe.close();
  await until(() => lonely.pipe.peers.length === 0, 'the host is gone');
  assert.equal(lonely.pipe.send('ctrl', 1, 'host'), false);
});

test('limits: more sound than allowed is not passed on, and everything else goes on', async () => {
  const r = await relay(0, ['--upload', '1']);
  const h = host(r.url), s1 = sat(r.url, 1), s2 = sat(r.url, 2);
  await until(() => h.pipe.peers.length === 2, 'both there');
  const music = play(buf => h.pipe.send('audio', buf, ['s1', 's2']), { size: 1920 }); // 3.2 Mbit/s for two
  await wait(4000);
  const c = clocks(h, s1, 50);
  await wait(500);
  c.stop();
  music.stop();
  const kbit = [s1, s2].flatMap(s => s.sound).reduce((n, p) => n + p.size, 0) * 8 / 4500;
  assert.ok(kbit < 1400, `${kbit.toFixed()} kbit/s got through`); // one second's worth is in store at the start
  assert.ok(kbit > 800);
  assert.ok(percentile(c.trips, 0.5) < 30);
});

// The words of the protocol, said by somebody else.
async function raw(url, hello, ...messages) {
  const ws = new WebSocket(new URL('sound', url).href, 'unison-sound');
  ws.binaryType = 'arraybuffer';
  const got = [];
  let code = 0;
  ws.onmessage = e => got.push(e.data);
  ws.onclose = e => { code = e.code; };
  await once(ws, 'open');
  ws.send(typeof hello === 'string' ? hello : JSON.stringify(hello));
  for (const m of messages) { await wait(20); if (ws.readyState === 1) ws.send(m); }
  await wait(300);
  return { ws, got, get code() { return code; } };
}

test('strangers: another code, the topic without the pass, nonsense', async () => {
  const r = await relay();
  const h = host(r.url), s = sat(r.url, 1), other = sat(r.url, 1, { room: 'K7MX2Q' });
  await until(() => h.pipe.peers.length === 1 && other.pipe.state === 'open', 'connected');
  const music = play(buf => h.pipe.send('audio', buf, ['s1']));
  const { topic, pass } = await deriveRoom('K7MX2P');
  const seen = await raw(r.url, { room: topic, pass: '0'.repeat(32), role: 'sat', id: 'x' });
  assert.deepEqual(seen.got, ['{"members": [], "up": 1}'], 'who only knows the topic is alone');
  assert.equal(other.sound.length, 0);
  assert.deepEqual(other.pipe.peers, []);

  // Knows even the pass, but not the key: it takes a seat, but what it says is not believed.
  const liar = await raw(r.url, { room: topic, pass, role: 'sat', id: 'x' }, new Uint8Array([0, 0, 0, ...new Uint8Array(60)]));
  assert.equal(h.ctrl.length, 0);
  assert.equal(liar.code, 0);
  const hello = { room: topic, pass, role: 'sat', id: 'y' };
  for (const [what, ...said] of [
    ['sound without an end', hello, new Uint8Array(4).fill(1)],
    ['unknown kind', hello, new Uint8Array(40).fill(9)],
    ['too short', hello, new Uint8Array([0])],
    ['text later', hello, 'hello'],
    ['not JSON', 'hello'],
    ['another topic', { ...hello, room: 'home/lamp' }],
    ['an id of 65', { ...hello, id: 'x'.repeat(65) }],
    ['wrong types', { ...hello, pass: 5 }],
    ['a list', '[]'],
  ]) assert.equal((await raw(r.url, ...said)).code, 1008, what);
  music.stop();
  await until(() => s.sound.length === music.sent, 'the real one heard all of it');
  for (const x of [seen, liar]) x.ws.close();
});

test('a satellite plays: its sound goes to the host alone, through a bad road as well', async () => {
  const r = await relay(), bad = await road(r.port, { delay: 40 });
  const h = host(r.url), s = sat(bad.url, 1), other = sat(r.url, 2);
  await until(() => h.pipe.peers.length === 2 && s.pipe.peers.length === 1, 'everybody there');
  const music = play(buf => s.pipe.send('audio', buf, 'host'));
  await wait(1500);
  assert.deepEqual(h.sound.map(p => p.seq), h.sound.map((_, i) => i));
  assert.equal(s.pipe.dropped, 0);
  bad.stall();
  await wait(1200);
  assert.ok(s.pipe.waiting > 50 && s.pipe.dropped > 20, `${s.pipe.waiting} ms wait, ${s.pipe.dropped} dropped`);
  bad.go();
  await wait(1200);
  music.stop();
  await wait(300);
  assert.ok(percentile(h.sound.slice(-80).map(p => p.late), 0.95) < 100, 'and it has caught up');
  assert.ok(h.sound.length > music.sent * 0.6);
  assert.equal(other.sound.length, 0);
});

test('an old relay: a satellite still gets its Opus through, but no PCM, and is not thrown out', async () => {
  const r = await oldRelay();
  const h = host(r.url), s = sat(r.url, 1);
  await until(() => h.pipe.peers.length === 1 && s.pipe.peers.length === 1, 'both there');
  const c = clocks(h, s);
  const music = play(buf => s.pipe.send('audio', buf, 'host'), { size: 120 }); // 96 kbit/s
  await wait(4000);
  music.stop();
  c.stop();
  await wait(300);
  assert.deepEqual(h.sound.map(p => p.seq), h.sound.map((_, i) => i));
  assert.ok(h.sound.length >= music.sent - 1);
  assert.ok(percentile(h.sound.map(p => p.late), 0.95) < 60, `${percentile(h.sound.map(p => p.late), 0.95)} ms`);
  assert.ok(percentile(c.trips, 0.5) < 30, 'the clock gets through beside it');
  const before = h.sound.length, raw = play(buf => s.pipe.send('audio', buf, 'host'), { size: 1920 });
  await wait(500);
  raw.stop();
  assert.equal(h.sound.length, before);
  assert.ok(s.pipe.dropped > 10);
  assert.deepEqual(s.states, ['open']);
});

test('the last words before closing go out', async () => {
  const r = await relay();
  const h = host(r.url), s = sat(r.url, 1);
  await until(() => h.pipe.peers.length === 1, 'both there');
  s.pipe.send('ctrl', 'bye', 'host');
  s.pipe.close();
  assert.equal(s.pipe.state, 'closed');
  await until(() => h.ctrl.length, 'the last word');
  assert.deepEqual(h.ctrl, [{ from: 's1', data: 'bye' }]);
});
