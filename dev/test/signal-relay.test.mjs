// Our own relay seen from somebody who does not behave: raw sockets, no browser and no client of ours in between.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MqttClient, packet } from '../../js/net/mqtt.js';

const RELAY = fileURLToPath(new URL('../../relay/relay.py', import.meta.url));
const TOPIC = 'unison1/' + 'ab'.repeat(16);
const wait = ms => new Promise(r => setTimeout(r, ms));
let child, port, folder;

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'unison-relay-'));
  const site = join(folder, 'site');
  await mkdir(join(site, 'js', 'net'), { recursive: true });
  await mkdir(join(site, '.git'));
  await mkdir(join(folder, 'site-secret'));
  await writeFile(join(site, 'index.html'), '<title>Unison</title>');
  await writeFile(join(site, 'js', 'app.js'), 'export {}\n');
  await writeFile(join(site, 'js', 'index.html'), 'inside');
  await writeFile(join(site, 'manifest.webmanifest'), '{}');
  await writeFile(join(site, 'big.bin'), Buffer.alloc(3_000_000, 7));
  await writeFile(join(site, 'ü b.txt'), 'umlaut');
  await writeFile(join(site, '.git', 'config'), 'hidden');
  await writeFile(join(folder, 'secret.txt'), 'secret');
  await writeFile(join(folder, 'site-secret', 'x.txt'), 'secret');
  await symlink(join(folder, 'secret.txt'), join(site, 'link.txt'));
  child = spawn(process.env.PYTHON || 'python3', [RELAY, '--port', '0', '--site', site], { stdio: ['ignore', 'pipe', 'inherit'] });
  port = +/:(\d+)\s*$/.exec((await once(child.stdout, 'data'))[0])[1];
});
after(async () => {
  child?.kill();
  await rm(folder, { recursive: true });
});

// Sends bytes as they are and collects what comes until the other side hangs up or it is quiet for a while.
async function raw(bytes, quiet = 400) {
  const s = connect(port, '127.0.0.1');
  const got = [];
  let closed = false;
  s.on('data', d => got.push(d));
  s.on('error', () => {});
  const end = once(s, 'close').then(() => { closed = true; });
  for (const b of [bytes].flat()) s.write(b);
  for (let n = -1; !closed && n !== got.length; await Promise.race([end, wait(quiet)])) n = got.length;
  s.destroy();
  return { text: Buffer.concat(got).toString('latin1'), closed };
}
const get = async path => (await raw(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)).text;

const upgrade = (extra = '') => `GET /mqtt HTTP/1.1\r\nHost: x\r\nConnection: keep-alive, Upgrade\r\nUpgrade: websocket\r\n`
  + `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Protocol: mqtt\r\n${extra}\r\n`;
function frame(data, { first = 0x82, masked = true } = {}) {
  data = Buffer.from(data);
  const head = data.length < 126 ? [first, data.length] : [first, 126, data.length >> 8, data.length & 255];
  if (!masked) return Buffer.concat([Buffer.from(head), data]);
  head[1] |= 128;
  const mask = [1, 2, 3, 4];
  return Buffer.concat([Buffer.from([...head, ...mask]), data.map((b, i) => b ^ mask[i % 4])]);
}
const str = s => [0, s.length, ...Buffer.from(s)];
const HELLO = packet(0x10, [...str('MQTT'), 4, 2, 0, 60, ...str('x')]);
const SUB = topic => packet(0x82, [0, 1, ...str(topic), 0]);

