// AUDIBLE. In the room opened by real-room.mjs: runs the real tuning and records it at the same time with a second tap on
// the microphone. Both devices are in one recording, so their distance is right whatever the microphone's own delay is.
//   node dev/real-tune.mjs [out.wav]
import { writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { findChirp, bandLevel } from '../js/sync/chirp.js';

const b = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9337', defaultViewport: null });
let page;
for (const p of await b.pages()) if (await p.evaluate('!!window.unison').catch(() => false)) page = p;

const r = await page.evaluate(async () => {
  const { now } = await import('./js/time.js');
  const { ctx, player } = unison.engine;
  const name = 'raw-mic-' + Math.random().toString(36).slice(2);
  const code = `registerProcessor('${name}', class extends AudioWorkletProcessor {
    process([i]) { if (i[0]) this.port.postMessage({ f: currentFrame, d: i[0].slice() }); return true; } });`;
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  const blocks = [], pairs = [], told = [];
  const media = navigator.mediaDevices, real = media.getUserMedia.bind(media);
  let mic = '';
  media.getUserMedia = async c => {
    const stream = await real(c);
    mic = stream.getAudioTracks()[0].label;
    const node = new AudioWorkletNode(ctx, name, { numberOfOutputs: 0 });
    node.port.onmessage = ({ data }) => { blocks.push(data); if (blocks.length % 15 === 0) pairs.push(now() - (data.f + 128) / ctx.sampleRate * 1000); };
    ctx.createMediaStreamSource(stream).connect(node);
    return stream;
  };
  const playAt = player.playAt.bind(player);
  player.playAt = (s, at) => { told.push({ at, in: at - now() }); playAt(s, at); };
  await unison.tune();
  media.getUserMedia = real;
  player.playAt = playAt;
  pairs.sort((a, b) => a - b);
  const first = blocks[0].f, x = new Float32Array(blocks.at(-1).f + 128 - first);
  for (const k of blocks) x.set(k.d, k.f - first);
  const bytes = new Uint8Array(x.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const { tuning, devices, delay } = unison.state;
  return {
    rate: ctx.sampleRate, startMs: pairs[Math.floor(pairs.length * 0.05)] + first / ctx.sampleRate * 1000, told, pcm: btoa(s), mic,
    tuning, delay, devices: devices.map(d => ({ id: d.id, name: d.name, self: d.self, trim: d.trim, muted: d.muted, path: d.path, rtt: d.rtt })),
  };
});
await b.disconnect();

const x = new Float32Array(Uint8Array.from(atob(r.pcm), c => c.charCodeAt(0)).buffer);
const db = v => (20 * Math.log10(v || 1e-9)).toFixed(1) + ' dB';
console.log('tuning says:', JSON.stringify(r.tuning), 'delay', r.delay.ms);
console.log('devices:', JSON.stringify(r.devices));
console.log(`microphone ${r.mic}, ${(x.length / r.rate).toFixed(1)} s; the Mac was told:`, r.told.map(t => `at +${((t.at - r.told[0].at)).toFixed(0)} ms, ${t.in.toFixed(0)} ms ahead`).join('; '));
// Every chirp of either kind anywhere in the recording, in slices, against the time the Mac's first one was planned for.
const base = (r.told[0]?.at ?? r.startMs) - r.startMs;
for (let ms = 0; ms + 350 < x.length / r.rate * 1000; ms += 50) {
  const from = Math.round(ms * r.rate / 1000), part = x.subarray(from, from + Math.round(0.35 * r.rate));
  for (const kind of ['up', 'down']) {
    const hit = findChirp(part, r.rate, kind, { from: 0, to: Math.round(0.05 * r.rate) });
    if (!hit) continue;
    let loud = 0;
    for (const v of part) loud = Math.max(loud, Math.abs(v));
    console.log(`  ${kind.padEnd(4)} at ${(ms + hit.at / r.rate * 1000 - base).toFixed(2).padStart(9)} ms   ${hit.snr.toFixed(0)}x noise, loudest ${db(loud)}, band ${db(bandLevel(part, r.rate))}`);
  }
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
