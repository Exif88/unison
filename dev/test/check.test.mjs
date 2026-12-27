import test from 'node:test';
import assert from 'node:assert/strict';
import { closeGaps, listen, tellApart } from '../../js/sync/arrivals.js';
import { trimsFromCheck } from '../../js/sync/check.js';
import { SOUNDS, SPEAKERS, playRoom, random, speakersAt } from './check-room.mjs';

const near = (a, b, d) => Math.abs(a - b) < d;
const sureOf = r => r.parts.filter(p => p.confidence === 1).map(p => p.ms);

// Rooms with the given speakers. A wrong answer is a sure speaker where there is none, or "clear" with somebody missing.
function scene(t, name, { sound, times, runs, ...more }) {
  let wrong = 0, clear = 0, heard = 0, all = 0;
  const errors = [];
  for (let seed = 1; seed <= runs; seed++) {
    const rnd = random(seed * 31 + times.length);
    const r = listen({ ...playRoom({ rnd, sound, speakers: speakersAt(rnd, times, { spread: 6 }), ppm: rnd.range(-80, 80), ...more }), expect: times.length });
    const sure = sureOf(r);
    const missing = times.filter(ms => !sure.some(v => near(v, ms, 1.2)));
    errors.push(...sure.map(v => Math.min(...times.map(ms => Math.abs(ms - v)))));
    if (sure.some(v => !times.some(ms => near(v, ms, 1))) || r.clear && missing.length) wrong++;
    if (r.clear) clear++;
    heard += times.length - missing.length; all += times.length;
  }
  errors.sort((a, b) => a - b);
  t.diagnostic(`${name}: ${heard} of ${all} speakers, clear ${clear} of ${runs}, wrong ${wrong}, error median ${(errors[errors.length >> 1] ?? NaN).toFixed(3)} ms, worst ${(errors.at(-1) ?? NaN).toFixed(3)}`);
  return { wrong, clear, heard, all, worst: errors.at(-1) ?? 0 };
}

test('one and two speakers, 80 ppm between the clocks: right to 0.3 ms', t => {
  for (const [name, sound] of [['the beat', SOUNDS.beat], ['a band', SOUNDS.band]]) {
    for (const times of [[350], [30, 380]]) {
      const r = scene(t, `${name}, ${times.length}`, { sound, times, runs: 5 });
      assert.equal(r.wrong, 0, name);
      assert.ok(r.heard >= r.all * 0.8, `${name}: only ${r.heard} of ${r.all}`);
      assert.ok(r.worst < 0.3, `${name}: ${r.worst} ms`);
    }
  }
});

test('nothing playing, nothing heard, one long tone, a machine that repeats to the sample: never clear', () => {
  const rnd = random(4), two = () => speakersAt(rnd, [200, 550]);
  const ask = (sound, speakers, more) => listen(playRoom({ rnd, sound, speakers, ...more }));
  assert.equal(ask(SOUNDS.silence, two()).why, 'silent');
  for (const [name, r] of [
    ['nobody', ask(SOUNDS.band, [], { noise: 'pink', noiseRms: 0.03 })],
    ['other music', ask(SOUNDS.band, [], { noise: 'music', noiseRms: 0.05 })],
    ['tone', ask(SOUNDS.tone, two())], ['machine', ask(SOUNDS.machine, two())],
  ]) {
    assert.equal(r.clear, false, name);
    assert.ok(r.why, name);
    if (name !== 'machine') assert.deepEqual(sureOf(r), [], name);
  }
});

// Devices in one room, one after the other silent for a moment. `word`: how long the message takes, in ms.
function takeTurns({ seed, sound, devices, extra = [], word = rnd => rnd.range(60, 650) }) {
  const rnd = random(seed), BASE = 1800, HOLD = 1400;
  const turns = [{ id: null, from: 0, to: BASE }];
  const speakers = devices.map(({ id, ...s }, i) => {
    const told = BASE + i * HOLD, off = told + word(rnd), back = told + HOLD + word(rnd);
    turns.push({ id, from: told + 750, to: told + HOLD });
    return { ...s, on: t => t < off || t > back ? 1 : 0 };
  });
  return tellApart({ ...playRoom({ rnd, sound, speakers: [...speakers, ...extra], ppm: 50, seconds: (BASE + devices.length * HOLD + 100) / 1000 }), turns });
}
const room = { rt60: 0.4, tail: 0.3 };

