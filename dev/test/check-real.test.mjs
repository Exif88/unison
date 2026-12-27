// Real rooms, recorded with dev/real-record.mjs and dev/real-check.mjs: a MacBook and an iPhone side by side. The recordings
// contain music and stay on the computer they were made on (dev/out/check/, ignored by git). Without them nothing is tested.
// The truth comes from a plain correlation of each half second, which shares no code with arrivals.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { listen, tellApart } from '../../js/sync/arrivals.js';

const WHAT = [
  ['real-mac', [249.3]], ['real-phone', [253.9]], ['real-original-and-phone', [63.85, 253.9]],
  ['real-original-and-copy-and-phone', [63.85, 249.3, 253.77]],
  ['spotify-1', [243.4, 249.29]], ['spotify-2', [244.63, 250.47]], ['spotify-3', [243.6, 245.7]], ['spotify-4', [243.7, 245.73]],
  ['real-silence', null, 'unheard'],
  ['real-both', null, 'noisy'], // only its last second has sound, and both players are still moving into place
];
for (const [name, truth, why] of WHAT) {
  const file = new URL(`../out/check/${name}.f32`, import.meta.url);
  test(name, { skip: !existsSync(file) && 'not on this computer' }, t => {
    const raw = readFileSync(file), all = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    for (const expect of [0, truth?.length || 2]) {
      const r = listen({ mic: all.slice(0, all.length / 2), ref: all.slice(all.length / 2), rate: 48000, expect });
      const sure = r.parts.filter(p => p.confidence === 1).map(p => p.ms);
      t.diagnostic(`${r.clear ? 'clear' : r.why}: ${sure.map(ms => ms.toFixed(2)).join(', ')}, spread ${r.spreadMs.toFixed(2)} ms`);
      assert.equal(r.clear, !!truth);
      if (truth) {
        assert.equal(sure.length, truth.length, sure.join());
        truth.forEach((ms, i) => assert.ok(Math.abs(sure[i] - ms) < 0.3, `${sure[i]} instead of ${ms}`));
      } else { assert.equal(r.why, why); assert.deepEqual(sure, []); }
    }
  });
}

// Three presses of "line up" in the lab (dev/lab/lineup-many.mjs) on rooms that were in line already. The phone was taken to be
// up to 0.9 ms early each time: the foot of its click, instead of the click.
for (const i of [0, 1, 2]) {
  const file = new URL(`../out/check/foot-${i}.json`, import.meta.url);
  test(`foot-${i}: the click counts, not its foot`, { skip: !existsSync(file) && 'not on this computer' }, t => {
    const back = text => new Float32Array(Uint8Array.from(Buffer.from(text, 'base64')).buffer);
    for (const { mic, ref, rate, turns } of JSON.parse(readFileSync(file, 'utf8')).jobs.filter(j => j.turns)) {
      const r = tellApart({ mic: back(mic), ref: back(ref), rate, turns });
      t.diagnostic(r.parts.map(p => `${p.id} ${p.ms?.toFixed(2)} (${p.confidence.toFixed(2)})`).join(', '));
      const sure = r.parts.filter(p => p.confidence === 1);
      assert.ok(sure.length > 1 && r.spreadMs < 0.2, `${r.spreadMs} ms apart`);
    }
  });
}
