// Is the room really in sync? The microphone hears it while the music plays: this device knows exactly which sound it
// sends, so it can find in the recording when that sound arrives from each speaker (arrivals.js). Nobody's own numbers are
// needed for that.
//
// checkByEar    everybody keeps playing. It says how many are heard and how far apart, but not who is who, and close
//               behind a loud speaker it cannot always tell a quieter one from a wall.
// whoIsWho      each device falls silent for a moment while the others play on. Gives every device its own time, however
//               close together they are.
// lineUpByEar   the whole thing: finds out who is where, moves the late ones, and listens once more. The normal way of
//               tuning; the chirps (tuning.js) are for when nothing plays.
import { merge, spreadOf } from './arrivals.js';
import { getMic, trimsFrom, TuningError } from './tuning.js';

// reference: the music as this device has it, from before its volume and mute: player.reference (js/audio/player.js). Any
// device with a microphone can ask, whoever's music it is. The source's own node does as well. It and the microphone are recorded in one worklet of `ctx`,
// so there is no clock to guess about.
// micStream: used if given (and left open), otherwise the microphone is opened and released again.
// expect: how many devices should be heard, one that plays the original included. Without it, a wall that is as loud as a
// speaker would be makes the answer unclear.
// onprogress({ step: 'listening'|'thinking', done, total }): done and total in ms.
//
// Resolves to
//   parts      [{ ms, level, confidence }] in order of time, one for each speaker that was heard. ms = from the reference
//              until the sound reaches the microphone, the microphone's own lag included. Only differences mean something. level = how loud it is at the microphone (rms, 1 = full scale).
//              confidence 1 = a speaker, for sure; below 0.5 more likely something else, a wall for example.
//              Fewer than expected: the missing ones play at the same time as one of these, or cannot be heard.
//   spreadMs   from the first to the last of those with confidence 1
//   clear      whether that is the whole truth. If not, `why`:
//              'silent'   nothing is playing          'unheard'  the music is not to be heard in this room
//              'noisy'    too little of it            'repeats'  the music repeats itself, or is one long tone: other times
//              'echo'     something may be a speaker or a wall      would explain what is heard as well
//   noise      how loud everything else is: people, the street, the long echo of the room (rms)
// Rejects like tune(): a TuningError ('mic-denied', 'mic-missing') or the signal's reason.
export async function checkByEar({ ctx, reference, micStream, now, seconds = 4, expect = 0, signal, onprogress = () => {} }) {
  const total = seconds * 1000;
  const sound = await record({
    ctx, reference, micStream, now, seconds, signal,
    onframes: frames => onprogress({ step: 'listening', done: frames / ctx.sampleRate * 1000, total }),
  });
  onprogress({ step: 'thinking', done: total, total });
  return think({ ...sound, rate: ctx.sampleRate, expect }, signal);
}

const TOGETHER = 1500; // ms everybody plays at first, on top of the room's delay
const HOLD = 1700;     // ms each device is silent
const SLOW = 750;      // of them the first ones do not count: the word has to get there (up to 500 ms on a mobile network),
                       // and the sound that is already on its way to the speaker still comes

// check: what checkByEar takes. delay: how long the sound takes from the reference to the microphone, roughly, in ms: little
// with player.reference, the room's delay with the source itself.
// devices: [{ id, mute(bool) }], only those that play right now. mute(true) must silence that device's speaker at once and
// nothing else, mute(false) puts it back. Everybody is put back at the end, whatever happens.
// onprogress also says whose turn it is: { step, id, done, total }. total grows when somebody gets a second turn: whoever was
// not heard for sure, together with one who was, to measure by.
//
// Resolves to
//   parts      [{ id, ms, level, confidence, heard, why }] in the order of `devices`, ms = null when not heard. ms as above.
//              Only a confidence of 1 is an answer; otherwise `why` says what is wrong. 'unheard' = no trace of it: silent,
//              muted by its owner, gone, or out of reach
//   others     [{ ms, level }]: what plays although it belongs to none of them
//   spreadMs, clear, why, noise    as above, and why = 'moving': somebody came, left or changed place while we listened
export async function whoIsWho({ check, devices, delay = 100 }) {
  const stream = check.micStream || await getMic(); // one for both times: a browser may ask again
  try {
    let before = 0;
    return await twice(devices, async list => {
      const answer = await takeTurns({ ...check, micStream: stream }, list, delay, before);
      before += turnsMs(list.length, delay);
      return answer;
    });
  } finally {
    if (!check.micStream) for (const t of stream.getTracks()) t.stop();
  }
}

// take(devices) → what tellApart says when these fall silent in turn. A second turn is for those of whom there was a trace,
// together with one who is certain, to measure by. Music that repeats itself still does so then.
async function twice(devices, take) {
  const first = await take(devices);
  const open = first.parts.filter(p => ['noisy', 'echo', 'moving'].includes(p.why)), sure = first.parts.filter(p => p.confidence === 1);
  if (!open.length) return first;
  const measure = sure.length ? [sure.reduce((a, p) => p.level > a.level ? p : a).id] : [];
  const again = [...measure, ...open.map(p => p.id)];
  return merge(first, await take(devices.filter(d => again.includes(d.id))));
}

