// The microphone lines everybody up: each device chirps in turn, the recording says how late it really was.
//
// The order. Everybody plays once, then everybody plays again in reverse (A B C C B A), and the sweeps alternate
// up, down, up, down through the whole run. From that follows:
//   - neighbours never play the same sweep, so an echo or a very late device is not taken for the next one;
//   - every device is heard once with each sweep, and its two turns have the same middle as everybody else's, so clocks
//     that drift against each other (microphone, sound card, the browser's own) shift all devices alike;
//   - the two answers must agree. A door that slams at the wrong moment does not do so twice.
// Whoever has no two answers that agree plays twice more. Still nothing: `heard: false`, never a guess.
import { RATE } from '../config.js';
import { CHIRP_MS, chirp, findChirp, bandLevel } from './chirp.js';

const SLOT = 750;       // ms from one chirp to the next
const LONG_SLOT = 1000; // the same in a second try for one or two devices: they may just be later than expected
const EARLY = 100;      // a chirp may arrive this much before its time; the rest of the slot is for being late
const LEAD = 800;       // a device is told this long before: enough for a slow Wi-Fi and a slow speaker, short enough
                        // that hardly anything still sounds after Cancel
const CONTEXT = 50;     // sound before the window, to know how calm it was
const AFTER = CHIRP_MS + 90; // and after it: all of a sweep that starts too late, so it is known as such (findChirp)
const AGREE = 1;        // ms two answers may differ
const LOUD = 0.005;     // in the chirp's band, 1 = full scale. Nobody heard in a room louder than this: too noisy

export class TuningError extends Error {
  constructor(code, message) { super(message); this.name = 'TuningError'; this.code = code; }
}

// devices: [{ id, name, play(samples at 48 kHz, hostMs) }]. now: this device's clock, which must be the host clock.
// micStream: used if given (and left open, it is the caller's), otherwise the default microphone is opened and released.
// onprogress({ step: 'listening'|'playing', id, done, total }): done and total count chirps, two for each device, and
// total grows when somebody gets a second try. The end is the promise, not a step.
// Resolves to { [id]: { offsetMs, confidence, heard } }, offsetMs = null when not heard. Rejects with a TuningError
// ('mic-denied', 'mic-missing', 'too-noisy') or, after a cancel, with the signal's reason.
export async function tune({ ctx, micStream, devices, now, onprogress = () => {}, signal }) {
  signal?.throwIfAborted();
  if (!devices.length) return {};
  onprogress({ step: 'listening', id: null, done: 0, total: devices.length * 2 });
  const mic = await openMic({ ctx, micStream, now, signal });
  try { return await conduct({ mic, devices, now, onprogress, signal }); }
  finally { mic.close(); }
}

// ---- the run -----------------------------------------------------------------------------------------------------

// Everything here is driven by the microphone's own blocks, never by a timer, so it also works in a background tab.
// mic: { rate, onblock, onfail, until() → ms recorded so far, read(fromMs, toMs) → { samples, msAt(index) } }
export function conduct({ mic, devices, now, onprogress = () => {}, signal }) {
  return new Promise((resolve, reject) => {
    const heard = new Map(devices.map(d => [d.id, []]));
    let turns = [], told = 0, shown = 0, analysed = 0, before = 0, retried = false, quietest = Infinity;

    const plan = (list, slot) => {
      const at = now() + LEAD;
      turns = [...list, ...list.toReversed()].map((device, i) => ({ device, kind: i % 2 ? 'down' : 'up', at: at + i * slot, slot }));
      told = shown = analysed = 0;
    };

    function step() {
      signal?.throwIfAborted();
      if (!turns.length) plan(devices, SLOT);
      const t = now();
      while (told < turns.length && turns[told].at - LEAD <= t) {
        const turn = turns[told];
        // The page was stuck: everybody who is still to come moves back, so nobody gets a time that has almost passed.
        const behind = t + LEAD - turn.at;
        if (behind > LEAD / 2) for (const later of turns.slice(told)) later.at += behind;
        // A device that cannot be told right now is simply not heard.
        try { Promise.resolve(turn.device.play(chirp(turn.kind, RATE), turn.at)).catch(() => {}); } catch {}
        told++;
      }
      for (; shown < told && turns[shown].at <= t; shown++) {
        onprogress({ step: 'playing', id: turns[shown].device.id, done: before + shown, total: before + turns.length });
      }
      while (analysed < shown && mic.until() > endOf(turns[analysed])) {
        const turn = turns[analysed++];
        const part = mic.read(turn.at - EARLY - CONTEXT, endOf(turn));
        const from = CONTEXT * mic.rate / 1000;
        const hit = findChirp(part.samples, mic.rate, turn.kind, { from, to: from + turn.slot * mic.rate / 1000 });
        if (hit) heard.get(turn.device.id).push({ ms: part.msAt(hit.at) - turn.at, snr: hit.snr });
        // Before its time, so that a chirp which came through does not count as noise.
        quietest = Math.min(quietest, bandLevel(part.samples.subarray(0, (CONTEXT + EARLY) * mic.rate / 1000), mic.rate));
      }
      if (analysed < turns.length) return;

      const results = Object.fromEntries(devices.map(d => [d.id, agree(heard.get(d.id))]));
      const missing = devices.filter(d => !results[d.id].heard);
      // Nobody at all, not even once, in a loud room: a second try would only take longer.
      if (devices.every(d => !heard.get(d.id).length) && quietest > LOUD) throw new TuningError('too-noisy', 'It is too loud to hear the devices.');
      if (missing.length && !retried) {
        retried = true;
        before = turns.length;
        plan(missing, missing.length > 2 ? SLOT : LONG_SLOT);
        return;
      }
      finish(() => resolve(results));
    }

    const finish = end => { mic.onblock = mic.onfail = null; signal?.removeEventListener('abort', cancel); end(); };
    const cancel = () => finish(() => reject(signal.reason));
    mic.onblock = () => { try { step(); } catch (e) { finish(() => reject(e)); } };
    mic.onfail = e => finish(() => reject(e));
    signal?.addEventListener('abort', cancel);
    if (signal?.aborted) cancel();
  });
}

