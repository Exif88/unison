// A room full of speakers that play the same music at different times, recorded together with the music itself. The truth
// for the checks by ear. The room, the speakers and the disturbances come from tuning-room.mjs.
import { makeBeat } from '../../js/audio/source.js';
import { LEAD, NOISES, SIM, SPEAKERS, convolve, makeRoom, mixAt, random, rms } from './tuning-room.mjs';

const beat = makeBeat();

// What plays. Every one gives n samples of mono sound at 48 kHz, starting somewhere.
export const SOUNDS = {
  // Drums, hats and chords that change: ordinary music.
  band: (rnd, n) => NOISES.music(rnd, n),
  // The built-in beat, which is nearly the same every beat and every bar.
  beat(rnd, n) {
    const from = Math.floor(rnd() * beat.left.length);
    return Float64Array.from({ length: n }, (_, i) => { const k = (from + i) % beat.left.length; return (beat.left[k] + beat.right[k]) / 2; });
  },
  talk: (rnd, n) => NOISES.speech(rnd, n),
  // Long soft chords with a little vibrato and nothing that hits.
  pads(rnd, n) {
    const out = new Float64Array(n);
    const long = 2.4 * SIM;
    for (let at = -Math.floor(rnd() * long); at < n; at += long) {
      const root = 110 * 2 ** (Math.floor(rnd() * 12) / 12);
      for (const step of [0, 7, 12, 15, 19]) {
        const f = root * 2 ** (step / 12), sway = rnd.range(4, 6), turn = rnd() * 7;
        for (let j = Math.max(0, -at); j < long * 1.3 && at + j < n; j++) {
          const t = j / SIM, open = Math.min(1, t / 0.5, (long * 1.3 - j) / (0.6 * SIM));
          const p = 2 * Math.PI * f * t + 0.4 * Math.sin(2 * Math.PI * sway * t + turn);
          let v = 0;
          for (let h = 1; h <= 10; h++) v += Math.sin(p * h + h * turn) / h ** 1.3;
          out[at + j] += 0.1 * open * v;
        }
      }
    }
    return out;
  },
  // A drum machine: the same half second again and again, to the sample.
  machine(rnd, n) {
    const long = SIM / 2, one = new Float64Array(long);
    for (let i = 0; i < long; i++) {
      const t = i / SIM, u = (t + 0.25) % 0.5, v = t % 0.125;
      one[i] = 0.8 * Math.sin(2 * Math.PI * (50 * t + 4 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 9)
        + rnd.gauss() * (0.3 * Math.exp(-u * 22) * (u < 0.25 ? 1 : 0) + 0.1 * Math.exp(-v * 60));
    }
    const from = Math.floor(rnd() * long);
    return Float64Array.from({ length: n }, (_, i) => one[(from + i) % long]);
  },
  tone(rnd, n) {
    const f = rnd.range(300, 900);
    return Float64Array.from({ length: n }, (_, i) => 0.3 * Math.sin(2 * Math.PI * f * i / SIM) + 0.1 * Math.sin(4 * Math.PI * f * i / SIM));
  },
  silence: (_, n) => new Float64Array(n),
};

// speakers: [{ ms, gain, speaker, room, walls, on(tMs) → 0..1 }], ms = when its direct sound arrives, counted from the
// capture; walls = a number, for the same room again; echo = a room that is ready.
// noiseRms is at the microphone, where the sum of the speakers is brought to musicRms. Resolves to what check.js records.
export function playRoom({ rnd, sound, speakers, noise = 'pink', noiseRms = 0.002, musicRms = 0.05, seconds = 4, ppm = 0, rate = SIM }) {
  const before = 3 * SIM; // the music has been playing for a while
  const n = Math.round(seconds * SIM);
  const played = typeof sound === 'function' ? sound(rnd, before + n) : sound;
  const air = new Float64Array(n);
  for (const s of speakers) {
    const wet = convolve(s.speaker(played), s.echo || makeRoom(s.walls ? random(s.walls) : rnd, s.room));
    const shift = before + LEAD - s.ms * SIM / 1000, whole = Math.floor(shift);
    const part = wet.subarray(whole - 32, whole + n + 64);
    const one = new Float64Array(n);
    mixAt(one, part, SIM, SIM, whole - 32 - shift);
    for (let i = 0; i < n; i++) air[i] += one[i] * (s.gain ?? 1) * (s.on ? s.on(i / SIM * 1000) : 1);
  }
  const loud = rms(air);
  const bed = NOISES[noise](rnd, n), g = noiseRms / (rms(bed) || 1), k = loud ? musicRms / loud : 0;
  for (let i = 0; i < n; i++) air[i] = air[i] * k + bed[i] * g + rnd.gauss() * 1e-4;
  const mic = new Float64Array(Math.round(seconds * rate)), ref = new Float64Array(mic.length);
  mixAt(mic, air, SIM * (1 + ppm * 1e-6), rate, 0);
  if (rate === SIM) ref.set(played.subarray(before)); else mixAt(ref, played.subarray(before), SIM, rate, 0);
  return { mic: Float32Array.from(mic), ref: Float32Array.from(ref), rate };
}

const kinds = Object.values(SPEAKERS);
// n speakers at the given times, in an ordinary living room.
export function speakersAt(rnd, times, { spread = 10 } = {}) {
  return times.map(ms => ({
    ms, gain: 10 ** (-rnd.range(0, spread) / 20), speaker: kinds[Math.floor(rnd() * kinds.length)],
    room: { rt60: rnd.range(0.25, 0.6), tail: rnd.range(0.1, 0.5) },
  }));
}

export { random, SPEAKERS };
