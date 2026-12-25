// Who plays what, as plain numbers. What it sounds like is measured in dev/lab/mix.html (last test here runs it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mixFor, roleForPosition, roleName, roleZones, audibleRoles } from '../../js/audio/mix.js';

const PLACES = ['left', 'right', 'center', 'rear-left', 'rear-right', 'sub'];

test('positions become roles', () => {
  const at = (x, y) => roleForPosition({ x, y });
  assert.equal(at(0, -0.8), 'center');
  assert.equal(at(0.2, -0.9), 'center');
  assert.equal(at(-0.7, -0.55), 'left');
  assert.equal(at(0.72, -0.5), 'right');
  assert.equal(at(-1, -0.02), 'left', 'far to one side but in front');
  assert.equal(at(1, 0), 'right', 'right beside you');
  assert.equal(at(-0.68, 0.62), 'rear-left');
  assert.equal(at(0.7, 0.66), 'rear-right');
  assert.equal(at(-0.05, 0.9), 'rear-left');
  assert.ok(at(0, 0.9).startsWith('rear-'), 'straight behind');
  assert.equal(at(0, 0), 'center');
  for (let x = -1; x <= 1; x += 0.05) for (let y = -1; y <= 1; y += 0.05) assert.ok(PLACES.includes(at(x, y)));
});

// Every room that can be put together from these places, with one to three devices on the first one.
function* rooms() {
  for (let bits = 1; bits < 64; bits++) {
    const roles = PLACES.filter((_, i) => bits >> i & 1);
    for (let extra = 0; extra < 3; extra++) yield [...Array(extra).fill(roles[0]), ...roles];
  }
}

// Level of one input in one device, without the filters: the louder of its two speakers.
function level(mix, [l, r]) {
  const [ll, lr, rl, rr] = mix.direct;
  const mono = ([a, b]) => Math.abs(a * l + b * r);
  return Math.max(Math.abs(ll * l + rl * r), Math.abs(lr * l + rr * r), mono(mix.middle), mono(mix.rear));
}

test('nothing disappears, whoever is missing', () => {
  const inputs = { 'left only': [1, 0], 'right only': [0, 1], voices: [1, 1], ambience: [1, -1] };
  for (const present of rooms()) {
    for (const [name, input] of Object.entries(inputs)) {
      // Power of the whole room, against one device that plays everything.
      const power = present.reduce((sum, role) => sum + level(mixFor(role, { roles: present }), input) ** 2, 0);
      const db = 10 * Math.log10(power);
      assert.ok(db > -3.1, `${name} is ${db.toFixed(1)} dB in [${present}]`);
    }
  }
});

test('left and right stay balanced, however many share a side', () => {
  for (const present of rooms()) {
    const power = input => present.reduce((sum, role) => sum + level(mixFor(role, { roles: present }), input) ** 2, 0);
    const db = 10 * Math.log10(power([1, 0]) / power([0, 1]));
    assert.ok(Math.abs(db) < 3.1, `${db.toFixed(1)} dB in [${present}]`);
  }
});

test('one device in front plays plain stereo, one behind the whole back', () => {
  const present = ['center', 'rear-left'];
  assert.deepEqual(mixFor('center', { roles: present }), mixFor('all'));
  assert.equal(roleName('center', { roles: present }), 'Front');
  assert.equal(roleName('rear-left', { roles: present }), 'Back');
  assert.deepEqual(roleZones('rear-left', { roles: present }), ['rear-left', 'rear-right']);
  assert.deepEqual(mixFor('rear-left', { roles: ['rear-left'] }), mixFor('all'));
  assert.deepEqual(mixFor('sub', { roles: ['sub'] }), mixFor('all'));
});

test('a complete room uses the plain names and areas', () => {
  assert.equal(roleName('center'), 'Middle');
  assert.equal(roleName('rear-right'), 'Back right');
  assert.deepEqual(roleZones('left'), ['left']);
  assert.equal(roleName('sub', { roles: ['left', 'right', 'sub'] }), 'Bass');
});

test('only devices that can be heard count', () => {
  const d = (role, state, more = {}) => ({ role, state, gain: 0.8, muted: false, ...more });
  assert.deepEqual(audibleRoles([
    d('center', 'ok'), d('left', 'away'), d('right', 'syncing'), d('rear-left', 'ok', { muted: true }), d('sub', 'waiting'),
  ]), ['center', 'right']);
});

test('measured in a real browser', { timeout: 200_000 }, async () => {
  const { lab } = await import('../lab.mjs');
  const l = await lab({ quiet: true });
  try {
    await l.page.goto(`${l.url}/dev/lab/mix.html`);
    await l.page.waitForFunction('window.done', { timeout: 60_000, polling: 200 });
    const done = await l.page.evaluate('window.done');
    assert.deepEqual(done.failed, []);
    assert.ok(done.ok);
  } finally { await l.close(); }
});