test('who is who: every device gets its own time, also 5 ms apart and with an original playing', t => {
  const devices = [
    { id: 'mac', ms: 250, gain: 0.6, speaker: SPEAKERS.laptop, room }, { id: 'phone', ms: 255, gain: 0.35, speaker: SPEAKERS.phone, room },
    { id: 'box', ms: 420, gain: 0.5, speaker: SPEAKERS.bluetooth, room },
  ];
  const r = takeTurns({ seed: 3, sound: SOUNDS.beat, devices, extra: [{ ms: 40, gain: 0.5, speaker: SPEAKERS.laptop, room }] });
  t.diagnostic(r.parts.map(p => `${p.id} ${p.ms?.toFixed(2)} (${p.confidence.toFixed(2)})`).join(', ') + ', others ' + r.others.map(p => p.ms.toFixed(2)));
  devices.forEach((d, i) => assert.ok(near(r.parts[i].ms, d.ms, 0.5), `${d.id}: ${r.parts[i].ms}`));
  assert.ok(r.others.some(p => near(p.ms, 40, 0.5)), 'the original');
  assert.ok(near(r.spreadMs, 170, 0.7));
});

test('who is who: somebody who does not sound is not heard, the other one is', () => {
  const r = takeTurns({ seed: 5, sound: SOUNDS.band, devices: [
    { id: 'a', ms: 300, gain: 0.5, speaker: SPEAKERS.laptop, room }, { id: 'b', ms: 340, gain: 0, speaker: SPEAKERS.phone, room },
  ] });
  assert.ok(r.parts[0].heard && near(r.parts[0].ms, 300, 0.5), JSON.stringify(r.parts[0]));
  assert.deepEqual(r.parts[1], { id: 'b', ms: null, level: 0, confidence: 0, heard: false });
  assert.equal(r.clear, false);
  assert.equal(r.why, 'unheard');
});

test('trims from the music: heard with the trim in it, lined up with the earliest', () => {
  const part = (id, ms, confidence = 1) => ({ id, ms, confidence, heard: ms !== null, level: 0.1 });
  const close = (got, want) => { for (const id in want) assert.ok(near(got[id], want[id], 1e-9), `${id}: ${got[id]}`); };
  close(trimsFromCheck([part('a', 250), part('b', 255.5)], { a: 0, b: 0 }), { a: 0, b: -5.5 });
  // Once they are in line, nothing changes any more.
  close(trimsFromCheck([part('a', 250), part('b', 250)], { a: 0, b: -5.5 }), { a: 0, b: -5.5 });
  // Drifted away again by 2 ms.
  close(trimsFromCheck([part('a', 250), part('b', 252)], { a: 0, b: -5.5 }), { a: 0, b: -7.5 });
  // Not heard, or not for sure: keeps its trim, and the others line up where the group already is.
  close(trimsFromCheck([part('a', null, 0), part('b', 250), part('c', 253)], { a: 0, b: -5.5, c: -1 }), { a: 0, b: -5.5, c: -4 });
  close(trimsFromCheck([part('a', 250), part('b', 900, 0.3)], { a: 0, b: -5.5 }), { a: 0, b: -5.5 });
});

test('gaps the browser made are closed; real silence and holes in both recordings stay', () => {
  const sound = Float32Array.from({ length: 128 * 40 }, (_, i) => i + 1), ref = new Float32Array(128 * 40).fill(0.1);
  const late = new Float32Array(sound.length); // 3 blocks of zeros after block 10, everything after them later
  late.set(sound.subarray(0, 1280)); late.set(sound.subarray(1280, sound.length - 384), 1280 + 384);
  const closed = closeGaps(late, ref);
  assert.deepEqual(closed.subarray(0, sound.length - 384), sound.subarray(0, sound.length - 384));
  assert.equal(closed.length, sound.length);
  const hole = sound.slice().fill(0, 1280, 1408), holed = ref.slice().fill(0, 1280, 1408);
  assert.deepEqual(closeGaps(hole, holed), hole);
  const quiet = sound.slice().fill(0, 1280, 1280 + 128 * 20);
  assert.deepEqual(closeGaps(quiet, ref), quiet);
});

test('the worklet keeps microphone and music side by side and waits for the first sound', async () => {
  const sent = [];
  let Check;
  globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage: m => sent.push(m) }; } };
  globalThis.registerProcessor = (_, c) => { Check = c; };
  globalThis.sampleRate = 48000;
  await import('../../js/sync/check-worklet.js');
  const node = new Check({ processorOptions: { frames: 6000 } });
  const block = v => Float32Array.from({ length: 128 }, (_, i) => v + i);
  assert.equal(node.process([[new Float32Array(128)], [block(9e5), block(9e5)]]), true);
  let n = 0;
  while (node.process([[block(1 + n * 128)], n === 3 ? [] : [block(1 + n * 128), block(3 + n * 128)]])) n++;
  assert.equal(sent.filter(m => m.t === 'at').length, 1);
  const { mic, ref } = sent.at(-1);
  assert.equal(mic.length, 6000);
  assert.deepEqual([mic[0], mic[5999], ref[0], ref[5999]], [1, 6000, 2, 6001], 'left and right are mixed');
  assert.equal(ref[3 * 128 + 5], 0, 'the music may be missing for a moment');
});
