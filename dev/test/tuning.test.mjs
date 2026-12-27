import test from 'node:test';
import assert from 'node:assert/strict';
import { CHIRP_MS, bandLevel, chirp, findChirp } from '../../js/sync/chirp.js';
import { Recording, agree, trimsFrom, tune } from '../../js/sync/tuning.js';
import { LEAD, SIM, SPEAKERS, SimRoom, convolve, makeRoom, mixAt, random, rms } from './tuning-room.mjs';

const speakers = Object.values(SPEAKERS);
const quiet = { rt60: 0.4 };

// Six devices at different distances, some behind an unreported Bluetooth delay, some with a reflection louder than
// their direct sound, all with their own wrong clock; every other room is recorded at 44.1 kHz.
async function livingRoom(seed, noise, noiseRms) {
  const rnd = random(seed);
  const devices = Array.from({ length: 6 }, (_, i) => ({
    id: 'd' + i, lateMs: rnd() < 0.3 ? rnd.range(100, 400) : rnd.range(-50, 60), gain: 10 ** (-rnd.range(0, 16) / 20),
    speaker: speakers[Math.floor(rnd() * speakers.length)], ppm: rnd.range(-80, 80),
    room: { rt60: rnd.range(0.25, 0.7), loud: rnd() < 0.4 ? rnd.range(1.1, 2.5) : 0, tail: rnd.range(0.1, 0.7) },
  }));
  const sim = new SimRoom({ rnd, devices, noise, noiseRms, micRate: seed % 2 ? 44100 : 48000, micPpm: rnd.range(-80, 80) });
  const results = await sim.run().catch(e => { if (e.code !== 'too-noisy') throw e; return null; });
  const truth = sim.truth();
  const off = devices.filter(d => results?.[d.id].heard).map(d => results[d.id].offsetMs - truth[d.id]);
  // The microphone's own delay is in all of them.
  const own = off.toSorted((a, b) => a - b)[off.length >> 1];
  return { errors: off.map(o => Math.abs(o - own)), missed: 6 - off.length, seconds: sim.seconds };
}

async function scene(t, name, noise, noiseRms, runs = 5) {
  const errors = [], seconds = []; let missed = 0;
  for (let i = 0; i < runs; i++) {
    const r = await livingRoom(100 + i, noise, noiseRms);
    errors.push(...r.errors); missed += r.missed; seconds.push(r.seconds);
  }
  errors.sort((a, b) => a - b);
  const at = q => errors.length ? errors[Math.min(errors.length - 1, Math.floor(errors.length * q))] : 0;
  const wrong = errors.filter(e => e > 1).length;
  t.diagnostic(`${name}: ${runs * 6} devices, median ${at(0.5).toFixed(3)} ms, p95 ${at(0.95).toFixed(3)}, worst ${at(1).toFixed(3)}, `
    + `wrong ${wrong}, not heard ${missed}, longest run ${Math.max(...seconds).toFixed(1)} s`);
  return { worst: at(1), wrong, missed, seconds: Math.max(...seconds) };
}

// For comparison: at the microphone the chirps are between 0.04 and 0.25 loud (rms).
test('normal rooms: everybody heard, under 0.5 ms, under 15 s', async t => {
  for (const [name, noise, level] of [
    ['quiet', 'pink', 0.001], ['fan and street', 'pink', 0.03], ['somebody talking', 'speech', 0.05], ['music next door', 'music', 0.05],
  ]) {
    const r = await scene(t, name, noise, level);
    assert.equal(r.missed, 0, name);
    assert.ok(r.worst < 0.5, `${name}: worst ${r.worst}`);
    assert.ok(r.seconds < 15, `${name}: ${r.seconds} s`);
  }
});

test('loud rooms: perhaps not heard, but never a wrong answer', async t => {
  for (const [name, noise, level] of [
    ['a party of people', 'speech', 0.3], ['shouting at the microphone', 'speech', 0.9], ['music as loud as it gets', 'music', 0.6],
    ['a vacuum cleaner', 'pink', 0.3], ['two of them', 'pink', 0.9],
  ]) {
    const r = await scene(t, name, noise, level);
    assert.equal(r.wrong, 0, name);
  }
});

