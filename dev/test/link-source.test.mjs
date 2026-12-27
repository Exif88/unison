// Links as a source, for real: in the lab's Chrome and, on a Mac, in WebKit. A small server plays every kind there is.
// Nothing can be heard: both are muted, nothing here is connected to a speaker but through a gain of 0, and what an
// element in WebKit might play past Web Audio is turned down 2500 times on top.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lab.mjs';
import { webkit } from '../webkit/webkit.mjs';
import { site } from '../webkit/site.mjs';
import { linkServer } from './link-server.mjs';

let server, web, chrome, safari;
const pages = {};
before(async () => {
  server = await linkServer();
  web = await site(undefined, 0);
  chrome = await lab({ quiet: true });
  pages.Chrome = chrome.page;
  if (process.platform === 'darwin') {
    safari = await webkit({ quiet: true });
    pages.WebKit = await safari.newPage({ name: 'links' });
    await pages.WebKit.before(() => {
      const p = HTMLMediaElement.prototype, { get, set } = Object.getOwnPropertyDescriptor(p, 'volume'), said = new WeakMap();
      Object.defineProperty(p, 'volume', { get() { return said.get(this) ?? get.call(this); }, set(v) { said.set(this, v); set.call(this, v / 2500); } });
      const { play } = p;
      p.play = function () { this.volume = this.volume; return play.call(this); };
    });
  }
  for (const page of Object.values(pages)) {
    await page.goto(web.url + '/dev/lab/smoke.html');
    await page.evaluate(install);
  }
});
after(async () => { await safari?.close(); await chrome?.close(); web?.close(); server?.close(); });

// In the page: put(link) starts a source, hear(seconds) says what comes out of it.
async function install() {
  const { createLinkSource } = await import(new URL('/js/audio/link-source.js', location.href).href);
  const ctx = new AudioContext();
  await ctx.resume();
  const code = `registerProcessor('ear', class extends AudioWorkletProcessor {
    process([i]) { this.port.postMessage(i[0] ? [i[0].slice(), (i[1] || i[0]).slice()] : [new Float32Array(128), new Float32Array(128)]); return true; } });`;
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  const off = new GainNode(ctx, { gain: 0 });
  off.connect(ctx.destination);
  window.put = async link => {
    window.source?.stop();
    window.source = null;
    window.ends = 0;
    window.told = 0;
    const t = performance.now();
    try { window.source = await createLinkSource({ ctx, link, onended: () => { ends++; } }); } catch (e) { return { code: e.code || String(e), message: e.message, ms: Math.round(performance.now() - t) }; }
    source.oncontrols = () => { told++; };
    source.node.connect(off); // Chrome plays an element only as fast as somebody takes the sound
    const c = source.controls;
    return { ok: true, ms: Math.round(performance.now() - t), kind: source.kind, title: source.title, live: c.live, duration: c.duration, paused: c.paused, channels: source.node.channelCount };
  };
  window.hear = async seconds => {
    const ear = new AudioWorkletNode(ctx, 'ear', { channelCount: 2, channelCountMode: 'explicit' }), l = [], r = [];
    source.node.connect(ear).connect(off);
    await new Promise(done => { ear.port.onmessage = ({ data }) => { l.push(...data[0]); r.push(...data[1]); if (l.length > seconds * ctx.sampleRate) done(); }; });
    source.node.disconnect(ear); ear.disconnect();
    const pitch = x => { let n = 0; for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) n++; return Math.round(n / (x.length / ctx.sampleRate)); };
    // The quietest and the loudest 20 ms, and the steepest step: a tick at a seam stands out from these tones.
    const n = Math.round(ctx.sampleRate / 50); let low = 9, high = 0, step = 0;
    for (let i = 0; i + n <= l.length; i += n) { let p = 0; for (let k = i; k < i + n; k++) p = Math.max(p, Math.abs(l[k])); low = Math.min(low, p); high = Math.max(high, p); }
    for (let i = 1; i < l.length; i++) step = Math.max(step, Math.abs(l[i] - l[i - 1]));
    return { left: pitch(l), right: pitch(r), low, high, step: high ? step / high : 0 };
  };
}
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, expected ${b}`);
function isTones(h) {
  near(h.left, 440, 6, 'left tone'); near(h.right, 660, 8, 'right tone');
  // The AAC encoder itself lets the tones swing between 0.12 and 0.157.
  assert.ok(h.low > h.high * 0.7, `a hole: ${JSON.stringify(h)}`);
  // 440 Hz at 48 kHz: 0.058 of the peak from one sample to the next.
  assert.ok(h.step < 0.09, `a tick: ${JSON.stringify(h)}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Each one stops its source at the end: the other page's station would go on calling the server and spoil the counting.
const both = (name, fn) => {
  for (const who of ['Chrome', 'WebKit']) test(`${who}: ${name}`, { skip: who === 'WebKit' && process.platform !== 'darwin' }, async () => {
    try { await fn(pages[who], who); } finally { await pages[who].evaluate('void (window.source?.stop(), window.source = null)'); }
  });
};

