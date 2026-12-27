// The story of the start page: six devices out of step fall into unison and stay there. Both pictures of it (table-wide.js,
// table-phone.js) run on this clock.
import { COLORS } from '../config.js';

const hex = id => COLORS.find(c => c.id === id).hex;

// Names as people give them. phase: how far each one is ahead at the beginning, in breaths.
export const DEVICES = [
  { name: 'Notebook', kind: 'laptop', color: hex('chalk'), phase: 0 },
  { name: 'Mia’s iPhone', kind: 'phone', color: hex('coral'), phase: .3 },
  { name: 'Pixel 9', kind: 'phone', color: hex('sky'), phase: .62 },
  { name: 'iPad kitchen', kind: 'tablet', color: hex('lime'), phase: .84 },
  { name: 'Jonas', kind: 'phone', color: hex('pink'), phase: .47 },
  { name: 'iPhone', kind: 'phone', color: hex('violet'), phase: .15 },
];

const PERIOD = 2600;      // one breath, ms
const APART = 900;        // out of step for this long
const TOGETHER = 3400;    // and then this long to find each other

export const isCalm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const breath = turn => ((1 + Math.cos(turn * 2 * Math.PI)) / 2) ** 1.5;

/** onframe({ t, together, breaths }) with every frame: t = ms since the beginning, together = they have found each other,
    breaths = one 0..1 per device. For people who want no motion it is called once, all in unison. Returns stop(). */
export function clock(onframe) {
  const breaths = new Float32Array(DEVICES.length);
  if (isCalm()) {
    breaths.fill(.9);
    onframe({ t: APART + TOGETHER, together: true, breaths });
    return () => {};
  }
  let begun = 0;
  let raf = requestAnimationFrame(function frame(now) {
    begun ||= now;
    const t = now - begun;
    const x = Math.min(1, Math.max(0, (t - APART) / TOGETHER));
    const apart = (1 - x) ** 2 * (1 + 2 * x);
    DEVICES.forEach((d, i) => { breaths[i] = breath(t / PERIOD + d.phase * apart); });
    onframe({ t, together: x === 1, breaths });
    raf = requestAnimationFrame(frame);
  });
  return () => cancelAnimationFrame(raf);
}