test('serves the site with the right types', async () => {
  const url = `http://127.0.0.1:${port}`;
  for (const [path, type, body] of [
    ['/', 'text/html; charset=utf-8', '<title>Unison</title>'],
    ['/?mock#x', 'text/html; charset=utf-8', '<title>Unison</title>'],
    ['/js/app.js', 'text/javascript; charset=utf-8', 'export {}\n'],
    ['/js/', 'text/html; charset=utf-8', 'inside'],
    ['/manifest.webmanifest', 'application/manifest+json', '{}'],
    ['/%C3%BC%20b.txt', 'text/plain; charset=utf-8', 'umlaut'],
  ]) {
    const res = await fetch(url + path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-type'), type);
    assert.equal(await res.text(), body);
  }
  const big = await fetch(url + '/big.bin');
  assert.equal((await big.arrayBuffer()).byteLength, 3_000_000);
  assert.equal((await fetch(url + '/js')).url, url + '/js/', 'a folder gets its slash');
  assert.equal((await fetch(url + '/nothing.js')).status, 404);
  const head = await fetch(url + '/js/app.js', { method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), '10');
  const again = await raw(`GET /js/app.js HTTP/1.1\r\nIf-None-Match: ${head.headers.get('etag')}\r\nConnection: close\r\n\r\n`);
  assert.match(again.text, /^HTTP\/1.1 304 /);
});

test('never leaves its folder', async () => {
  for (const path of [
    '/../secret.txt', '/js/../../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%2e%2e%2fsite-secret/x.txt',
    '/..\\secret.txt', '/link.txt', '//etc/passwd', '/.git/config', '/js/../.git/config', '/index.html%00.js',
    '/js/app.js/', '/%', '/../site-secret/x.txt',
  ]) {
    const text = await get(path);
    assert.match(text, /^HTTP\/1.1 404 /, path);
    assert.ok(!text.includes('secret') && !text.includes('hidden'), path);
  }
});

test('refuses what is not a plain request', async () => {
  assert.match((await raw('POST / HTTP/1.1\r\nContent-Length: 3\r\n\r\nabc')).text, /^HTTP\/1.1 405 /);
  assert.match((await raw('GET / HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n')).text, /^HTTP\/1.1 405 /);
  assert.match((await raw('GET http://x/ HTTP/1.1\r\n\r\n')).text, /^HTTP\/1.1 400 /);
  assert.match((await raw('GET /mqtt HTTP/1.1\r\n\r\n')).text, /^HTTP\/1.1 426 /);
  assert.ok((await raw(`GET / HTTP/1.1\r\nX: ${'x'.repeat(70_000)}\r\n\r\n`)).closed);
});

test('the handshake is the one from the book', async () => {
  const { text, closed } = await raw(upgrade());
  assert.match(text, /^HTTP\/1.1 101 /);
  assert.match(text, /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=\r\n/); // RFC 6455, 1.3
  assert.match(text, /Sec-WebSocket-Protocol: mqtt\r\n/);
  assert.ok(!closed);
});

test('hangs up on broken rules', async () => {
  for (const [what, ...frames] of [
    ['no mask', frame(HELLO, { masked: false })],
    ['text', frame(HELLO, { first: 0x81 })],
    ['not MQTT', frame(packet(0x10, [...str('HTTP'), 4, 2, 0, 60, ...str('x')]))],
    ['no greeting', frame(SUB(TOPIC))],
    ['greeting twice', frame(HELLO), frame(HELLO)],
    ['somebody else\'s topic', frame(HELLO), frame(packet(0x30, str('home/lamp'), Buffer.from('on')))],
    ['receipts asked', frame(HELLO), frame(packet(0x32, [...str(TOPIC), 0, 1]))],
    ['too big', frame(HELLO), frame(packet(0x30, str(TOPIC), Buffer.alloc(33_000)))],
    ['endless length', frame(HELLO), frame([0x30, 255, 255, 255, 255, 1])],
  ]) assert.ok((await raw([upgrade(), ...frames])).closed, what);
});

test('only our topics can be subscribed', async () => {
  for (const [topic, answer] of [[TOPIC, 0], ['#', 0x80], ['unison1/#', 0x80], ['unison1/+', 0x80], [TOPIC + '/x', 0x80]]) {
    const { text } = await raw([upgrade(), frame(HELLO), frame(SUB(topic))]);
    assert.deepEqual([...Buffer.from(text.split('\r\n\r\n')[1], 'latin1')], [0x82, 4, 0x20, 2, 0, 0, 0x82, 5, 0x90, 3, 0, 1, answer], topic);
  }
});

test('takes packets split and joined at any place, and frames in pieces', async () => {
  const all = Buffer.concat([HELLO, SUB(TOPIC), packet(0xc0)]);
  const expect = [0x82, 4, 0x20, 2, 0, 0, 0x82, 5, 0x90, 3, 0, 1, 0, 0x82, 2, 0xd0, 0];
  const singles = [...all].map(b => frame([b]));
  const pieces = [...all].map((b, i) => frame([b], { first: i === 0 ? 2 : i === all.length - 1 ? 0x80 : 0 }));
  for (const frames of [[frame(all)], singles, pieces, [Buffer.concat(singles)]]) {
    const { text } = await raw([upgrade(), ...frames]);
    assert.deepEqual([...Buffer.from(text.slice(text.indexOf('\r\n\r\n') + 4), 'latin1')], expect);
  }
});

test('one address: 60 sockets, and a flood is slowed down instead of lost', async () => {
  const as = ip => upgrade(`X-Forwarded-For: ${ip}\r\n`);
  const open = [];
  const dial = ip => new Promise(done => {
    const s = connect(port, '127.0.0.1');
    s.once('data', d => done(d.toString('latin1').slice(9, 12)));
    s.write(as(ip));
    open.push(s);
  });
  for (let i = 0; i < 60; i++) assert.equal(await dial('203.0.113.7'), '101');
  assert.equal(await dial('203.0.113.7'), '429');
  assert.equal(await dial('203.0.113.8'), '101', 'others are not affected');
  for (let i = 0; i < 60; i++) assert.equal(await dial('2001:db8:1:2::' + i.toString(16)), '101');
  assert.equal(await dial('2001:db8:1:2:ffff::1'), '429', 'the same household');
  for (const s of open) s.destroy();
  await wait(200);
  assert.equal(await dial('203.0.113.7'), '101', 'free again');
  open.at(-1).destroy();

  const hear = new MqttClient(`ws://127.0.0.1:${port}/mqtt`), talk = new MqttClient(`ws://127.0.0.1:${port}/mqtt`);
  let heard = 0;
  hear.onmessage = () => heard++;
  await hear.open(); await hear.subscribe(TOPIC); await talk.open();
  const from = Date.now();
  for (let i = 0; i < 500; i++) talk.publish(TOPIC, Uint8Array.of(i));
  while (heard < 500 && Date.now() - from < 8000) await wait(20);
  assert.equal(heard, 500);
  const took = Date.now() - from;
  assert.ok(took > 1200 && took < 4000, `took ${took} ms`); // 100 more than the credit, at 50 a second
  hear.close(); talk.close();
});
