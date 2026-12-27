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
