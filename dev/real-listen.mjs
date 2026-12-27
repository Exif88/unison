// AUDIBLE. In the room opened by real-room.mjs: chirps on each device in turn, recorded raw with the Mac's microphone, and
// looked at here: how loud, how late. For when the tuning says "not heard" and one wants to know why.
//   node dev/real-listen.mjs [out.wav]
import { writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { findChirp, bandLevel } from '../js/sync/chirp.js';

const b = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9337', defaultViewport: null });
let page;
for (const p of await b.pages()) if (await p.evaluate('!!window.unison').catch(() => false)) page = p;

const r = await page.evaluate(async () => {
  const { chirp } = await import('./js/sync/chirp.js');
  const { packSamples } = await import('./js/session/samples.js');
  const { now } = await import('./js/time.js');
  const { ctx, player } = unison.engine;
  const before = unison.state.source;
  if (before) unison.stopSource();
  await new Promise(r => setTimeout(r, 700));
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  const track = stream.getAudioTracks()[0];
  const url = URL.createObjectURL(new Blob([`registerProcessor('raw-mic-${ctx.currentTime}', class extends AudioWorkletProcessor {
    process([i]) { if (i[0]) this.port.postMessage({ f: currentFrame, d: i[0].slice() }); return true; } });`], { type: 'text/javascript' }));
  const name = `raw-mic-${ctx.currentTime}`;
  // The name is read twice from the same clock value only if nothing moved: register under whatever the blob says.
  const code = await (await fetch(url)).text();
  await ctx.audioWorklet.addModule(url);
  const node = new AudioWorkletNode(ctx, /'(raw-mic-[^']+)'/.exec(code)[1], { numberOfOutputs: 0 });
  const blocks = [], pairs = [];
  node.port.onmessage = ({ data }) => { blocks.push(data); if (blocks.length % 15 === 0) pairs.push(now() - (data.f + 128) / ctx.sampleRate * 1000); };
  const src = ctx.createMediaStreamSource(stream);
  src.connect(node);
  await new Promise(r => setTimeout(r, 400));
  const t0 = now() + 900, plan = [];
  const devices = unison.state.devices;
  let at = t0;
  for (const round of [0, 1]) for (const d of devices) {
    const kind = plan.length % 2 ? 'down' : 'up';
    plan.push({ name: d.name, kind, at });
    if (d.self) player.playAt(chirp(kind, 48000), at);
    else plan.at(-1).remote = d.id;
    at += 900;
  }
  // Only the session can reach the other devices; the tuning does it through the same call.
  unison.__chirp?.(plan.filter(p => p.remote), kind => packSamples(chirp(kind, 48000)));
  await new Promise(r => setTimeout(r, at - now() + 700));
  src.disconnect(); track.stop();
  pairs.sort((a, b) => a - b);
  const first = blocks[0].f, x = new Float32Array(blocks.at(-1).f + 128 - first);
  for (const k of blocks) x.set(k.d, k.f - first);
  const bytes = new Uint8Array(x.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { rate: ctx.sampleRate, startMs: pairs[Math.floor(pairs.length * 0.05)] + first / ctx.sampleRate * 1000, plan, pcm: btoa(s), mic: track.label, settings: track.getSettings(), micState: { muted: track.muted }, player: { gain: player.gain, muted: player.muted }, ctx: ctx.state };
});
await b.disconnect();

const raw = Uint8Array.from(atob(r.pcm), c => c.charCodeAt(0));
const x = new Float32Array(raw.buffer);
const db = v => (20 * Math.log10(v || 1e-9)).toFixed(1) + ' dB';
let peak = 0;
for (const v of x) peak = Math.max(peak, Math.abs(v));
console.log('microphone:', r.mic, JSON.stringify(r.settings));
console.log(`recorded ${(x.length / r.rate).toFixed(1)} s, loudest ${db(peak)}, player`, r.player, r.ctx);
for (const p of r.plan) {
  const at = Math.round((p.at - r.startMs) / 1000 * r.rate);
  const part = x.slice(Math.max(0, at - r.rate * 0.1), at + r.rate * 0.8);
  let loud = 0;
  for (const v of part) loud = Math.max(loud, Math.abs(v));
  const hit = findChirp(part, r.rate, p.kind);
  console.log(`${p.name} ${p.kind}: loudest ${db(loud)}, in the chirp's band ${db(bandLevel(part, r.rate))}, ${p.remote ? '(not told to play here)' : hit ? `heard ${((hit.at / r.rate) * 1000 - 100).toFixed(2)} ms after its time, ${hit.snr.toFixed(0)} times the noise` : 'NOT HEARD'}`);
}
if (process.argv[2]) {
  const v = new DataView(new ArrayBuffer(44 + x.length * 2));
  const text = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 36 + x.length * 2, true); text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, r.rate, true);
  v.setUint32(28, r.rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, x.length * 2, true);
  x.forEach((s, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 32767, true));
  writeFileSync(process.argv[2], Buffer.from(v.buffer));
}
