// Is the room really in sync? The microphone hears it while the music plays: this device knows exactly which sound it
// sends, so it can find in the recording when that sound arrives from each speaker (arrivals.js). Nobody's own numbers are
// needed for that.
//
// checkByEar   everybody keeps playing. It says how many are heard and how far apart, but not who is who, and close
//              behind a loud speaker it cannot always tell a quieter one from a wall.
// whoIsWho     each device falls silent for a moment while the others play on. Gives every device its own time, however
//              close together they are. This is the one to line up a room with: trimsFromCheck.
import { getMic, trimsFrom, TuningError } from './tuning.js';

// reference: the node the source hangs on, before any delay. It and the microphone are recorded in one worklet of `ctx`,
// so there is no clock to guess about.
// micStream: used if given (and left open), otherwise the microphone is opened and released again.
// expect: how many devices should be heard, one that plays the original included. Without it, a wall that is as loud as a
// speaker would be makes the answer unclear.
// onprogress({ step: 'listening'|'thinking', done, total }): done and total in ms.
//
// Resolves to
//   parts      [{ ms, level, confidence }] in order of time, one for each speaker that was heard. ms = from the capture until
//              the sound reaches the microphone: the room's delay plus the microphone's own lag, near 0 for a computer
//              that plays the original. level = how loud it is at the microphone (rms, 1 = full scale).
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

const TOGETHER = 1450; // ms everybody plays at first, on top of the room's delay
const HOLD = 1400;     // ms each device is silent
const SLOW = 750;      // of them the first ones do not count: the word has to get there (up to 500 ms on a mobile network),
                       // and the sound that is already on its way to the speaker still comes

// check: what checkByEar takes. delay: the room's delay in ms.
// devices: [{ id, mute(bool) }], only those that play right now. mute(true) must silence that device's speaker at once and
// nothing else, mute(false) puts it back. Everybody is put back at the end, whatever happens.
// onprogress also says whose turn it is: { step, id, done, total }.
//
// Resolves to
//   parts      [{ id, ms, level, confidence, heard }] in the order of `devices`, ms = null when not heard. ms as above
//   others     [{ ms, level }]: what plays although it belongs to nobody, like a computer that plays the original
//   spreadMs, clear, why, noise    as above. 'unheard' also when single devices were not heard
export async function whoIsWho({ check, devices, delay = 350 }) {
  const { ctx, reference, micStream, now, signal, onprogress = () => {} } = check;
  const start = TOGETHER + delay, total = start + devices.length * HOLD + 100;
  const turns = [{ id: null, from: 0, to: start }];
  let silent = null, next = 0;
  const say = (device, muted) => { try { Promise.resolve(device.mute(muted)).catch(() => {}); } catch {} }; // out of reach: not heard
  try {
    const sound = await record({
      ctx, reference, micStream, now, seconds: total / 1000, signal,
      onframes: frames => {
        const at = frames / ctx.sampleRate * 1000;
        if (next <= devices.length && at >= start + next * HOLD) {
          if (silent) { say(silent, false); turns.at(-1).to = at; }
          silent = devices[next++] || null;
          if (silent) { say(silent, true); turns.push({ id: silent.id, from: at + SLOW, to: total }); }
        }
        onprogress({ step: 'listening', id: silent?.id ?? null, done: at, total });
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
// not heard for sure keep their trim. A computer that plays the original has none and does not belong in here.
export function trimsFromCheck(parts, currentTrims = {}) {
  return trimsFrom(Object.fromEntries(parts.map(({ id, ms, confidence, heard }) => {
    const sure = heard && confidence === 1;
    return [id, { offsetMs: sure ? ms - (currentTrims[id] || 0) : null, confidence, heard: sure }];
  })), currentTrims);
}

// ---- recording ---------------------------------------------------------------------------------------------------

const loaded = new WeakMap(); // context → promise: a processor can be registered only once per context

// Resolves to { mic, ref }. onframes(count) comes about ten times a second.
export async function record({ ctx, reference, micStream, now, seconds, signal, onframes }) {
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
      node = new AudioWorkletNode(ctx, 'unison-check', { numberOfInputs: 2, processorOptions: { frames: Math.round(seconds * ctx.sampleRate) } });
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
