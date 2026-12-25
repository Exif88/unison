import test from 'node:test';
import assert from 'node:assert/strict';
import { CaptureClock } from '../../js/audio/encoder.js';
import { makeBeat, BEAT } from '../../js/audio/source.js';

// A sound card that renders in bursts and runs `ppm` too fast, messages that come late, and a page that hangs at times.
function simulate({ seconds, ppm = 0, burst = 256, lead = 32, outOk = true, stallAt = Infinity, stallMs = 0, busy = () => 0, leadAt = () => lead }) {
  let seed = 3;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const clock = new CaptureClock();
  const origin = 1.7e12;
  const rows = [];
  // Real time at which the burst that ends with this sample has been rendered.
  const real = sample => origin + sample / 48 / (1 + ppm / 1e6) + (sample / 48000 > stallAt ? stallMs : 0);
  for (let end = 480; end < seconds * 48000; end += 480) {
    const rendered = real(Math.ceil(end / burst) * burst);
    const arrival = rendered + 0.05 + random() ** 4 * 3 + busy(end / 48000);
    const out = outOk ? real(end) - end / 48 + leadAt(end / 48000) + (random() - .5) * .2 : null;
    const jumped = clock.add(end, arrival, out);
    rows.push({ t: end / 48000, pts: clock.at(end - 480), error: clock.at(end) - real(end), jumped });
  }
  return { rows, clock };
}
const worst = (rows, from, to = Infinity) => Math.max(...rows.filter(r => r.t > from && r.t < to).map(r => Math.abs(r.error)));

test('pts follow a sound card that runs 90 ppm fast, without jitter', () => {
  const { rows, clock } = simulate({ seconds: 120, ppm: 90 });
  assert.ok(worst(rows, 1) < 0.6, `off by ${worst(rows, 1)} ms`);
  assert.ok(Math.abs(clock.driftPpm + 90) < 5, `drift ${clock.driftPpm}`);
  const steps = rows.slice(101).map((r, i) => Math.abs(r.pts - rows[i + 100].pts - 10));
  assert.ok(Math.max(...steps) < 0.005, `step off by ${Math.max(...steps)} ms`);
  assert.equal(rows.filter(r => r.jumped).length, 1);
});

test('a page that hangs for a second changes nothing', () => {
  const { rows } = simulate({ seconds: 40, busy: t => t > 20 && t < 21 ? (21 - t) * 1000 : 0 });
  assert.equal(rows.filter(r => r.jumped).length, 1);
  assert.ok(worst(rows, 1) < 0.6);
});

test('a context that stands still for 150 ms starts anew within half a second', () => {
  for (const outOk of [true, false]) {
    const { rows } = simulate({ seconds: 40, stallAt: 20, stallMs: 150, outOk });
    const jumps = rows.filter(r => r.jumped);
    assert.equal(jumps.length, 2);
    assert.ok(jumps[1].t - 20 < (outOk ? 0.7 : 1.1), `noticed after ${jumps[1].t - 20} s`);
    assert.ok(worst(rows, jumps[1].t + .01) < 2.5);
  }
});

test('one missed buffer is caught up quietly', () => {
  const { rows } = simulate({ seconds: 60, stallAt: 20, stallMs: 5.33 });
  assert.equal(rows.filter(r => r.jumped).length, 1);
  assert.ok(worst(rows, 45) < 0.6, `off by ${worst(rows, 45)} ms`);
  const steps = rows.slice(101).map((r, i) => Math.abs(r.pts - rows[i + 100].pts - 10));
  assert.ok(Math.max(...steps) < 0.005, `step off by ${Math.max(...steps)} ms`);
});

test('headphones with another delay are no reason to start anew', () => {
  const { rows } = simulate({ seconds: 60, leadAt: t => t > 20 ? 190 : 32 });
  assert.equal(rows.filter(r => r.jumped).length, 1);
  assert.ok(worst(rows, 1) < 1, `off by ${worst(rows, 1)} ms`);
});

test('works from the messages alone when the browser says nothing about its output', () => {
  const { rows } = simulate({ seconds: 60, ppm: -40, burst: 1024, outOk: false });
  assert.ok(worst(rows, 5) < 2, `off by ${worst(rows, 5)} ms`);
});

test('the beat: a hard knock on every beat, a seamless loop, no clipping', () => {
  const { left, right } = makeBeat();
  assert.equal(left.length, BEAT * 32);
  let peak = 0;
  for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  assert.ok(peak > 0.5 && peak <= 0.9, `peak ${peak}`);
  // The edge of the knock: a jump from one sample to the next that nothing else in the loop has.
  const edge = i => Math.abs(left[i] - left[(i + left.length - 1) % left.length]);
  const loudest = [...left.keys()].sort((a, b) => edge(b) - edge(a)).slice(0, 32).map(i => i % BEAT);
  assert.ok(loudest.every(i => i === 0), `edges at ${[...new Set(loudest)]}`);
});
