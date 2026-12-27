// Like dev/lab/e2e-recorder.js, for WebKit: records what goes to the speaker, and when each sample was rendered.
//
// Three differences. performance.timeOrigin moves in WebKit (it is worked out anew from the wall clock on every access), so
// everything here is in now() of js/time.js. And WebKit rounds its stamps down to whole milliseconds: the line through
// many of them is what counts, half a millisecond is added for the rounding.
//
// WebKit's contextTime is the beginning of the latest callback in one page and its end in the next (it counts what the
// card asked for, but never says more than currentTime), so currentTime is taken instead: always the end.
// `blocks` = how many blocks of 128 the two lie apart.
//
// Chrome's stamps say when a sample leaves the speaker, WebKit's when it was rendered: `kind` tells which.
if (typeof registerProcessor === 'function') {
  registerProcessor('webkit-tap', class extends AudioWorkletProcessor {
    process([input]) {
      if (input[0]) this.port.postMessage({ frame: currentFrame, data: input[0].slice() });
      return true;
    }
  });
}

export async function record(engine, seconds, { stamps = false } = {}) {
  const { now } = await import(new URL('../../js/time.js', import.meta.url).href);
  const { ctx, mixNode } = engine;
  await ctx.audioWorklet.addModule(new URL('./recorder.js', import.meta.url).href);
  const origin = now() - performance.now();
  const coarse = !navigator.userAgentData && !crossOriginIsolated;
  const tap = new AudioWorkletNode(ctx, 'webkit-tap', { numberOfOutputs: 0 });
  mixNode.output.connect(tap);
  const blocks = [], ys = [];
  let apart = 0;
  const total = seconds * ctx.sampleRate;
  await new Promise(done => {
    tap.port.onmessage = ({ data }) => {
      blocks.push(data);
      const { contextTime, performanceTime } = ctx.getOutputTimestamp(), x = coarse ? ctx.currentTime : contextTime;
      if (contextTime > 0) { ys.push([x, origin + performanceTime + (coarse ? 0.5 : 0) - x * 1000]); apart += x - contextTime; }
      if (data.frame - blocks[0].frame >= total) done();
    };
  });
  mixNode.output.disconnect(tap);
  tap.port.onmessage = null;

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
  // The mean: rounding is as often much as little. The middle fifth would hang on where the grid happens to lie.
  const sorted = ys.map(p => p[1]).sort((a, b) => a - b);
  const core = sorted.slice(sorted.length * 0.02, Math.ceil(sorted.length * 0.98));
  const mean = core.reduce((a, b) => a + b, 0) / core.length;
  return {
    kind: coarse ? 'rendered' : 'heard', rate: ctx.sampleRate, startMs: mean + first / ctx.sampleRate * 1000,
    blocks: apart / ys.length * ctx.sampleRate / 128, spreadMs: core.at(-1) - core[0], holes, outputLatency: ctx.outputLatency, pcm: btoa(s),
    // context s, and local ms minus context ms; the mean that startMs is made of; the first frame in s
    ...(stamps && { stamps: ys.filter((_, i) => i % 4 === 0), mean, first: first / ctx.sampleRate }),
  };
}