for (const file of ['song.mp3', 'song.m4a', 'song.ogg', 'song.flac', 'song.wav', 'low.mp3']) {
  both(`plays ${file}`, async (page, who) => {
    const s = await page.evaluate(l => put(l), server.url('open/' + file));
    assert.ok(s.ok, JSON.stringify(s));
    assert.equal(s.live, false);
    near(s.duration, 20_000, 200, 'duration');
    await sleep(800);
    const h = await page.evaluate(() => hear(1));
    // WebKit's element itself leaves out a block of 3 to 11 ms now and then, mostly with 44.1 kHz. Not ours to fix.
    if (who === 'WebKit') { near(h.left, 440, 40, 'left tone'); near(h.right, 660, 50, 'right tone'); assert.ok(h.high > 0.1); } else isTones(h);
  });
}

both('a song can be paused, moved in and goes on', async page => {
  await page.evaluate(l => put(l), server.url('open/song.mp3'));
  await sleep(700);
  await page.evaluate('source.controls.pause()');
  await sleep(400);
  assert.equal(await page.evaluate('source.controls.paused'), true);
  assert.equal((await page.evaluate(() => hear(0.3))).high, 0);
  await page.evaluate('(source.controls.seek(10000), source.controls.play())');
  await sleep(900);
  near(await page.evaluate('source.controls.position'), 10_900, 500, 'position');
  isTones(await page.evaluate(() => hear(0.5)));
  assert.ok(await page.evaluate('told') >= 2);
});

for (const file of ['song.mp3', 'low.mp3', 'song.aac', 'he.aac']) {
  both(`a station that sends ${file}`, async page => {
    const s = await page.evaluate(l => put(l), server.url('radio/' + file));
    assert.ok(s.ok, JSON.stringify(s));
    assert.deepEqual([s.live, s.duration, s.paused], [true, 0, false]);
    await sleep(1500);
    const h = await page.evaluate(() => hear(4));
    near(h.left, 440, 6, 'left tone'); near(h.right, 660, 8, 'right tone');
    assert.ok(h.low > h.high * 0.5, `a hole: ${JSON.stringify(h)}`);
  });
}

both('a station can be paused and joined again', async page => {
  await page.evaluate(l => put(l), server.url('radio/song.mp3'));
  await sleep(1300);
  await page.evaluate('source.controls.pause()');
  await sleep(300);
  assert.equal((await page.evaluate(() => hear(0.3))).high, 0);
  await page.evaluate('source.controls.play()');
  await sleep(1500);
  isTones(await page.evaluate(() => hear(1)));
});

both('lists lead to the station in them', async page => {
  for (const list of ['list.pls', 'list.m3u']) {
    const s = await page.evaluate(l => put(l), server.url('open/' + list));
    assert.ok(s.ok && s.live, list + ' ' + JSON.stringify(s));
  }
});

both('a station that hangs up is called again, and nobody hears it', async page => {
  const calls = server.asked.length;
  await page.evaluate(l => put(l), server.url('drop/song.mp3'));
  await sleep(1500);
  const h = await page.evaluate(() => hear(7));
  assert.ok(server.asked.length - calls >= 3, `${server.asked.length - calls} calls`);
  assert.ok(h.low > h.high * 0.3, `a hole: ${JSON.stringify(h)}`);
  assert.equal(await page.evaluate('ends'), 0);
});

both('a station that falls silent is called again', async page => {
  const calls = server.asked.length;
  await page.evaluate(l => put(l), server.url('stall/song.mp3'));
  await sleep(11_000);
  assert.ok(server.asked.length - calls >= 2);
});

both('a song that does not say its length is played once', async page => {
  const calls = server.asked.length;
  const s = await page.evaluate(l => put(l), server.url('nolength/song.mp3'));
  assert.ok(s.ok, JSON.stringify(s));
  await sleep(1500);
  isTones(await page.evaluate(() => hear(1)));
  await sleep(18_500);
  assert.equal(await page.evaluate('source.controls.paused'), true);
  assert.equal(server.asked.length - calls, 1);
});

for (const [link, code] of [['closed/song.mp3', 'link-closed'], ['hop/song.mp3', 'link-closed'], ['sly/song.mp3', 'link-closed'], ['radio-closed/song.mp3', 'link-closed'],
  ['gone/song.mp3', 'link-broken'], ['page/song.mp3', 'link-broken']]) {
  both(`${link} is refused as ${code}`, async page => {
    const s = await page.evaluate(l => put(l), server.url(link));
    assert.equal(s.code, code, JSON.stringify(s));
  });
}
both('a song that is announced and never comes ends as link-broken, not in waiting for ever', async page => {
  const s = await page.evaluate(l => put(l), server.url('asleep/song.mp3'));
  assert.equal(s.code, 'link-broken', JSON.stringify(s));
  assert.ok(s.ms < 27_000);
});
both('nobody there, no address, no web address: all link-broken', async page => {
  for (const link of ['http://127.0.0.1:9/song.mp3', 'just words', 'ftp://127.0.0.1/song.mp3']) {
    const s = await page.evaluate(l => put(l), link);
    assert.equal(s.code, 'link-broken', link + ' ' + JSON.stringify(s));
  }
});
both('HLS plays where Web Audio gets it, and is refused where not', async (page, who) => {
  const s = await page.evaluate(l => put(l), server.url('open/song.m3u8'));
  if (who === 'Chrome') { assert.ok(s.ok, JSON.stringify(s)); await sleep(500); isTones(await page.evaluate(() => hear(1))); }
  else assert.equal(s.code, 'link-unsupported', JSON.stringify(s));
});
