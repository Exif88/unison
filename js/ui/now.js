// What plays, from whom, and "Play something from here": the same slab on every device, in the colour of the one whose
// sound everybody hears. At the top of a computer's page, under the thumb on a phone (css/play.css). When somebody takes
// over, the new colour sweeps in, on all devices at once.
import { deviceShape, h, hide, put } from './bits.js';
import { createKeys, thisDevice, whoPlays } from './playing.js';

const TILT = 24;          // degrees, as the notes lie
const SWEEP = 620;        // ms
const BAR_STEP = 13, BAR_GAP = 5; // px
const LONG = 26;          // letters; a longer title is set smaller

const calm = matchMedia('(prefers-reduced-motion: reduce)');

/**
 * createNow({ session, sheet, mine, more }) → { el, draw(state, taken), tick(), strip(isLive) }
 *   sheet   from play-sheet.js      mine   from playing.js      taken   mine.note(state)
 *   more    further things for the one who plays, beside "Stop"; they show and hide themselves
 */
export function createNow({ session, sheet, mine, more = [] }) {
  const keys = createKeys(session);
  const title = h('h1', { class: 'now-title' });
  const shape = deviceShape('phone');
  const from = h('span');
  const words = h('span');
  const go = h('button', { class: 'now-go', type: 'button', onclick: () => sheet.open() }, words, h('span', { class: 'now-short' }, 'Something else'));
  const stop = h('button', { class: 'now-more', type: 'button', onclick: () => session.stopSource() }, 'Stop');
  const again = h('button', { class: 'now-more now-again', type: 'button', onclick: () => sheet.run(() => mine.again()) }, 'Play mine again');
  const whole = h('button', { class: 'now-more', type: 'button', onclick: () => sheet.preview() }, 'Whole songs');
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const pen = canvas.getContext('2d');
  const el = h('section', { class: 'now', 'aria-label': 'What plays' },
    h('div', { class: 'now-words', 'aria-live': 'polite' }, title, h('p', { class: 'now-from' }, shape, from)),
    keys.el,
    h('div', { class: 'now-acts' }, again, stop, whole, more, go),
    canvas);

  let color = null;       // on the slab now; '' = nobody plays
  function paint(next) {
    if (next === color) return;
    const first = color === null;
    color = next;
    el.style.setProperty('--by', next || 'var(--bg)');
    const old = [...el.querySelectorAll('.now-wash')];
    const wash = h('i', { class: 'now-wash', style: `background:${next || 'var(--bg)'}` });
    el.prepend(...old, wash);
    const gone = () => old.forEach(o => o.remove());
    if (first || calm.matches || document.hidden) { gone(); return; }
    wash.animate([{ transform: `translateX(-125%) skewX(-${TILT}deg)` }, { transform: `translateX(0) skewX(-${TILT}deg)` }],
      { duration: SWEEP, easing: 'cubic-bezier(.3, .7, .2, 1)' }).onfinish = gone;
  }

  const seen = {};
  function draw(state, taken) {
    const who = whoPlays(state);
    const { playing, source } = state;
    const mute = state.phase === 'paused' && source && !playing?.controls;
    // Spotify without a login gives 30 seconds of each song. Only a tab with one's own account has all of it.
    const isPreview = !!(playing?.controls?.preview || source?.controls?.preview);
    const key = [who?.id, who?.name, who?.color, who?.through, playing?.title, mute, taken, source?.kind, isPreview, state.can.tab && state.can.tabMute].join('|');
    keys.draw(state);
    if (key === seen.key) return;
    seen.key = key;
    paint(who?.color || '');
    el.dataset.who = !who ? 'none' : who.self ? 'self' : 'other';
    el.classList.toggle('taken', !!taken);
    put(title, who ? playing.title : 'Nothing is playing');
    title.classList.toggle('long', title.textContent.length > LONG);
    hide(shape, !who);
    if (who) shape.className = `shape shape-${who.kind}`;
    put(from, !who ? 'Anybody here can start.'
      : isPreview ? 'Only a preview, 30 seconds'
      : who.self ? mute ? 'No sound yet. Press play in the tab.' : `From ${thisDevice(state)}${who.through ? `, through ${who.through}` : ''}`
        : taken ? `${who.name} took over` : `From ${who.name}${who.through ? `, through ${who.through}` : ''}`);
    hide(stop, !source);
    hide(again, !taken);
    hide(whole, !isPreview || !state.can.tab || !state.can.tabMute);
    put(words, who?.self ? 'Play something else' : 'Play something from here'); // shorter beside "Play mine again" on a phone
  }

  // The sound of the room from bass to treble, cut out of the lower edge of the slab.
  let bars = new Float32Array(0);
  function strip(isLive) {
    const { clientWidth: w, clientHeight: tall } = canvas;
    if (!w) return;
    const ratio = devicePixelRatio;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(tall * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(tall * ratio);
    }
    const n = Math.max(12, Math.floor((w + BAR_GAP) / BAR_STEP));
    if (bars.length !== n) bars = new Float32Array(n);
    if (isLive) session.bands(bars); else bars.fill(0);
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    pen.clearRect(0, 0, w, tall);
    pen.fillStyle = color ? '#0E0F11' : '#3C4148';
    const step = (w + BAR_GAP) / n;
    for (let i = 0; i < n; i++) {
      const high = 3 + bars[i] * (tall - 3);
      pen.fillRect(i * step, tall - high, step - BAR_GAP, high);
    }
  }

  return { el, draw, strip, tick: keys.tick };
}
