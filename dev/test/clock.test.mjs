// node --test dev/test/clock.test.mjs      The network is simulated (dev/lab/clock-sim.mjs prints the full table).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Clock, answerPing } from '../../js/sync/clock.js';
import { SCENARIOS, MOBILE, STRESS, LineFit, quantile, simple, simulate, summary } from '../lab/clock-sim.mjs';

const done = new Map(); // a run is ten simulated minutes: never do the same one twice
const measured = name => done.get(name) ?? done.set(name, summary(name, { seeds: 3 })).get(name);

// ms: [p95, worst after the first 3 s, ready]. 0.1 ms of each is the simulated way back being 0.2 ms longer.
const LIMITS = {
  laptop: [0.25, 0.5, 800], phone: [0.5, 1, 800], spikes: [0.8, 2.2, 1200], powersave: [0.5, 1, 800],
  crowded: [2, 4, 2000], warming: [0.6, 1.2, 1000], hidden: [0.5, 1, 2500], sleeper: [0.6, 1.5, 1000], reload: [0.5, 1.3, 1000],
};

for (const [name, [p95, worst, ready]] of Object.entries(LIMITS)) {
  test(`${name}: ${SCENARIOS[name].note}`, t => {
    const s = measured(name);
    t.diagnostic(`median ${s.median.toFixed(2)}, p95 ${s.p95.toFixed(2)}, worst ${s.worst.toFixed(2)} ms, ready after ${Math.round(s.ready)} ms, honest ${(100 * s.honest).toFixed(0)} %`);
    assert.ok(s.p95 < p95, `p95 ${s.p95}`);
    assert.ok(s.worst < worst, `worst ${s.worst}`);
    assert.ok(s.ready < ready, `ready ${s.ready}`);
    assert.ok(s.honest > 0.9, `errorMs covers the real error only ${s.honest} of the time`);
    assert.ok(s.rateMax < 650, `told time runs off by ${s.rateMax} ppm`);
    assert.ok(s.pings < 5, `${s.pings} pings a second`);
    if (!['sleeper', 'reload'].includes(name)) assert.equal(s.steps, 0, 'a step without a jump');
  });
}

// ms: [constant, wander p95, worst wander]. The constant part is half of what the simulated way there is longer than the
// way back; no clock can see it, the microphone tuning takes it out. The wandering part is what stays.
const AWAY = {
  lte: [3, 1.6, 4], satLte: [6, 1.2, 3], hostLte: [6, 1.2, 3], cells: [3, 2, 4], bloat: [6, 2, 4], relay: [2.5, 1.5, 3.5],
  relayHome: [6, 1.5, 3], switching: [0.8, 1, 2], untold: [0.8, 1, 2],
};
for (const [name, [constant, wander, worst]] of Object.entries(AWAY)) {
  test(`${name}: ${MOBILE[name].note}`, t => {
    const s = measured(name);
    t.diagnostic(`constant ${s.constant.toFixed(2)}, wander p95 ${s.wander95.toFixed(2)}, worst ${s.wanderMax.toFixed(2)} ms, ready after ${Math.round(s.ready)} ms, claimed ${s.claim.toFixed(1)}, honest ${(100 * s.honest).toFixed(0)} %`);
    assert.ok(Math.abs(s.constant) < constant, `constant ${s.constant}`);
    assert.ok(s.wander95 < wander, `wander p95 ${s.wander95}`);
    assert.ok(s.wanderMax < worst, `worst wander ${s.wanderMax}`);
    assert.ok(s.honest > 0.95, `honest ${s.honest}`);
    assert.ok(s.ready < 2500, `ready ${s.ready}`);
    assert.equal(s.steps, 0, 'a new path taken for a jump of the clock');
  });
}

test('relay first, direct a little later: the better path is believed at once', () => {
  const s = measured('upgrade');
  assert.ok(s.p95 < 0.6, `p95 ${s.p95}`);
  assert.ok(s.early < 1, `p95 in the first minute ${s.early}`);
});

test('a phone that sleeps and wakes up in another network', () => {
  for (let seed = 1; seed <= 4; seed++) {
    const r = simulate('wake', { seed });
    for (const ms of r.recovery) assert.ok(ms !== null && ms < 1500, `recovered after ${ms} ms`);
    assert.ok(quantile(r.errors, 0.95) < 5, `p95 ${quantile(r.errors, 0.95)}`);
    assert.ok(quantile(r.errors, 1) < 8, `worst ${quantile(r.errors, 1)}`);
  }
});

test('better than the quickest of the last n pings, and than a line through the quickest', () => {
  for (const name of ['phone', 'spikes', 'powersave', 'crowded', 'warming']) {
    const ours = measured(name).p95;
    for (const n of [8, 20]) assert.ok(ours < 0.7 * summary(name, { seeds: 3, ClockClass: simple(n) }).p95, `${name}, simple ${n}`);
  }
  assert.ok(measured('crowded').p95 < 0.7 * summary('crowded', { seeds: 3, ClockClass: LineFit }).p95);
});

