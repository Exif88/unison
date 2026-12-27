// Runs in every page of the end-to-end test: records what really goes to the speaker, with the local time of each sample.
// Loaded twice: as a worklet (registers the tap) and as a module in the page (record()).
if (typeof registerProcessor === 'function') {
  registerProcessor('e2e-tap', class extends AudioWorkletProcessor {
    process([input]) {
      if (input[0]) this.port.postMessage({ frame: currentFrame, data: input[0].slice() });
      return true;
    }
  });
}

export async function record(engine, seconds) {
  const { ctx, mixNode } = engine;
  const { origin } = await import('../../js/time.js'); // read once, as the players do
  await ctx.audioWorklet.addModule('./dev/lab/e2e-recorder.js');
  const tap = new AudioWorkletNode(ctx, 'e2e-tap', { numberOfOutputs: 0 });
  mixNode.output.connect(tap);
  const blocks = [];
  const pairs = [];
  const total = seconds * ctx.sampleRate;
  await new Promise(done => {
    tap.port.onmessage = ({ data }) => {
      blocks.push(data);
      if (blocks.length % 20 === 0) {
        // The sample at contextTime leaves the device at performanceTime.
        const { contextTime, performanceTime } = ctx.getOutputTimestamp();
        pairs.push(origin + performanceTime - contextTime * 1000);
      }
      if (data.frame - blocks[0].frame >= total) done();
    };
  });
  mixNode.output.disconnect(tap);
  tap.port.onmessage = null;
  pairs.sort((a, b) => a - b);
  const first = blocks[0].frame;
  const out = new Int16Array(blocks.length * 128);
  let holes = 0;
  for (const b of blocks) {
    const at = b.frame - first;
    if (at + 128 > out.length) { holes++; continue; }
    for (let i = 0; i < 128; i++) out[at + i] = Math.max(-1, Math.min(1, b.data[i])) * 32767;
  }
  const bytes = new Uint8Array(out.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return {
    rate: ctx.sampleRate, startMs: pairs[pairs.length >> 1] + first / ctx.sampleRate * 1000,
    spreadMs: pairs.at(-1) - pairs[0], holes, outputLatency: ctx.outputLatency, pcm: btoa(s),
  };
}

// Music that says who plays it: soft noise at a loudness of its own, never silent, never the same twice. rms = 0..1.
export function noise({ name, rms, seconds, seed }) {
  const rate = 48000, n = rate * seconds, v = new DataView(new ArrayBuffer(44 + n * 4));
  const text = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, n * 4, true);
  let low = 0, s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 16807) % 2147483647;
    low += 0.4 * ((s / 1073741823.5 - 1) - low);
    const x = Math.max(-1, Math.min(1, low * rms / 0.289)) * 32767;
    v.setInt16(44 + i * 4, x, true);
    v.setInt16(46 + i * 4, x, true);
  }
  return new File([v.buffer], name + '.wav', { type: 'audio/wav' });
}

// Every page takes its time from the computer's clock at the moment it was opened, and that clock is corrected now and then:
// two pages may be milliseconds apart. This says by how much, without asking Unison. ask() → what to add to the time of page
// `to` to get ours; the other page has called answer(its number) before.
const clockChannel = () => new BroadcastChannel('e2e-clock');
export async function answer(me) {
  const { now } = await import('../../js/time.js');
  const ch = clockChannel();
  ch.onmessage = ({ data }) => { if (data.to === me) ch.postMessage({ back: data.n, at: now() }); };
}
export async function ask(to) {
  const { now } = await import('../../js/time.js');
  const ch = clockChannel();
  let best = Infinity, off = NaN;
  for (let n = 0; n < 60; n++) {
    const t0 = now();
    const at = await new Promise(done => { ch.onmessage = ({ data }) => { if (data.back === n) done(data.at); }; ch.postMessage({ to, n }); });
    const t1 = now();
    if (t1 - t0 < best) { best = t1 - t0; off = (t0 + t1) / 2 - at; }
  }
  ch.close();
  return { off, within: best / 2 };
}