const turnsMs = (count, delay) => TOGETHER + delay + count * HOLD + 100;

async function takeTurns({ ctx, reference, micStream, now, signal, onprogress = () => {} }, devices, delay, before) {
  const start = TOGETHER + delay, long = turnsMs(devices.length, delay), total = before + long;
  const turns = [{ id: null, from: 0, to: start }];
  let silent = null, next = 0;
  const say = (device, muted) => { try { Promise.resolve(device.mute(muted)).catch(() => {}); } catch {} }; // out of reach: not heard
  try {
    const sound = await record({
      ctx, reference, micStream, now, seconds: long / 1000, signal,
      onframes: frames => {
        const at = frames / ctx.sampleRate * 1000;
        if (next <= devices.length && at >= start + next * HOLD) {
          if (silent) { say(silent, false); turns.at(-1).to = at; }
          silent = devices[next++] || null;
          if (silent) { say(silent, true); turns.push({ id: silent.id, from: at + SLOW, to: long }); }
        }
        onprogress({ step: 'listening', id: silent?.id ?? null, done: before + at, total });
      },
    });
    if (silent) { say(silent, false); silent = null; }
    onprogress({ step: 'thinking', id: null, done: total, total });
    return await think({ ...sound, rate: ctx.sampleRate, turns }, signal);
  } finally {
    if (silent) say(silent, false);
  }
}

// From what whoIsWho heard to trims. The same rule as after a run with chirps (trimsFrom), with one difference: a chirp
// ignores trims, the music does not. What is heard here is a device's lateness and its trim together. Devices that were
// not heard for sure keep their trim.
export function trimsFromCheck(parts, currentTrims = {}) {
  return trimsFrom(Object.fromEntries(parts.map(({ id, ms, confidence, heard }) => {
    const sure = heard && confidence === 1;
    return [id, { offsetMs: sure ? ms - (currentTrims[id] || 0) : null, confidence, heard: sure }];
  })), currentTrims);
}

// ---- the whole thing ---------------------------------------------------------------------------------------------

const SETTLE = 1000;  // ms until everybody has moved and is heard in the new place
const AGAIN = 3;      // s
const WORTH = 0.5;    // ms: closer than this nobody hears, and nobody is moved for it
const IN_LINE = 1;    // ms: further apart than this afterwards, and it did not work

// devices: [{ id, name, trim, mute(bool), setTrim(ms) }], only those that play right now. The music goes on; one device after
// the other is silent for a moment, never all of them. Takes about 13 s for two devices and 15 for three,
// longer when somebody was not heard for sure and gets a second turn.
// onprogress({ step: 'listening'|'thinking'|'checking', id, done, total }): id = who is silent right now, done and total in ms.
//
// Resolves to
//   changed    whether anybody was moved. If not, and `why` is '', everybody was in line already: the best answer there is
//   spreadMs   how far apart the devices are now, from the first to the last of those heard for sure; null when that could not
//              be heard
//   beforeMs   and how far they were
//   parts      [{ id, ms, level, confidence, heard }] as whoIsWho heard them
//   trims      { [id]: ms }: what is set now
//   why        '' when all is well. Otherwise what is missing (see checkByEar): devices that were not heard for sure keep their
//              trim, and with fewer than two sure ones nothing is changed. 'worse' = it was not better afterwards, so
//              everybody was put back. 'alone' = one device has nobody to be compared with
// Rejects like checkByEar. Nobody stays silent then, and nobody moved.
export async function lineUpByEar({ ctx, reference, micStream, now, devices, signal, onprogress = () => {} }) {
  signal?.throwIfAborted();
  if (devices.length < 2) return conductLineUp({ devices });
  const stream = micStream || await getMic(); // one for all: a browser may ask again, or show that it listens
  const options = { ctx, reference, micStream: stream, now, signal }, last = SETTLE + AGAIN * 1000;
  let before = 0;
  try {
    return await conductLineUp({
      devices,
      async take(list) {
        const answer = await takeTurns({ ...options, onprogress: p => onprogress({ ...p, total: p.total + last }) }, list, 100, before);
        before += turnsMs(list.length, 100);
        return answer;
      },
      async confirm(places) {
        const total = before + last;
        onprogress({ step: 'checking', id: null, done: before, total });
        const sound = await record({
          ...options, seconds: AGAIN, wait: SETTLE / 1000,
          onframes: frames => onprogress({ step: 'checking', id: null, done: before + SETTLE + frames / ctx.sampleRate * 1000, total }),
        });
        onprogress({ step: 'thinking', id: null, done: total, total });
        return think({ ...sound, rate: ctx.sampleRate, devices: places }, signal);
      },
    });
  } finally {
    if (!micStream) for (const t of stream.getTracks()) t.stop();
  }
}