test('the sweep: short, soft ends, nothing small speakers cannot play', () => {
  for (const rate of [44100, 48000]) for (const kind of ['up', 'down']) {
    const c = chirp(kind, rate);
    assert.equal(c.length, Math.round(CHIRP_MS * rate / 1000));
    assert.ok(Math.max(...c) <= 0.5 && Math.abs(c[0]) < 1e-3 && Math.abs(c.at(-1)) < 1e-3);
    assert.ok(bandLevel(c, rate) > 0.99 * rms(c), 'outside 1 to 8 kHz');
  }
});

test('finds a start between two samples, at both rates', () => {
  for (const rate of [44100, 48000]) for (const kind of ['up', 'down']) for (const at of [4000, 4000.25, 4000.5, 20000.8]) {
    const x = new Float64Array(rate);
    mixAt(x, chirp(kind), SIM, rate, at);
    const hit = findChirp(x, rate, kind);
    assert.ok(Math.abs(hit.at - at) < 0.05, `${kind} at ${rate}: ${hit.at} instead of ${at}`);
    assert.equal(findChirp(x, rate, kind === 'up' ? 'down' : 'up'), null, 'the other sweep must not be taken for it');
  }
});

test('a reflection up to five times as loud does not win against the direct way', () => {
  const rnd = random(3);
  for (let i = 0; i < 12; i++) {
    const x = Float64Array.from({ length: SIM }, () => rnd.gauss() * 1e-4);
    const wet = convolve(speakers[i % 4](chirp('up')), makeRoom(rnd, { rt60: 0.4, loud: 1.2 + i / 3 }));
    mixAt(x, wet, SIM, SIM, 9000 - LEAD, 0.3);
    const late = (findChirp(x, SIM, 'up').at - 9000) / 48;
    assert.ok(Math.abs(late) < 0.2, `loud ${(1.2 + i / 3).toFixed(1)}: ${late.toFixed(2)} ms`);
  }
});

const pair = (extra = {}) => [
  { id: 'a', lateMs: 0, speaker: SPEAKERS.laptop, room: quiet, gain: 0.5 },
  { id: 'b', lateMs: 30, speaker: SPEAKERS.phone, room: quiet, gain: 0.3, ...extra },
  { id: 'c', lateMs: -20, speaker: SPEAKERS.phone, room: quiet, gain: 0.3 },
];
const apart = (r, x, y) => r[x].offsetMs - r[y].offsetMs;

test('somebody who misses a turn gets a second try; somebody who never sounds is reported as not heard', async () => {
  let sim = new SimRoom({ rnd: random(1), devices: pair({ mute: turn => turn === 0 }) });
  let r = await sim.run();
  assert.equal(sim.turns.length, 8);
  assert.ok(Math.abs(apart(r, 'b', 'a') - 30) < 0.5);

  sim = new SimRoom({ rnd: random(2), devices: pair({ mute: () => true }) });
  r = await sim.run();
  assert.deepEqual(r.b, { offsetMs: null, confidence: 0, heard: false });
  assert.ok(Math.abs(apart(r, 'a', 'c') - 20) < 0.5);

  // Heard, but only ever once: that is no agreement.
  r = await new SimRoom({ rnd: random(3), devices: pair({ mute: turn => turn !== 1 }) }).run();
  assert.equal(r.b.heard, false);
});

// A computer that plays the original is left out of the run. Its music goes on, and there is one phone on a mobile network.
test('one phone alone, told late: a missed turn in a room that is not loud is not "too noisy"', async () => {
  const phone = { id: 'p', lateMs: 25, speaker: SPEAKERS.phone, room: quiet, gain: 0.35 };
  for (const [noise, noiseRms] of [['pink', 0.002], ['music', 0.05]]) {
    const sim = new SimRoom({ rnd: random(21), noise, noiseRms, devices: [{ ...phone, mute: turn => turn === 0 }] });
    const r = await sim.run();
    assert.ok(r.p.heard && Math.abs(r.p.offsetMs - 25 - 23) < 0.5, `${noise}: ${JSON.stringify(r)}`);
  }
});

test('a device later than its slot is not mistaken for the next one, and is found in the second try', async () => {
  for (const lateMs of [800, 700, 1480]) {
    const r = await new SimRoom({ rnd: random(4), devices: pair({ lateMs }) }).run();
    assert.ok(Math.abs(apart(r, 'a', 'c') - 20) < 0.5, `the others with ${lateMs}`);
    if (lateMs < 850) assert.ok(Math.abs(apart(r, 'b', 'a') - lateMs) < 0.5, `itself with ${lateMs}`);
    else assert.equal(r.b.heard, false);
  }
});

