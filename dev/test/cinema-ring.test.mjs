import test from 'node:test';
import assert from 'node:assert/strict';
import { storedSize } from '../../js/video/ring.js';
import { ArrivalClock } from '../../js/video/delayed.js';

const held = (ms, fps = 30) => ms * fps / 1000 + 4;

test('pictures are kept in full up to a second, smaller beyond, never above 128 MB', () => {
  assert.deepEqual(storedSize(1920, 1080, held(350)), [1920, 1080]);
  assert.deepEqual(storedSize(1920, 1080, held(1000)), [1920, 1080]);
  assert.deepEqual(storedSize(1920, 1080, held(2000)), [1440, 810]);
  for (const ms of [60, 350, 1000, 1500, 2000, 2500]) {
    const [w, h] = storedSize(1920, 1080, held(ms));
    assert.ok(w * h * 1.5 * held(ms) <= 128e6, `${ms} ms`);
    assert.ok(Math.abs(w / h - 16 / 9) < 0.01);
  }
});

test('a small picture is left as it is, odd sizes included', () => {
  assert.deepEqual(storedSize(1281, 719, held(350)), [1281, 719]);
});

test('arrival clock: the quickest arrival sets the time, late ones do not move it', () => {
  const clock = new ArrivalClock();
  clock.at(1000, 501_012);
  clock.at(1033, 501_040);
  assert.equal(clock.at(1066, 501_099), 501_073);
  // another capture with another zero, further ahead or further back
  assert.equal(clock.at(5, 502_000), 502_000);
  assert.equal(clock.at(900_000, 503_000), 503_000);
});