// The decisions in it, without a microphone. take: as in twice(). confirm(places) → what findAgain says about everybody
// playing in the new place, places: [{ id, ms, print }].
export async function conductLineUp({ devices, take, confirm }) {
  const before = Object.fromEntries(devices.map(d => [d.id, d.trim || 0])), now = { ...before };
  if (devices.length < 2) return { changed: false, spreadMs: null, beforeMs: null, parts: [], trims: before, why: 'alone' };
  const set = trims => { for (const d of devices) if (trims[d.id] !== now[d.id]) { d.setTrim(trims[d.id]); now[d.id] = trims[d.id]; } };
  let good = false;
  try {
    const who = await twice(devices, take);
    const parts = who.parts.map(({ print, ...p }) => p), known = who.parts.filter(p => p.confidence === 1);
    const spread = known.length > 1 ? spreadOf(known) : null;
    const same = why => ({ changed: false, spreadMs: spread, beforeMs: spread, parts, trims: before, why });
    if (known.length < 2 || who.why === 'repeats') return same(who.why);
    const trims = Object.fromEntries(Object.entries(trimsFromCheck(who.parts, before)).map(([id, ms]) => [id, Math.round(ms * 10) / 10]));
    if (devices.every(d => Math.abs(trims[d.id] - before[d.id]) < WORTH)) return same(who.why);
    set(trims);
    const after = await confirm(known.map(({ id, ms, print }) => ({ id, ms: ms + trims[id] - before[id], print })));
    if (!after.clear || after.spreadMs > IN_LINE) return same('worse');
    good = true;
    return { changed: true, spreadMs: after.spreadMs, beforeMs: spread, parts, trims, why: who.why };
  } finally {
    if (!good) set(before); // also when somebody pressed Cancel
  }
}

// ---- recording ---------------------------------------------------------------------------------------------------

const loaded = new WeakMap(); // context → promise: a processor can be registered only once per context

// Resolves to { mic, ref }. onframes(count) comes about ten times a second. wait: seconds to let pass first, on the sound's
// own clock: timers sleep in a page that nobody looks at.
export async function record({ ctx, reference, micStream, now, seconds, wait = 0, signal, onframes }) {
  signal?.throwIfAborted();
  const stream = micStream || await getMic();
  const track = stream.getAudioTracks()[0];
  let node = null, input = null, watch = 0, fail = () => {};
  const lost = () => fail(new TuningError('mic-missing', 'The microphone went away.'));
  const cancel = () => fail(signal.reason);
  try {
    signal?.throwIfAborted(); // cancelled while the browser was asking for permission
    if (!loaded.has(ctx)) loaded.set(ctx, ctx.audioWorklet.addModule(new URL('./check-worklet.js', import.meta.url)));
    await loaded.get(ctx).catch(e => { loaded.delete(ctx); throw e; });
    if (ctx.state !== 'running') await ctx.resume();
    signal?.throwIfAborted();
    if (!track || track.readyState === 'ended') throw new TuningError('mic-missing', 'The microphone gives no sound.');
    return await new Promise((resolve, reject) => {
      fail = reject;
      track.addEventListener('ended', lost);
      signal?.addEventListener('abort', cancel);
      input = ctx.createMediaStreamSource(stream);
      node = new AudioWorkletNode(ctx, 'unison-check', { numberOfInputs: 2, processorOptions: { frames: Math.round(seconds * ctx.sampleRate), skip: Math.round(wait * ctx.sampleRate) } });
      let alive = now();
      node.port.onmessage = ({ data: { t, frames, mic, ref } }) => {
        alive = now();
        if (t === 'done') { resolve({ mic, ref }); return; }
        try { onframes(frames); } catch (e) { reject(e); }
      };
      input.connect(node, 0, 0);
      reference.connect(node, 0, 1);
      node.connect(ctx.destination); // silence, but a node that leads nowhere may not run at all
      // The only timer: notices a microphone that is switched off (nothing but zeros) or a context that stopped.
      watch = setInterval(() => {
        if (now() - alive > 4000) reject(new TuningError('mic-missing', 'The microphone gives no sound. Is it switched off?'));
      }, 1000);
    });
  } finally {
    clearInterval(watch);
    track?.removeEventListener('ended', lost);
    signal?.removeEventListener('abort', cancel);
    if (node) {
      node.port.onmessage = null;
      node.port.postMessage(null);
      node.disconnect();
      try { reference.disconnect(node); } catch {} // it may have taken itself apart already
    }
    input?.disconnect();
    if (!micStream) for (const t of stream.getTracks()) t.stop();
  }
}

// ---- working it out ----------------------------------------------------------------------------------------------

function think(job, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(new URL('./check-worker.js', import.meta.url), { type: 'module' });
    const end = (settle, value) => { worker.terminate(); signal?.removeEventListener('abort', cancel); settle(value); };
    const cancel = () => end(reject, signal.reason);
    signal?.addEventListener('abort', cancel);
    worker.onmessage = ({ data }) => data.error ? end(reject, new Error(data.error)) : end(resolve, data.result);
    worker.onerror = e => end(reject, new Error(e.message || 'The check could not be worked out.'));
    worker.postMessage(job, [job.mic.buffer, job.ref.buffer]);
  });
}
