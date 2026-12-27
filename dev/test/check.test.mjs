import test from 'node:test';
import assert from 'node:assert/strict';
import { closeGaps, findAgain, listen, merge, tellApart } from '../../js/sync/arrivals.js';
import { conductLineUp, trimsFromCheck } from '../../js/sync/check.js';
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
function takeTurns({ seed, sound, devices, extra = [], left = null, word = rnd => rnd.range(60, 650) }) {
  const rnd = random(seed), BASE = 1600, HOLD = 1700;
  const turns = [{ id: null, from: 0, to: BASE }];
  const speakers = devices.map(({ id, ...s }, i) => {
    const told = BASE + i * HOLD, off = told + word(rnd), back = told + HOLD + word(rnd);
    turns.push({ id, from: told + 750, to: told + HOLD });
    const end = left?.id === id ? left.at : Infinity;
    return { ...s, on: t => (t < off || t > back) && t < end ? 1 : 0 };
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
  assert.deepEqual(r.parts[1], { id: 'b', ms: null, level: 0, confidence: 0, heard: false, why: 'unheard' });
  assert.equal(r.clear, false);
  assert.equal(r.why, 'unheard');
});

test('who is who: already in line is a clear answer, and a small number', t => {
  const speakers = [SPEAKERS.laptop, SPEAKERS.phone, SPEAKERS.bluetooth];
  const listenOnce = seed => takeTurns({ seed, sound: SOUNDS.beat, devices: speakers.map((speaker, i) => ({ id: 'd' + i, ms: 60 + 0.2 * i, gain: 0.5, speaker, room, walls: 30 + i })) });
  const r = merge(listenOnce(8), listenOnce(9));
  t.diagnostic(r.parts.map(p => `${p.id} ${p.ms?.toFixed(2)} (${p.confidence.toFixed(2)})`).join(', '));
  assert.ok(r.clear && r.spreadMs < 0.8, JSON.stringify({ why: r.why, spreadMs: r.spreadMs }));
});

test('who is who with four: one muted by its owner, one that leaves in the middle', t => {
  const four = [[60, SPEAKERS.laptop], [66, SPEAKERS.phone], [90, SPEAKERS.phone], [140, SPEAKERS.bluetooth]];
  for (const left of [900, 3400, 5200, 7000]) {
    const r = takeTurns({ seed: 12, sound: SOUNDS.beat, left: { id: 'd2', at: left }, devices: four.map(([ms, speaker], i) => ({ id: 'd' + i, ms, gain: i === 1 ? 0 : 0.5, speaker, room })) });
    t.diagnostic(`left at ${left} ms: ${r.why}, ` + r.parts.map(p => `${p.id} ${p.ms?.toFixed(2)} (${p.confidence.toFixed(2)})`).join(', '));
    assert.equal(r.clear, false);
    for (const [i, p] of r.parts.entries()) if (p.confidence === 1) assert.ok(near(p.ms, four[i][0], 1), `left at ${left}: ${p.id} at ${p.ms}`);
    assert.ok(r.parts[1].confidence < 1, 'the muted one');
  }
});

test('two answers: a certain one counts, two weak ones that agree count, a wall does not become a speaker', () => {
  const part = (id, ms, why = '', maybe = ms) => ({ id, ms, why, maybe, heard: true, confidence: why ? 0.5 : 1, level: 0.1 });
  const ask = (a, b) => merge({ parts: a, others: [], clear: false }, { parts: b });
  // The second time the microphone is 8 ms later.
  let r = ask([part('a', 50), part('b', 61, 'noisy'), part('c', 80, 'noisy')], [part('a', 58), part('b', 69.2, 'noisy'), part('c', 97, 'noisy')]);
  assert.deepEqual(r.parts.map(p => p.confidence), [1, 1, 0.5]);
  assert.ok(near(r.parts[1].ms, 61.1, 0.01) && !r.clear && r.why === 'noisy');
  r = ask([part('a', 50), part('b', 61, 'echo', 50.5)], [part('a', 58), part('b', 69, 'echo', 58.4)]);
  assert.ok(r.clear && near(r.parts[1].ms, 50.45, 0.01), JSON.stringify(r.parts[1]));
  r = ask([part('a', 50), part('b', 61, 'noisy')], [part('a', 58), part('b', 58.3)]);
  assert.ok(r.clear && near(r.spreadMs, 0.3, 0.01));
  // Nothing to measure by: the two are not mixed.
  r = ask([part('a', 50, 'noisy'), part('b', 61)], [part('a', 90), part('b', 75, 'noisy')]);
  assert.deepEqual(r.parts.map(p => p.ms), [50, 61]);
  // Certain both times, but not in the same place.
  r = ask([part('a', 50), part('b', 61), part('c', 70, 'noisy')], [part('a', 58), part('b', 72), part('c', 78)]);
  assert.equal(r.parts[1].why, 'moving');
});

test('found again without silencing anybody, whatever the microphone\'s lag is now', t => {
  const speakers = [SPEAKERS.laptop, SPEAKERS.phone].map((speaker, i) => ({ id: 'd' + i, ms: 60 + 9 * i, gain: 0.5, speaker, room, walls: 70 + i }));
  const who = merge(takeTurns({ seed: 14, sound: SOUNDS.beat, devices: speakers }), takeTurns({ seed: 16, sound: SOUNDS.beat, devices: speakers }));
  assert.ok(who.clear, who.why);
  for (const [lag, off] of [[-7, 0], [12, 0.4], [5, 2.5]]) {
    // Moved into line, and the second one missed it by `off`.
    const now = speakers.map((s, i) => ({ ...s, ms: 60 + lag + i * off }));
    const r = findAgain({ ...playRoom({ rnd: random(15), sound: SOUNDS.beat, speakers: now, seconds: 3 }), devices: who.parts.map(p => ({ id: p.id, ms: 60, print: p.print })) });
    t.diagnostic(`truly ${off} ms apart, told ${r.spreadMs.toFixed(3)}`);
    assert.ok(r.clear && near(r.spreadMs, off, 0.3), JSON.stringify(r));
  }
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

// The decisions of lineUpByEar. What is heard is made up here.
test('lining up: who is moved, who is not, and when everybody is put back', async () => {
  const part = (id, ms, why = '') => ({ id, ms: why === 'unheard' ? null : ms, heard: why !== 'unheard', confidence: why ? 0.3 : 1, why, maybe: why === 'echo' ? null : ms, level: 0.1, print: new Float32Array(4) });
  const verdict = parts => ({ parts, others: [], why: parts.find(p => p.why)?.why || '', clear: parts.every(p => !p.why) });
  const room = async (heard, { trims = {}, confirm = async () => ({ clear: true, spreadMs: 0.1 }), again = heard } = {}) => {
    const set = [], asked = [];
    let turn = 0, places = null;
    const devices = heard.map(p => ({ id: p.id, trim: trims[p.id] || 0, setTrim: ms => set.push([p.id, ms]) }));
    const r = await conductLineUp({
      devices,
      take: async list => { asked.push(list.map(d => d.id).join('')); return verdict((turn++ ? again : heard).filter(p => list.some(d => d.id === p.id))); },
      confirm: async p => { places = p; return confirm(p); },
    });
    return { r, set, asked, places };
  };

  let { r, set, asked, places } = await room([part('a', 50), part('b', 71.3), part('c', 190)], { trims: { b: -16.3 } });
  assert.deepEqual(set, [['b', -37.6], ['c', -140]]);
  assert.deepEqual([r.changed, r.why, r.spreadMs, r.beforeMs, r.trims], [true, '', 0.1, 140, { a: 0, b: -37.6, c: -140 }]);
  assert.ok(places.every(p => near(p.ms, 50, 1e-9)) && !('print' in r.parts[0]));

  // In line already: a full success, and nobody is touched or asked twice.
  ({ r, set, asked } = await room([part('a', 50), part('b', 50.3)]));
  assert.deepEqual([r.changed, r.why, set, asked], [false, '', [], ['ab']]);
  assert.ok(near(r.spreadMs, 0.3, 1e-9));

  // The last look does not agree, or does not hear enough: back to where they were.
  for (const answer of [{ clear: false, spreadMs: 0.1 }, { clear: true, spreadMs: 1.2 }]) {
    ({ r, set } = await room([part('a', 50), part('b', 60)], { trims: { b: -5 }, confirm: async () => answer }));
    assert.deepEqual([r.changed, r.why, r.trims.b, set], [false, 'worse', -5, [['b', -15], ['b', -5]]]);
  }
  // So too when it is cancelled just then.
  const moved = [];
  await assert.rejects(conductLineUp({
    devices: [{ id: 'a', trim: 0, setTrim: ms => moved.push(ms) }, { id: 'b', trim: 3, setTrim: ms => moved.push(ms) }],
    take: async () => verdict([part('a', 50), part('b', 60)]), confirm: async () => { throw new DOMException('stop', 'AbortError'); },
  }), { name: 'AbortError' });
  assert.deepEqual(moved, [-7, 3]);

  // Not sure: a second turn for that one, together with one who is certain. Still not sure: it stays, the others are lined up.
  ({ r, set, asked } = await room([part('a', 50), part('b', 60), part('c', 99, 'echo'), part('d', 0, 'unheard')]));
  assert.deepEqual([asked, set, r.why], [['abcd', 'ac'], [['b', -10]], 'echo']);
  // Only one is certain, or the music repeats itself: nothing.
  ({ r, set } = await room([part('a', 50), part('b', 60, 'noisy')], { again: [part('a', 50), part('b', 75, 'noisy')] }));
  assert.deepEqual([r.changed, set, r.why, r.spreadMs], [false, [], 'noisy', null]);
  ({ r, set } = await room([part('a', 50, 'repeats'), part('b', 60, 'repeats')]));
  assert.deepEqual([r.changed, set, r.why], [false, [], 'repeats']);
  ({ r } = await room([part('a', 50)]));
  assert.equal(r.why, 'alone');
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
