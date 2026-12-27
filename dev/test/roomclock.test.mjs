// The room's time goes on when another device gives it (js/session/roomclock.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoomClock } from '../../js/session/roomclock.js';
import { now } from '../../js/time.js';

const wait = ms => new Promise(r => setTimeout(r, ms));

// Two on this one computer, so they share now(). `shift` pretends that the one that answers lives in another time.
function follow(clock, giver, shift = 0) {
  return { send: buf => setTimeout(() => {
    const pong = giver().answer(buf, now());
    const v = new DataView(pong);
    for (const at of [16, 24]) v.setFloat64(at, v.getFloat64(at, true) + shift, true);
    setTimeout(() => clock().handle(pong, now()), 1);
  }, 1) };
}

test('one follows, then carries on, and a third one that follows it notices no jump', async t => {
  const first = new RoomClock();
  let giver = first, shift = 5000;
  const a = new RoomClock({ send: buf => follow(() => a, () => giver, shift).send(buf) });
  const b = new RoomClock({ send: buf => follow(() => b, () => giver, shift).send(buf) });
  t.after(() => { a.stop(); b.stop(); }); // or their timers go on for ever
  a.start(); b.start();
  await wait(1200);
  assert.ok(a.ready && b.ready);
  assert.ok(Math.abs(a.toHost(now()) - now() - 5000) < 1.5);

  const at = now(), before = a.toHost(at);
  a.keep();
  assert.ok(Math.abs(a.toHost(at) - before) < 0.1, 'it counts on');
  assert.ok(Math.abs(a.toLocal(a.toHost(at)) - at) < 1e-3);
  giver = a;
  shift = 0;
  const seen = [];
  for (let i = 0; i < 30; i++) { const t = now(); seen.push(b.toHost(t) - t); await wait(50); }
  assert.ok(seen.every(v => Math.abs(v - 5000) < 2), `${Math.min(...seen)} to ${Math.max(...seen)}`);
  assert.ok(b.ready);

  // And back: somebody else was first.
  giver = b;
  b.keep();
  a.follow({ send: buf => follow(() => a, () => giver).send(buf) });
  a.start();
  assert.ok(a.ready && Math.abs(a.toHost(now()) - now() - 5000) < 2);
  await wait(800);
  assert.ok(Math.abs(a.toHost(now()) - b.toHost(now())) < 1.5);
});
