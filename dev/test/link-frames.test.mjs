// Cutting streams into frames and changing the sample rate, without a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FrameCutter } from '../../js/audio/link-frames.js';
import { Resampler } from '../../js/audio/link-resampler.js';
import { linkServer } from './link-server.mjs';

(await linkServer()).close(); // makes the sounds
const sound = name => new Uint8Array(readFileSync(new URL('../out/link/' + name, import.meta.url)));
// The same bytes in pieces of odd sizes, as a network hands them over.
function cut(bytes, seed = 1) {
  const c = new FrameCutter(), out = [];
  for (let i = 0; i < bytes.length;) { seed = seed * 16807 % 2147483647; const n = 1 + seed % 3000; out.push(...c.push(bytes.subarray(i, i + n))); i += n; }
  return { out, cutter: c };
}

for (const [name, rate, format] of [['song.mp3', 48000, 'mp3 48000 2'], ['low.mp3', 44100, 'mp3 44100 2'], ['song.aac', 44100, 'aac 2 44100 2']]) {
  test(`${name}: every frame, whatever the pieces`, () => {
    const { out } = cut(sound(name));
    assert.deepEqual([...new Set(out.map(f => f.format))], [format]);
    const seconds = out.reduce((s, f) => s + f.frames / f.rate, 0);
    assert.ok(Math.abs(seconds - 20) < 0.15, `${seconds} s`);
    assert.deepEqual(cut(sound(name), 99).out.map(f => f.data.length), out.map(f => f.data.length));
  });
  test(`${name}: joined in the middle of a frame`, () => {
    const all = cut(sound(name)).out, late = cut(sound(name).subarray(50_001)).out;
    assert.deepEqual([...new Set(late.map(f => f.format))], [format]);
    // From there on the very same frames.
    assert.deepEqual(late.slice(-50).map(f => f.data), all.slice(-50).map(f => f.data));
  });
}

test('a broken piece in the middle costs a few frames, no more', () => {
  const b = sound('song.mp3').slice(), before = cut(b).out.length;
  for (let i = 100_000; i < 101_000; i++) b[i] = i * 7 & 255;
  const after = cut(b).out;
  assert.ok(before - after.length <= 6 && after.length <= before, `${before} → ${after.length}`);
});

test('what is no sound gives nothing and says so', () => {
  const text = new TextEncoder().encode('<html>' + 'Nice song. '.repeat(30_000));
  const { out, cutter } = cut(text);
  assert.equal(out.length, 0);
  assert.ok(cutter.skipped > 200_000);
});

for (const [from, to] of [[44100, 48000], [48000, 44100], [22050, 48000], [32000, 44100]]) {
  test(`${from} → ${to}: same tone, no seams`, () => {
    const r = new Resampler(from, to), out = [], n = from, x = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 1000 * i / from));
    let seed = 5;
    for (let i = 0; i < n;) { seed = seed * 16807 % 2147483647; const k = 1 + seed % 2000; out.push(...r.push(x.subarray(i, i + k), x.subarray(i, i + k))[0]); i += k; }
    assert.ok(Math.abs(out.length - to) < 60, `${out.length} samples`);
    let worst = 0;
    for (let i = 200; i < out.length - 200; i++) worst = Math.max(worst, Math.abs(out[i] - 0.5 * Math.sin(2 * Math.PI * 1000 * i / to)));
    assert.ok(worst < 0.0005, `off by ${worst}`);
  });
}

test('the same rate goes through untouched', () => {
  const l = Float32Array.of(1, 2, 3), r = Float32Array.of(4, 5, 6);
  assert.deepEqual(new Resampler(48000, 48000).push(l, r), [l, r]);
});