test('a sleep is noticed, announced once and right again within 1.2 s', () => {
  for (let seed = 1; seed <= 5; seed++) {
    const r = simulate('sleeper', { seed });
    const slept = SCENARIOS.sleeper.sleeps.map(s => s[1]);
    assert.equal(r.steps.length, slept.length);
    r.steps.forEach(([, delta], i) => assert.ok(Math.abs(delta - slept[i]) < 10, `step of ${delta} after ${slept[i]} ms`));
    for (const ms of r.recovery) assert.ok(ms !== null && ms < 1200, `recovered after ${ms} ms`);
  }
});

test('a reloaded host is noticed even when its time is only 3 ms off', () => {
  const r = simulate('reload', { seed: 2 });
  assert.equal(r.steps.length, 2);
  for (const ms of r.recovery) assert.ok(ms !== null && ms < 1200, `recovered after ${ms} ms`);
});

test('nothing breaks where nothing was tuned', () => {
  for (const [name, p95] of Object.entries({ loopback: 0.15, phonehost: 0.4, hot: 0.4, awful: 2.5, internet: 3.8 })) {
    const s = measured(name);
    assert.ok(STRESS[name] && s.p95 < p95, `${name} p95 ${s.p95}`);
    assert.equal(s.steps, 0, name);
    assert.ok(s.honest > 0.9, `${name} honest ${s.honest}`);
  }
});

test('told time rises strictly, without gaps, and toLocal is the exact way back', () => {
  let before = null, looks = 0;
  const r = simulate('spikes', { seed: 1, seconds: 120, trace(T, err, clock, l) {
    for (const at of [l - 500, l, l + 300, l + 5000, l + 60_000]) assert.ok(Math.abs(clock.toLocal(clock.toHost(at)) - at) < 2e-3);
    let last = -Infinity;
    for (let at = l - 100; at < l + 100; at += 0.5) {
      const h = clock.toHost(at);
      assert.ok(h > last);
      if (last > 0) assert.ok(Math.abs(h - last - 0.5) < 0.002);
      last = h;
    }
    const h = clock.toHost(l);
    if (before) assert.ok(Math.abs(h - before.h - (l - before.l)) < 0.02, `a jump at ${T} ms`);
    before = { l, h };
    looks++;
  } });
  assert.ok(looks > 5000 && r.steps.length === 0);
  assert.ok(quantile(r.rates, 0.95) < 200);
});

test('answerPing answers pings only', () => {
  assert.equal(answerPing(null, 0), null);
  assert.equal(answerPing(new ArrayBuffer(3), 0), null);
  assert.equal(answerPing(new ArrayBuffer(16), 0), null);
  let ping;
  const clock = new Clock({ send: buf => { ping = buf; } });
  clock.start();
  clock.stop();
  const pong = answerPing(ping, 1234.5);
  assert.equal(new DataView(pong).getUint8(0), 3);
  assert.equal(new DataView(pong).getFloat64(16, true), 1234.5);
  assert.equal(answerPing(pong, 0), null);
});

test('rubbish and foreign messages are ignored, nothing is known before the first pongs', () => {
  const clock = new Clock({ send() {} });
  const bad = new DataView(new ArrayBuffer(32));
  bad.setUint8(0, 3);
  bad.setFloat64(16, NaN, true);
  for (const buf of [null, new ArrayBuffer(0), new ArrayBuffer(40), bad.buffer]) clock.handle(buf, 5);
  assert.equal(clock.ready, false);
  assert.equal(clock.toHost(1000), 1000);
  assert.equal(clock.toLocal(1000), 1000);
  assert.equal(JSON.parse(JSON.stringify(clock.stats)).errorMs, 1000);
});

test('with real timers and real time', async () => {
  let pings = 0;
  const { now } = await import('../../js/time.js');
  const clock = new Clock({ send(buf) {
    pings++;
    setTimeout(() => { const pong = answerPing(buf, now()); setTimeout(() => clock.handle(pong, now()), 2); }, 2);
  } });
  clock.start();
  await new Promise(r => setTimeout(r, 1200));
  assert.ok(clock.ready);
  assert.ok(Math.abs(clock.toHost(now()) - now()) < 1, `off by ${clock.toHost(now()) - now()}`);
  assert.ok(clock.stats.rtt > 1 && clock.stats.rtt < 50);
  clock.stop();
  await new Promise(r => setTimeout(r, 50));
  const sent = pings;
  await new Promise(r => setTimeout(r, 1200));
  assert.equal(pings, sent, 'still pinging after stop');
});

test('the host is its own reference', () => {
  const c = Clock.identity();
  c.start(); c.handle(new ArrayBuffer(32), 1); c.stop();
  assert.equal(c.ready, true);
  assert.equal(c.toHost(12.5), 12.5);
  assert.equal(c.toLocal(12.5), 12.5);
  assert.deepEqual(Object.keys(c.stats), Object.keys(new Clock({ send() {} }).stats));
  assert.equal(c.stats.errorMs, 0);
});