test('in a very quiet room a neighbour is not taken for a silent device, nor distortion for a late one', () => {
  const rnd = random(20);
  const room = 48000 / 1000;
  for (let i = 0; i < 24; i++) {
    const kind = i % 2 ? 'down' : 'up', other = i % 2 ? 'up' : 'down';
    const listen = (what, atMs) => {
      const x = Float64Array.from({ length: 1050 * room }, () => rnd.gauss() * 1e-4);
      mixAt(x, convolve(speakers[i % 4](chirp(what)), makeRoom(rnd, quiet)), SIM, SIM, atMs * room - LEAD);
      return findChirp(x, SIM, kind, { from: 50 * room, to: 800 * room });
    };
    assert.equal(listen(other, rnd.range(750, 900)), null, 'the neighbour');
    assert.equal(listen(kind, rnd.range(810, 890)), null, 'distortion');
    assert.ok(listen(kind, 700), 'the sweep itself');
  }
});

test('nobody sounds: honest in a quiet room, too noisy in a loud one', async () => {
  const silent = pair().map(d => ({ ...d, mute: () => true }));
  const r = await new SimRoom({ rnd: random(5), devices: silent }).run();
  assert.ok(Object.values(r).every(x => !x.heard));
  await assert.rejects(new SimRoom({ rnd: random(6), devices: silent, noise: 'music', noiseRms: 0.2 }).run(), { code: 'too-noisy' });
});

test('something that repeats exactly with the slots is not an answer', async () => {
  const silent = pair().map(d => ({ ...d, mute: () => true }));
  for (const every of [750, 375, 250]) {
    const sim = new SimRoom({ rnd: random(7), devices: silent });
    for (let at = 100; at < 29000; at += every) for (let i = 0; i < 1500; i++) sim.air[Math.round(at * 48) + i] += 0.5 * sim.rnd.gauss() * Math.exp(-i / 200);
    const r = await sim.run().catch(e => ({ code: e.code }));
    assert.ok(r.code === 'too-noisy' || Object.values(r).every(x => !x.heard), JSON.stringify(r));
  }
});

