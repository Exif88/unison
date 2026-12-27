// AUDIBLE. In the room opened by real-room.mjs: plays the beat in several arrangements and keeps the microphone and what was
// sent, side by side in one timeline, in the format of real-check.mjs ("again <file>" looks at one of them).
// Needs nothing from the page but `unison`, so it also works with an older published version.
//   node dev/real-record.mjs <folder>
import { mkdirSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const folder = process.argv[2] || 'dev/out/check';
const SECONDS = 4;
const b = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9337', defaultViewport: null });
let page;
for (const p of await b.pages()) if (await p.evaluate('!!window.unison').catch(() => false)) page = p;

const r = await page.evaluate(async seconds => {
  const wait = ms => new Promise(done => setTimeout(done, ms));
  const text = x => { const u = new Uint8Array(x.buffer); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
  await unison.chooseSource('test');
  const { ctx, source } = unison.engine;
  const me = unison.state.devices.find(d => d.self), phone = unison.state.devices.find(d => !d.self);
  if (!phone) { unison.stopSource(); return { error: 'no phone in the room' }; }
  const name = 'two-' + Math.random().toString(36).slice(2);
  const code = `registerProcessor('${name}', class extends AudioWorkletProcessor {
    process([m, s]) {
      const two = new Float32Array(256);
      if (m[0]) two.set(m[0]);
      if (s[0]) for (let i = 0; i < 128; i++) two[128 + i] = s[1] ? (s[0][i] + s[1][i]) / 2 : s[0][i];
      this.port.postMessage({ f: currentFrame, two }, [two.buffer]);
      return true;
    } });`;
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  const mic = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, name, { numberOfInputs: 2, numberOfOutputs: 0 });
  mic.connect(node, 0, 0);
  source.node.connect(node, 0, 1);
  const original = new GainNode(ctx, { gain: 0 }); // stands in for an app that plays on this Mac by itself, at once
  source.node.connect(original).connect(ctx.destination);
  const takes = [];
  const take = async (label, mac, hears, early = 0) => {
    unison.setDevice(me.id, { muted: !mac });
    unison.setDevice(phone.id, { muted: !hears });
    original.gain.value = early;
    await wait(1500);
    const n = Math.ceil(seconds * ctx.sampleRate / 128), a = new Float32Array(n * 128), s = new Float32Array(n * 128);
    let first = -1, holes = 0, last = -1;
    await new Promise(done => {
      node.port.onmessage = ({ data }) => {
        if (first < 0) first = data.f;
        if (last >= 0 && data.f !== last + 128) holes++;
        last = data.f;
        const at = data.f - first;
        if (at >= n * 128) { node.port.onmessage = null; done(); return; }
        a.set(data.two.subarray(0, 128), at);
        s.set(data.two.subarray(128), at);
      };
    });
    const { delay, devices } = unison.state;
    takes.push({ label, holes, mic: text(a), ref: text(s), info: { rate: ctx.sampleRate, label, delay, devices: devices.map(d => ({ name: d.name, state: d.state, muted: d.muted, trim: d.trim, outLatencyMs: d.outLatencyMs, errorMs: d.errorMs, rtt: d.rtt, path: d.path })) } });
  };
  try {
    await take('both', true, true);
    await take('mac', true, false);
    await take('phone', false, true);
    await take('original-and-phone', false, true, 0.8);
    await take('original-and-copy-and-phone', true, true, 0.8); // the echo of 25 December
    await take('silence', false, false);
  } finally {
    original.disconnect();
    unison.setDevice(me.id, { muted: false });
    unison.setDevice(phone.id, { muted: false });
    unison.stopSource();
    for (const t of stream.getTracks()) t.stop();
    mic.disconnect();
  }
  return { takes };
}, SECONDS);
await b.disconnect();
if (r.error) { console.log(r.error); process.exit(1); }
mkdirSync(folder, { recursive: true });
const raw = t => Buffer.from(t, 'base64');
for (const t of r.takes) {
  const file = `${folder}/real-${t.label}.f32`;
  writeFileSync(file, Buffer.concat([raw(t.mic), raw(t.ref)]));
  writeFileSync(file + '.json', JSON.stringify(t.info, null, 1));
  const x = new Float32Array(new Uint8Array(raw(t.mic)).buffer);
  const db = 20 * Math.log10(Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length) || 1e-9);
  console.log(`${t.label.padEnd(28)} microphone ${db.toFixed(1)} dB, holes ${t.holes}, delay ${t.info.delay.ms} ms`);
}