const endOf = turn => turn.at - EARLY + turn.slot + AFTER;

// At least two answers within AGREE of each other, and more of them than of all others: two against two is no answer.
export function agree(hits) {
  const list = hits.toSorted((a, b) => a.ms - b.ms);
  for (let i = 0; i < list.length - 1; i++) {
    const group = list.slice(i).filter(h => h.ms - list[i].ms <= AGREE);
    if (group.length < 2 || group.length * 2 <= list.length) continue;
    const offsetMs = group.reduce((s, h) => s + h.ms, 0) / group.length;
    const spread = group.at(-1).ms - group[0].ms;
    const snr = group.reduce((s, h) => s + h.snr, 0) / group.length;
    // Half from how far the chirps stood out (full marks from 30 times the noise), half from how well they agree.
    const confidence = (0.5 * Math.min(1, snr / 30) + 0.5 * (1 - 0.5 * spread / AGREE)) * group.length / list.length;
    return { offsetMs, confidence, heard: true };
  }
  return { offsetMs: null, confidence: 0, heard: false };
}

// ---- from offsets to trims ---------------------------------------------------------------------------------------

// Chirps ignore trim, so an offset is all of a device's lateness (plus the microphone's own, the same for everybody),
// and the new trim replaces the old one instead of adding to it.
//
// Rule: everybody joins the EARLIEST device. It gets 0, the later ones a negative trim: they start that much sooner. A
// device cannot start before the sound has reached it, so this needs `delay` ≥ needMs - trim for each device, and for a
// Bluetooth speaker the common delay may have to grow. Joining the latest device instead (positive trims) would make
// everybody that late always, also when the delay has long been big enough, and on top of the delay, where a film's
// picture knows nothing of it. The earliest device is also the one whose browser told the truth about its speaker, so
// its sound leaves at pts + delay for real and lips match.
//
// One device alone has nobody to be compared with, so its trim stays. Devices that were not heard keep theirs too. If there
// are any, and the room was tuned before, the group must not move away from them: the heard ones line up where the middle
// one of them already is.
export function trimsFrom(results, currentTrims = {}) {
  const trims = { ...currentTrims };
  const heard = Object.keys(results).filter(id => results[id].heard);
  if (heard.length < 2) return trims;
  let line = Math.min(...heard.map(id => results[id].offsetMs));
  const tuned = Object.values(currentTrims).some(t => t);
  if (tuned && heard.length < Object.keys(results).length) {
    const now = heard.map(id => results[id].offsetMs + (currentTrims[id] || 0)).sort((a, b) => a - b);
    line = now[(now.length - 1) >> 1];
  }
  for (const id of heard) trims[id] = line - results[id].offsetMs || 0; // no -0
  return trims;
}

// ---- the microphone ----------------------------------------------------------------------------------------------

// All three off: echo cancellation would erase the host's own chirps, noise suppression everybody's, and gain control
// changes the level in the middle of a sweep. Safari knows only echoCancellation and drops its gain control with it.
const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };

// Many Bluetooth speakers have a microphone, and computers like to make it the default. Opening it turns the speaker into
// a telephone with another sound and another delay, so the tuning would be right only while it runs. Chrome writes
// "(Bluetooth)" and "(Built-in)" behind the names, which can be read once the microphone is allowed.
export async function getMic() {
  try { return await pickMic(); } catch (e) {
    if (e.name === 'NotAllowedError' || e.name === 'SecurityError') throw new TuningError('mic-denied', 'The microphone was not allowed.');
    throw new TuningError('mic-missing', 'No microphone could be opened: ' + e.message);
  }
}