test('progress and cancel', async () => {
  const steps = [];
  const sim = new SimRoom({ rnd: random(8), devices: pair() });
  await sim.run({ onprogress: p => steps.push(p) });
  assert.deepEqual(steps.map(s => s.id), ['a', 'b', 'c', 'c', 'b', 'a']);
  assert.ok(steps.every((s, i) => s.step === 'playing' && s.total === 6 && s.done === i));

  const more = [];
  await new SimRoom({ rnd: random(12), devices: pair({ mute: turn => turn === 0 }) }).run({ onprogress: p => more.push(p) });
  assert.deepEqual(more.slice(-2), [{ step: 'playing', id: 'b', done: 6, total: 8 }, { step: 'playing', id: 'b', done: 7, total: 8 }]);

  const abort = new AbortController();
  const cancelled = new SimRoom({ rnd: random(9), devices: pair() });
  await assert.rejects(cancelled.run({ signal: abort.signal, onprogress: p => { if (p.id === 'b') abort.abort(); } }), { name: 'AbortError' });
  // Only what was already on its way when Cancel was pressed.
  assert.ok(cancelled.turns.length <= 3, `${cancelled.turns.length} chirps`);
  assert.equal(cancelled.onblock, null);

  await assert.rejects(tune({ devices: pair(), signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(await tune({ devices: [] }), {});
});

test('a page that was stuck gives nobody a time that has passed', async () => {
  const sim = new SimRoom({ rnd: random(10), devices: pair() });
  const seen = [];
  for (const d of sim.devices) { const play = d.play; d.play = (s, at) => { seen.push(at - sim.now()); play(s, at); }; }
  // Blocks 90 to 180 (two seconds) all arrive at once.
  const add = sim.recording.add.bind(sim.recording);
  let n = 0;
  sim.recording.add = (s, f, at) => { n++; if (n > 90 && n < 180) sim.t = at = sim.t0 + 180 * 1024 / 48 + 25; add(s, f, at); };
  const r = await sim.run();
  assert.ok(Math.min(...seen) >= 390, `told only ${Math.min(...seen)} ms before`);
  assert.ok(Math.abs(apart(r, 'b', 'a') - 30) < 0.5 && Math.abs(apart(r, 'a', 'c') - 20) < 0.5, JSON.stringify(r));
});

test('two answers have to agree', () => {
  const at = (...ms) => agree(ms.map(v => ({ ms: v, snr: 30 })));
  assert.equal(at().heard, false);
  assert.equal(at(5).heard, false);
  assert.equal(at(5, 9).heard, false);
  assert.ok(Math.abs(at(5, 5.4).offsetMs - 5.2) < 1e-9);
  assert.ok(Math.abs(at(80, 5, 5.2).offsetMs - 5.1) < 1e-9);
  assert.ok(Math.abs(at(9, 5, 5.2, 5.1).offsetMs - 5.1) < 1e-9);
  assert.equal(at(9, 5, 9.1, 5.1).heard, false, 'two against two');
  assert.ok(at(5, 5).confidence > at(5, 5.9).confidence && at(5, 5).confidence > at(5, 5, 80).confidence);
});

test('trims line everybody up with the earliest', () => {
  const heard = offsetMs => ({ offsetMs, confidence: 1, heard: true });
  const lost = { offsetMs: null, confidence: 0, heard: false };
  const close = (got, want) => { for (const id in want) assert.ok(Math.abs(got[id] - want[id]) < 1e-9, `${id}: ${got[id]}`); };

  close(trimsFrom({ a: heard(20), b: heard(207), c: heard(21) }), { a: 0, b: -187, c: -1 });
  // Chirps ignore trims: the same room gives the same trims again, whatever they were.
  close(trimsFrom({ a: heard(20), b: heard(207), c: heard(21) }, { a: 5, b: -187, c: 90 }), { a: 0, b: -187, c: -1 });
  // Never tuned, one not heard.
  close(trimsFrom({ a: heard(20), b: heard(207), c: lost }, { a: 0, b: 0, c: 0 }), { a: 0, b: -187, c: 0 });
  // Tuned before, and the earliest is not heard this time: the others stay in line with it.
  close(trimsFrom({ a: lost, b: heard(207), c: heard(21) }, { a: 0, b: -187, c: -1 }), { a: 0, b: -187, c: -1 });
  close(trimsFrom({ a: lost, b: lost }, { a: 3, b: -4 }), { a: 3, b: -4 });
  // Alone: nothing to compare with, so nothing changes.
  close(trimsFrom({ b: heard(207) }, { b: -16.3 }), { b: -16.3 });
});

test('the recording keeps its time when messages are held up and clocks drift', () => {
  const rnd = random(11);
  for (const ppm of [-100, 0, 100]) {
    const rec = new Recording(48000);
    const real = f => 5000 + f / 48 * (1 + ppm * 1e-6);
    for (let f = 1024; f < 48000 * 12; f += 1024) rec.add(new Float32Array(1024), f, real(f) + 2 + (rnd() < 0.5 ? rnd() * 12 : rnd() * 0.1));
    for (const f of [60000, 200000, 400000]) assert.ok(Math.abs(rec.msAt(f) - real(f) - 2) < 0.15, `${ppm} ppm at ${f}: ${rec.msAt(f) - real(f) - 2}`);
  }
});

test('the worklet leaves out gaps the browser made, and keeps real silence', async () => {
  const sent = [];
  let Mic;
  globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage: m => sent.push(...m.samples) }; } };
  globalThis.registerProcessor = (_, c) => { Mic = c; };
  await import('../../js/sync/tuning-worklet.js');
  const feed = plan => {
    sent.length = 0;
    const mic = new Mic();
    let v = 0;
    globalThis.currentFrame = 0;
    for (const [what, quanta] of plan) for (let q = 0; q < quanta; q++) {
      mic.process([[Float32Array.from({ length: 128 }, () => what === 'sound' ? ++v : 0)]]);
      globalThis.currentFrame += 128;
    }
    return [...sent];
  };
  const whole = feed([['zero', 5], ['sound', 64]]);
  assert.equal(whole.length, 8192);
  assert.deepEqual(whole.slice(0, 3), [1, 2, 3], 'nothing before the first sound');
  assert.deepEqual(feed([['sound', 20], ['zero', 1], ['sound', 30], ['zero', 4], ['sound', 14]]), whole, 'gaps are left out');
  const silence = feed([['sound', 8], ['zero', 40], ['sound', 16]]);
  assert.equal(silence.length, 8192);
  assert.equal(silence[8 * 128], 0);
  assert.equal(silence[48 * 128], 8 * 128 + 1, 'silence keeps its length');
});
