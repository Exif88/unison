// Lays two recordings of dev/lab/e2e-recorder.js over each other. The same maths as in dev/e2e.mjs.

export const trackOf = r => ({ ...r, x: new Int16Array(Uint8Array.from(atob(r.pcm), c => c.charCodeAt(0)).buffer) });

// How much later b plays the same sound than a, in ms, for each quarter second.
export function compare(a, b, { reachMs = 60 } = {}) {
  if (a.rate !== b.rate) throw new Error(`different rates: ${a.rate} and ${b.rate}`);
  const rate = a.rate, win = rate / 4, reach = Math.round(rate * reachMs / 1000);
  const exact = (a.startMs - b.startMs) / 1000 * rate, shift = Math.round(exact), frac = exact - shift;
  const out = [];
  for (let s = reach; s + win + reach < a.x.length; s += win) {
    let ea = 0;
    for (let i = 0; i < win; i += 4) ea += a.x[s + i] ** 2;
    if (ea / (win / 4) < 100 ** 2) continue;
    const score = lag => {
      let sum = 0, eb = 1;
      for (let i = 0; i < win; i += 2) {
        const v = b.x[s + i + shift + lag] || 0;
        sum += a.x[s + i] * v; eb += v * v;
      }
      return sum / Math.sqrt(eb);
    };
    let best = 0, top = -Infinity;
    for (let lag = -reach; lag <= reach; lag++) { const v = score(lag); if (v > top) { top = v; best = lag; } }
    const l0 = score(best - 1), l1 = score(best + 1);
    const sub = (l0 - l1) / (2 * (l0 - 2 * top + l1)) || 0;
    out.push((best + sub - frac) / rate * 1000);
  }
  return out;
}

const round = v => Math.round(v * 1000) / 1000;

export function summary(lags, { a, b } = {}) {
  if (!lags.length) return { windows: 0 };
  const sorted = [...lags].sort((x, y) => x - y), mid = sorted[sorted.length >> 1];
  const off = lags.map(v => Math.abs(v - mid)).sort((x, y) => x - y);
  return {
    windows: lags.length, medianMs: round(mid), p95FromMedian: round(off[Math.floor(off.length * 0.95)]), worstFromMedian: round(off.at(-1)),
    ...(a && { spreadA: round(a.spreadMs), spreadB: round(b.spreadMs), holesA: a.holes, holesB: b.holes }),
  };
}
