// How late everybody plays (js/session/delay.js): what a room will need when somebody starts to play, and when the delay moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DelayKeeper, needWhen, roomNeed, wantedDelay } from '../../js/session/delay.js';

const device = (id, more = {}) => ({ id, self: false, state: 'ok', rtt: 1, jitter: 1, path: 'direct', outLatencyMs: 15, needMs: 40, trim: 0, ...more });
const far = { rtt: 360, jitter: 40, path: 'relay' };

test('needWhen: up to the middle, and from there to the farthest one', () => {
  const near = [device('hub', { self: true, rtt: 0, jitter: 0 }), device('a'), device('b')];
  assert.ok(Math.abs(needWhen('hub', near) - 46) < 1);
  assert.ok(Math.abs(needWhen('a', near) - 47) < 1);
  const wide = [near[0], device('a', far), device('b', far), near[2]];
  assert.equal(needWhen('hub', wide), 30 + 210 + 15);
  assert.equal(needWhen('a', wide), 30 + 210 + 210 + 15);
  // Who is not there does not count, and one that has to play earlier (a slow speaker) needs that much more.
  assert.equal(needWhen('hub', [near[0], device('a', { ...far, state: 'away' }), device('b', { trim: -200 })]), 30 + 1 + 15 + 200);
  assert.equal(needWhen('a', [near[0], device('a', far)]), 30 + 210 + 15);
});

test('a take-over from far away begins with enough, one nearby changes nothing', () => {
  const k = new DelayKeeper();
  assert.equal(k.startWith(47), 350);
  const start = k.startWith(465);
  assert.equal(start, Math.round(wantedDelay('auto', 465)));
  k.begin(start);
  // The needs measured so far are still those of the one before: that is no reason to go down at once.
  for (let t = 0; t < 14_000; t += 250) assert.equal(k.update(270, t), start);
  assert.ok(k.update(270, 15_500) < start);
  k.set('manual', 120);
  k.update(270, 16_000);
  assert.equal(k.startWith(465), 120, 'set by hand is set by hand');
});

test('roomNeed: the slowest one that is there', () => {
  assert.equal(roomNeed([device('a', { needMs: 90 }), device('b', { needMs: 300, state: 'away' }), device('c', { needMs: 120 })]), 120);
  assert.equal(roomNeed([]), 0);
});
