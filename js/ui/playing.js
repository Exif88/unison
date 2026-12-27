// Whose sound it is, what this device itself put on, and the buttons that reach whoever plays. Shared by all pages.
import { h, hide, icon, put } from './bits.js';

/**
 * Who put on what everybody hears: null | { id, name, color, kind, self, through }. A link somebody asked for is played by
 * a computer in the room, but it is still theirs; `through` then names the computer.
 */
export function whoPlays({ playing, wish, devices }) {
  if (!playing) return null;
  const through = devices.find(d => d.id === playing.id);
  const asked = wish?.state === 'playing' && wish.on === playing.name && wish.by !== wish.on
    && devices.find(d => d.name === wish.by);
  if (asked) return { id: asked.id, name: asked.name, color: asked.color, kind: asked.kind, self: asked.self, through: playing.name };
  return { id: playing.id, name: playing.name, color: playing.color, kind: through?.kind || 'phone', self: playing.self, through: '' };
}

/**
 * The other device in the room that can play a YouTube link and the like, one with its player window open first.
 * undefined = there is none.
 */
export function computerFor({ devices }) {
  const could = devices.filter(d => !d.self && d.state !== 'away' && ['open', 'closed'].includes(d.stage));
  return could.find(d => d.stage === 'open') || could[0];
}

/** Before the player window opens for the first time the browser asks, and one wrong switch there means no sound. */
export const askLine = `${/ Edg\//.test(navigator.userAgent) ? 'Edge' : 'Chrome'} asks once: press Allow. Leave its sound switch on.`;

const NOUNS = { phone: 'phone', tablet: 'tablet', laptop: 'computer', desktop: 'computer' };
export const thisDevice = ({ devices }) => `this ${NOUNS[devices.find(d => d.self)?.kind] || 'device'}`;

export const clockTime = v => {
  const s = Math.max(0, Math.floor((v || 0) / 1000)), m = Math.floor(s / 60), two = n => String(n).padStart(2, '0');
  return m >= 60 ? `${Math.floor(m / 60)}:${two(m % 60)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
};

// ---------------------------------------------------------------- what this device put on

// Kept beside the views, not in them: when the page changes while the room goes on, "Play mine again" must still work.
let last = null;      // { kind, options }, { link } or { song: () => {} }: the last thing started from here
let taken = null;     // where it was when somebody else took over: { index, position }, else null
let before = null;    // { room, self, controls, at } of the state before

const place = (c, at) => (c ? { index: c.index || 0, position: c.position + (c.paused ? 0 : performance.now() - at) } : {});

/**
 * createMine(session) → { note(state) → boolean, choose(kind, options), wish(link, title), song(start), again(), link }
 * note() is told every state and answers: was this device playing until somebody else took over?
 */
export function createMine(session) {
  async function choose(kind, options = {}) {
    last = { kind, options };
    taken = null;
    await session.chooseSource(kind, options);
  }
  async function wish(link, title) {
    last = { link, title };
    taken = null;
    await session.wish(link, title);
  }
  async function song(start) {
    last = { song: start };
    taken = null;
    await start();
  }
  return {
    choose, wish, song,
    get link() { return last?.link || last?.options?.link || ''; },
    note(state) {
      if (before?.room !== state.room) before = taken = null;
      const who = whoPlays(state), controls = state.playing?.controls || null;
      if (before?.self && who && !who.self && last) taken = place(before.controls, before.at);
      if (who?.self) taken = null;
      const at = before && before.controls === controls ? before.at : performance.now();
      before = { room: state.room, self: !!who?.self, controls, at };
      return !!taken;
    },
    // Goes on where it was, as far as the source can.
    async again() {
      if (!last) return;
      if (last.song) { await song(last.song); return; }
      if (last.link) { await wish(last.link, last.title); return; }
      const { index, position } = taken || {};
      await choose(last.kind, last.options);
      if (session.state.error || !session.state.source?.controls) return;
      for (let i = 0; i < index; i++) session.transport('next');
      if (position > 1000) session.transport('seek', position);
    },
  };
}

// ---------------------------------------------------------------- play, pause, next, position

export const fillRange = range => {
  const share = (range.value - range.min) / (range.max - range.min || 1);
  range.style.setProperty('--fill', `${(share * 100).toFixed(1)}%`);
};

/**
 * createKeys(session) → { el, draw(state), tick() }   hidden while what plays has nothing to press (a tab, a microphone).
 * tick() moves the position on; call it about once a second while it can be seen.
 */
export function createKeys(session) {
  let controls = null, since = 0, second = -1;
  const key = (name, label, act) => h('button', { class: `keys-${name}`, type: 'button', 'aria-label': label, onclick: act }, icon(name, 28));
  const prev = key('prev', 'Previous', () => session.transport('prev'));
  const next = key('next', 'Next', () => session.transport('next'));
  const toggle = key('play', 'Play', () => session.transport(controls?.paused ? 'play' : 'pause'));
  const at = h('span', { class: 'num' });
  const total = h('span', { class: 'num' });
  const seek = h('input', {
    type: 'range', min: 0, max: 1, step: 500, 'aria-label': 'Position',
    oninput() { fillRange(seek); put(at, clockTime(+seek.value)); },
    onchange() { session.transport('seek', +seek.value); },
  });
  const bar = h('div', { class: 'keys-bar' }, at, seek, total);
  const el = h('div', { class: 'keys', hidden: true }, prev, toggle, next, bar);

  function tick() {
    if (!controls || seek.matches(':active')) return;
    const p = Math.min(controls.duration || Infinity, controls.position + (controls.paused ? 0 : performance.now() - since));
    if (Math.floor(p / 1000) === second) return;
    second = Math.floor(p / 1000);
    put(at, clockTime(p));
    seek.setAttribute('aria-valuetext', clockTime(p));
    seek.value = p;
    fillRange(seek);
  }
  return {
    el, tick,
    draw({ playing }) {
      const now = playing?.controls || null;
      if (now === controls) return;
      const was = controls;
      controls = now;
      hide(el, !now);
      if (!now) return;
      since = performance.now();
      second = -1;
      if (!was || was.paused !== now.paused) {
        toggle.replaceChildren(icon(now.paused ? 'play' : 'pause', 28));
        toggle.setAttribute('aria-label', now.paused ? 'Play' : 'Pause');
      }
      const several = now.count > 1;
      hide(prev, !several);
      hide(next, !several);
      hide(bar, !now.duration); // radio has no end
      seek.max = now.duration || 1;
      put(total, now.duration ? clockTime(now.duration) : '');
      tick();
    },
  };
}