async function pickMic() {
  const media = navigator.mediaDevices;
  const stream = await media.getUserMedia({ audio: RAW });
  if (!/bluetooth/i.test(stream.getAudioTracks()[0]?.label)) return stream;
  const others = (await media.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.label
    && !['default', 'communications'].includes(d.deviceId) && !/bluetooth|virtual|aggregate/i.test(d.label));
  const better = others.find(d => /built-in/i.test(d.label)) || others[0];
  if (!better) return stream;
  for (const t of stream.getTracks()) t.stop();
  return media.getUserMedia({ audio: { ...RAW, deviceId: { exact: better.deviceId } } });
}

const loaded = new WeakMap(); // context → promise: a processor can be registered only once per context

async function openMic({ ctx, micStream, now, signal }) {
  const stream = micStream || await getMic();
  const recording = new Recording(ctx.sampleRate);
  const mic = { rate: ctx.sampleRate, onblock: null, onfail: null, until: () => recording.until(), read: (a, b) => recording.read(a, b) };
  let node = null, input = null, watch = 0;
  mic.close = () => {
    clearInterval(watch);
    track?.removeEventListener('ended', lost);
    if (node) { node.port.onmessage = null; node.port.postMessage(null); node.disconnect(); }
    input?.disconnect();
    if (!micStream) for (const t of stream.getTracks()) t.stop();
  };
  const track = stream.getAudioTracks()[0];
  const lost = () => mic.onfail?.(new TuningError('mic-missing', 'The microphone went away.'));
  try {
    signal?.throwIfAborted(); // cancelled while the browser was asking for permission
    if (!loaded.has(ctx)) loaded.set(ctx, ctx.audioWorklet.addModule(new URL('./tuning-worklet.js', import.meta.url)));
    await loaded.get(ctx).catch(e => { loaded.delete(ctx); throw e; });
    if (ctx.state !== 'running') await ctx.resume();
    signal?.throwIfAborted();
    if (!track || track.readyState === 'ended') throw new TuningError('mic-missing', 'The microphone gives no sound.');
    track.addEventListener('ended', lost);
    input = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, 'unison-mic', { channelCount: 1, channelCountMode: 'explicit' });
    let alive = now();
    node.port.onmessage = ({ data: { frame, samples } }) => {
      alive = now();
      recording.add(samples, frame, alive);
      node.port.postMessage(samples, [samples.buffer]); // to be filled again
      mic.onblock?.();
    };
    // Its output is silence, but a node that leads nowhere may not run at all.
    input.connect(node).connect(ctx.destination);
    // The only timer: notices a microphone that is switched off (nothing but zeros) or a context that stopped.
    watch = setInterval(() => {
      if (now() - alive > 4000) mic.onfail?.(new TuningError('mic-missing', 'The microphone gives no sound. Is it switched off?'));
    }, 1000);
    return mic;
  } catch (e) {
    mic.close();
    throw e;
  }
}

// The recorded samples and when they were heard. A block's message reaches the page a varying moment after its last
// sample; a busy page adds up to tens of ms, but never takes any away. So: in the two seconds around a sample, the
// quarter point of (arrival - frame) is a steady measure, to some 0.03 ms (dev/lab/tuning-clock.html), even when half of
// the messages are held up. The constant part, like the microphone's own delay, is the same for every device.
export class Recording {
  constructor(rate) {
    this.rate = rate;
    this.data = new Float32Array(rate * 20);
    this.length = 0;
    this.start = null;  // context time (ms) of data[0]
    this.marks = [];    // { ms: arrival, lag: arrival - context time }
  }

  add(samples, frame, arrivalMs) {
    const ms = frame / this.rate * 1000;
    this.start ??= ms - samples.length / this.rate * 1000;
    if (this.length + samples.length > this.data.length) {
      const bigger = new Float32Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    this.data.set(samples, this.length);
    this.length += samples.length;
    this.marks.push({ ms: arrivalMs, lag: arrivalMs - ms });
  }

  // Around the given moment, as far to one side as to the other: then a drifting clock does not matter.
  lagAt(ms) {
    const half = Math.max(200, Math.min(1000, ms - this.marks[0].ms, this.marks.at(-1).ms - ms));
    const near = this.marks.filter(m => Math.abs(m.ms - ms) <= half).map(m => m.lag).sort((a, b) => a - b);
    return near.length ? near[near.length >> 2] : this.marks.at(-1).lag;
  }

  msAt(index) {
    const ms = this.start + index / this.rate * 1000;
    return ms + this.lagAt(ms + this.marks.at(-1).lag);
  }

  until() { return this.length ? this.msAt(this.length) : -Infinity; }

  read(fromMs, toMs) {
    const lag = this.lagAt((fromMs + toMs) / 2);
    const from = Math.round((fromMs - lag - this.start) * this.rate / 1000);
    const samples = new Float32Array(Math.round((toMs - fromMs) * this.rate / 1000)); // zeros where nothing was recorded
    const a = Math.max(0, from), b = Math.min(this.length, from + samples.length);
    if (b > a) samples.set(this.data.subarray(a, b), a - from);
    return { samples, msAt: i => this.msAt(from + i) };
  }
}
