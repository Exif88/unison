// In the room opened by real-room.mjs, while music plays: opens the Mac's REAL microphone for a few seconds and says when
// the sound arrives from each speaker. Plays nothing itself. Keeps both recordings, so the same moment can be looked at again.
//   node dev/real-check.mjs run [seconds=4] [file=dev/out/check/real-<time>.f32]
//   node dev/real-check.mjs again <file>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import puppeteer from 'puppeteer-core';
import { examine } from '../js/sync/arrivals.js';

const [what, ...rest] = process.argv.slice(2);
let mic, ref, rate = 48000;

if (what === 'run') {
  const seconds = +(rest[0] || 4), file = rest[1] || `dev/out/check/real-${Date.now()}.f32`;
  const b = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9337', defaultViewport: null });
  let page;
  for (const p of await b.pages()) if (await p.evaluate('!!window.unison').catch(() => false)) page = p;
  const r = await page.evaluate(async seconds => {
    const { record } = await import(new URL('./js/sync/check.js', location.href).href);
    const { now } = await import(new URL('./js/time.js', location.href).href);
    const { ctx, source } = unison.engine;
    const { mic, ref } = await record({ ctx, reference: source.node, now, seconds, onframes() {} });
    const text = x => { const u = new Uint8Array(x.buffer); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
    const { delay, devices } = unison.state;
    return { rate: ctx.sampleRate, mic: text(mic), ref: text(ref), delay, devices: devices.map(d => ({ name: d.name, state: d.state, muted: d.muted, original: d.original, trim: d.trim, outLatencyMs: d.outLatencyMs, errorMs: d.errorMs, path: d.path })) };
  }, seconds);
  await b.disconnect();
  const back = t => new Float32Array(Uint8Array.from(atob(t), c => c.charCodeAt(0)).buffer);
  mic = back(r.mic); ref = back(r.ref); rate = r.rate;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.concat([mic, ref].map(x => Buffer.from(x.buffer))));
  writeFileSync(file + '.json', JSON.stringify({ rate, delay: r.delay, devices: r.devices }, null, 1));
  console.log('kept as', file, '\ndelay', JSON.stringify(r.delay), '\n' + r.devices.map(d => JSON.stringify(d)).join('\n'));
} else {
  const raw = readFileSync(rest[0]);
  const all = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
  mic = all.slice(0, all.length / 2); ref = all.slice(all.length / 2);
  try { rate = JSON.parse(readFileSync(rest[0] + '.json', 'utf8')).rate; } catch {}
}

const db = v => (20 * Math.log10(v || 1e-9)).toFixed(1) + ' dB';
const rms = x => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
console.log(`microphone ${db(rms(mic))}, music ${db(rms(ref))}`);
const { answer: r, ppm } = examine({ mic, ref, rate });
console.log(r.clear ? 'CLEAR' : 'not clear: ' + r.why, `spread ${r.spreadMs.toFixed(2)} ms, noise ${db(r.noise)}, clocks ${ppm.toFixed(0)} ppm apart`);
for (const p of r.parts) console.log(`  ${p.ms.toFixed(2).padStart(8)} ms  ${db(p.level)}  confidence ${p.confidence.toFixed(2)}`);
