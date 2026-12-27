// AUDIBLE. In the room opened by real-room.mjs: plays the test beat and measures with the microphone when it really comes
// out of the Mac and out of the other device: first both, then each alone, then both again. Unlike the chirps this goes the
// whole way a song goes (encoder, network, player, trim), so it is the proof.
//   node dev/real-beat.mjs
import puppeteer from 'puppeteer-core';
import { fft } from '../js/sync/chirp.js';
import { makeBeat } from '../js/audio/source.js';

const b = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9337', defaultViewport: null });
let page;
for (const p of await b.pages()) if (await p.evaluate('!!window.unison').catch(() => false)) page = p;

const r = await page.evaluate(async () => {
  const { now } = await import('./js/time.js');
  const wait = ms => new Promise(done => setTimeout(done, ms));
  if (unison.state.source?.kind !== 'test') await unison.chooseSource('test');
  const { ctx } = unison.engine;
  const name = 'raw-mic-' + Math.random().toString(36).slice(2);
  const code = `registerProcessor('${name}', class extends AudioWorkletProcessor {
    process([i]) { if (i[0]) this.port.postMessage({ f: currentFrame, d: i[0].slice() }); return true; } });`;
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  const node = new AudioWorkletNode(ctx, name, { numberOfOutputs: 0 });
  const blocks = [];
  node.port.onmessage = ({ data }) => blocks.push(data);
  const src = ctx.createMediaStreamSource(stream);
  src.connect(node);
  const [me, other] = [unison.state.devices.find(d => d.self), unison.state.devices.find(d => !d.self)];
  const frame = () => Math.round(ctx.currentTime * ctx.sampleRate);
  const parts = [];
  const hear = async (who, mac, phone, seconds) => {
    unison.setDevice(me.id, { muted: !mac });
    unison.setDevice(other.id, { muted: !phone });
    await wait(900);
    const from = frame();
    await wait(seconds * 1000);
    parts.push({ who, from, to: frame() });
  };
  await wait(2500);
  await hear('both', true, true, 4);
  await hear('Mac alone', true, false, 3);
  await hear('phone alone', false, true, 3);
  await hear('both again', true, true, 4);
  const report = unison.state.devices.map(d => `${d.name}: ${d.state}, trim ${d.trim}, lost ${d.lost}, needs ${Math.round(d.needMs)}, rtt ${d.rtt}, jitter ${d.jitter}, ${d.path}`);
  await wait(300);
  unison.stopSource();
  src.disconnect();
  for (const t of stream.getTracks()) t.stop();
  const first = blocks[0].f, x = new Float32Array(blocks.at(-1).f + 128 - first);
  for (const k of blocks) x.set(k.d, k.f - first);
  const bytes = new Uint8Array(x.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { parts: parts.map(p => ({ who: p.who, from: p.from - first, to: p.to - first })), report, delay: unison.state.delay.ms, pcm: btoa(s), now: now() };
});
await b.disconnect();

const x = new Float32Array(Uint8Array.from(atob(r.pcm), c => c.charCodeAt(0)).buffer);
console.log('delay', r.delay, 'ms\n' + r.report.join('\n'));
const RATE = 48000, N = 2 ** 20;
const { left, right } = makeBeat();
const loop = left.length;
const refRe = new Float64Array(N), refIm = new Float64Array(N);
for (let i = 0; i < N; i++) refRe[i] = (left[i % loop] + right[i % loop]) / 2;
fft(refRe, refIm);

// Where in the loop is this piece, and how strong is every other place within `reach` ms around it?
function look(piece) {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < piece.length; i++) re[i] = piece[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / piece.length));
  fft(re, im);
  const lo = 700 / RATE * N, hi = 9000 / RATE * N;
  for (let k = 0; k < N; k++) {
    const f = Math.min(k, N - k);
    const cr = refRe[k] * re[k] + refIm[k] * im[k], ci = refIm[k] * re[k] - refRe[k] * im[k]; // conj(piece) · ref
    const m = f > lo && f < hi ? 1 / (Math.hypot(cr, ci) + 1e-9) : 0;
    re[k] = cr * m; im[k] = ci * m;
  }
  fft(re, im, 1);
  return re;
}
const at = {};
for (const p of r.parts) {
  const piece = x.subarray(p.from, p.to);
  const c = look(piece);
  // Position in the loop at which the piece starts, carried back to the start of the recording. Later sound = smaller.
  const peaks = [];
  let top = 0;
  for (let i = 0; i < loop; i++) top = Math.max(top, c[i]);
  for (let i = 1; i < loop - 1; i++) if (c[i] > top * 0.35 && c[i] >= c[i - 1] && c[i] > c[i + 1]) {
    const sub = (c[i - 1] - c[i + 1]) / (2 * (c[i - 1] - 2 * c[i] + c[i + 1])) || 0;
    const pos = (((i + sub - p.from) % loop) + loop) % loop;
    peaks.push({ pos, v: c[i] / top });
  }
  peaks.sort((a, b) => b.v - a.v);
  at[p.who] = peaks;
}
const zero = at['Mac alone'][0].pos;
for (const [who, peaks] of Object.entries(at)) {
  const list = peaks.map(p => ({ ms: ((zero - p.pos + 1.5 * loop) % loop - loop / 2) / 48, v: p.v })).filter(p => Math.abs(p.ms) < 1500).slice(0, 6);
  console.log(who.padEnd(12), list.map(p => `${p.ms.toFixed(2)} ms (${Math.round(p.v * 100)}%)`).join('   ') || 'nothing clear');
}
console.log('0 = when the Mac alone is heard. Positive = later.');
