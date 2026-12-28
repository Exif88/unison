// The page of a device that joined a room. Three faces, one picture (see css/sat.css): the note to tap before it is in, the
// note finding its place on the line while it connects, and the note as big as the screen while it plays. Below it lies the
// slab every device has: what plays, from whom, and the search for a song (now.js).
import { MARK, h, icon, put } from './bits.js';
import { createAsked } from './asked.js';
import { createInvite } from './invite.js';
import { createLineUp, isLiningUp, offersLineUp } from './line-up.js';
import { createNow } from './now.js';
import { createPlaySheet } from './play-sheet.js';
import { createKeys, createMine } from './playing.js';
import { rooms, wasTapped } from '../session/rooms.js';
import { suggestName } from './platform.js';

const TILT = -24 * Math.PI / 180;
const ROUND = 1.42;           // a notehead is this much wider than high
const REST = .44;             // size of the note between two beats; 1 = it reaches every corner of the screen
const HIDE_AFTER = 10_000;    // the controls leave by themselves
const DIM_AFTER = 90_000;
const DRIFT_EVERY = 40_000;   // nothing stays on the same pixels for longer than this
const GRACE = 2000;           // a hiccup this short does not change the picture
const LONG = 20_000;          // from here on waiting deserves another word

const ROLES = { left: 'Left', right: 'Right', center: 'Center', 'rear-left': 'Back left', 'rear-right': 'Back right', sub: 'Bass' };

const spaced = code => `${code.slice(0, 3)}\u00A0${code.slice(3)}`;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const pen = document.createElement('canvas').getContext('2d');

export function mountSat(root, session, { goHome }) {
  let state = session.state;
  let face = '';               // 'ready' | 'wait' | 'play'
  let phase = '';              // what is on the screen; may lag behind state.phase for GRACE
  let seen = false;            // it was in the room before, so "ready" means: the sound was paused
  let settled = false;         // it has played in this room; from then on it only ever "comes back"
  let away = 0;                // since when it has been trying to come back
  let typed = false;
  let touched = performance.now();
  let hideTimer = 0, graceTimer = 0, hintTimer = 0, longTimer = 0, raf = 0;
  let dark = read('unison.dark') === '1';
  let identified = state.identify;
  const room = spaced(state.room);
  const known = rooms.list().find(r => r.code === state.room); // it was in there before
  const theme = document.querySelector('meta[name=theme-color]');
  const before = { theme: theme?.content, ground: document.body.style.backgroundColor };

  // ---------------------------------------------------------------- playing
  const mid = h('i', { class: 'sat-mid' });
  const head = h('i', { class: 'sat-head' });
  const ring = h('i', { class: 'sat-ring' });
  const glow = h('div', { class: 'sat-glow', 'aria-hidden': 'true' }, mid, head, ring);
  const big = h('p', { class: 'sat-big' });
  const small = h('p', { class: 'sat-small' });
  const status = h('p', { class: 'sat-state' });
  const who = h('div', { class: 'sat-who' }, h('div', { class: 'sat-line' }), big, h('div', { class: 'sat-under' }, small, status));
  const emberNote = h('i');
  const ember = h('div', { class: 'sat-ember', 'aria-hidden': 'true' }, emberNote);
  const hint = h('p', { class: 'sat-hint gone' }, 'Tap for the volume');
  const tap = h('button', { class: 'sat-tap', type: 'button', 'aria-label': 'Controls', 'aria-expanded': 'false', onclick: () => (invite.isOpen ? invite.close() : openSheet(!sheetOpen())) });
  const lift = h('div', { class: 'sat-lift' }, glow, h('div', { class: 'sat-shade' }), who);
  const play = h('section', { class: 'sat-play' }, lift, ember, hint, tap);

  const mine = createMine(session);
  const plays = createPlaySheet({ session, mine, redraw: () => { if (size.w) draw(); } });
  const invite = createInvite({ code: state.room, title: () => (state.home && state.hostName ? `Invite to ${state.hostName}` : 'Invite'), onchange: () => { if (invite.isOpen) { openSheet(false); hint.classList.add('gone'); } touch(); makeRoom(); } });
  const now = createNow({ session, sheet: plays, mine, invite: () => invite.open() });
  const keys = createKeys(session);
  const lineUp = createLineUp({ session });
  lineUp.el.hidden = !offersLineUp(session);
  const asked = createAsked(session); // only a computer is ever asked

  // ---------------------------------------------------------------- before it is in the room
  const ask = h('h1', { class: 'sat-ask' });
  const go = h('span', {}, 'Join');
  const name = h('input', {
    type: 'text', maxlength: 40, autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go',
    'aria-label': 'Name of this device', value: state.name || suggestName(), oninput() { typed = true; },
  });
  const called = h('label', { class: 'sat-called' }, h('span', {}, 'as'), name);
  const note = h('p');
  const ready = h('form', {
    class: 'sat-ready',
    onsubmit(e) {
      e.preventDefault();
      name.blur();
      // Straight from the tap: this is what lets the browser play sound.
      session.attach({ name: name.value.trim() || suggestName() });
    },
  }, h('div', { class: 'sat-line' }), ask, h('button', { class: 'sat-go', type: 'submit' }, go), h('div', { class: 'sat-below' }, called, note));

  // ---------------------------------------------------------------- on the way, or something is wrong
  const title = h('h1', { tabindex: -1 });
  const words = h('p');
  const more = h('p');
  const acts = h('div', { class: 'sat-acts' });
  const wait = h('section', { class: 'sat-wait' },
    h('div', { class: 'sat-line' }),
    h('div', { class: 'sat-bar' }),
    h('div', { class: 'sat-note sat-host', 'aria-hidden': 'true' }, h('i')),
    h('div', { class: 'sat-note sat-mine', 'aria-hidden': 'true' }, h('i')),
    h('div', { class: 'sat-words' }, title, h('div', {}, words, more)), acts);

  const top = h('header', { class: 'sat-top' },
    h('p', { class: 'sat-mark', html: `${MARK}Unison` }),
    h('p', { class: 'sat-room num' }, 'Room', h('b', {}, room)));

  // ---------------------------------------------------------------- controls
  const mute = h('button', { class: 'btn sat-mute', type: 'button', 'aria-label': 'Mute', onclick: () => session.setMuted(!state.muted) });
  const level = h('span', { class: 'num', 'aria-hidden': 'true' });
  const slide = h('input', {
    type: 'range', min: 0, max: 100, step: 1, 'aria-label': 'Volume',
    oninput() {
      session.setGain(slide.value / 100);
      if (state.muted) session.setMuted(false);
    },
  });
  const slideBox = h('div', { class: 'sat-slide' }, slide, level);

  const shift = h('output', { class: 'num' });
  const zero = h('button', { class: 'sat-zero', type: 'button', onclick: () => session.setTrim(0) }, 'Reset');
  const step = ms => h('button', {
    class: 'btn num', type: 'button', 'aria-label': `${Math.abs(ms)} milliseconds ${ms < 0 ? 'earlier' : 'later'}`,
    onclick: () => session.setTrim(Math.max(-1000, Math.min(1000, Math.round(state.trim) + ms))),
  }, `${ms < 0 ? '−' : '+'}${Math.abs(ms)}`);

  const facts = h('dl', { class: 'sat-facts', hidden: true });
  const press = (label, onclick, extra = {}) => h('button', { class: 'btn', type: 'button', onclick, ...extra }, label);
  // One thing at a time between the volume and the feet: lining up, or the timing by hand, or the numbers.
  function turnTo(box) {
    const open = box.hidden;
    for (const [each, button] of [[timing, timeButton], [facts, factButton]]) {
      each.hidden = !(open && each === box);
      button.setAttribute('aria-expanded', String(!each.hidden));
    }
    lineUp.el.hidden = open || !offersLineUp(session);
    drawSheet();
    makeRoom();
  }
  const darkButton = press('Dark', () => { dark = !dark; write('unison.dark', dark ? '1' : ''); draw(); }, { 'aria-pressed': 'false' });
  const timeButton = press('Timing', () => turnTo(timing), { 'aria-expanded': 'false' });
  const factButton = press('Details', () => turnTo(facts), { 'aria-expanded': 'false' });
  const timing = h('section', { class: 'sat-time', hidden: true },
    h('header', {}, h('h2', {}, 'Timing'), zero, shift),
    h('div', { class: 'sat-steps' },
      h('div', {}, step(-10), step(-1), h('span', {}, 'earlier')),
      h('div', {}, step(1), step(10), h('span', {}, 'later'))),
    h('p', { class: 'sat-tip' }, 'Stand where you listen. Two beats instead of one? Tap until they become one.'));
  const sheet = h('aside', { class: 'sat-sheet', inert: true, 'aria-label': 'Controls of this device' },
    keys.el, h('div', { class: 'sat-vol' }, mute, slideBox),
    lineUp.el, timing, facts,
    h('div', { class: 'sat-foot' }, darkButton, timeButton, factButton, press('Leave', () => session.detach())));

  const flashBig = h('p', { class: 'sat-big' });
  const flash = h('div', { class: 'sat-flash', 'aria-hidden': 'true' }, flashBig);
  const say = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const view = h('main', { class: 'sat' }, play, ready, wait, top, sheet, now.el, invite.el, flash, say, plays.el, asked.el);
  root.append(view);

  // ---------------------------------------------------------------- drawing

  // What the person should see for the state the session is in.
  function draw() {
    // A short hiccup while it plays is not worth a different picture. A phone that blinks draws more attention than one
    // that is silent for a second. Outdoors, between two radio cells, this happens all the time.
    const hiccup = face === 'play' && ['syncing', 'lost', 'connecting', 'searching', 'blocked'].includes(state.phase);
    if (hiccup && !graceTimer) graceTimer = setTimeout(() => { graceTimer = -1; draw(); }, GRACE);
    if (!hiccup && graceTimer) { clearTimeout(graceTimer); graceTimer = 0; }
    if (!hiccup || graceTimer === -1) phase = state.phase;
    const on = phase === 'playing' || phase === 'quiet';
    if (on || phase === 'lost') settled = true;
    if (settled || phase === 'connecting' || phase === 'syncing') seen = true;
    if (['detached', 'kicked', 'error'].includes(phase)) seen = settled = false;
    const returning = settled && ['lost', 'searching', 'connecting', 'syncing'].includes(phase);
    away = returning ? away || Date.now() : 0;

    // Losing the way is no error: the device keeps its place, its name and its colour, only its note turns hollow.
    const next = on || returning ? 'play' : phase === 'ready' ? 'ready' : 'wait';
    if (next !== face) {
      face = next;
      play.hidden = face !== 'play';
      ready.hidden = face !== 'ready';
      wait.hidden = face !== 'wait';
      top.hidden = face === 'play';
      now.el.hidden = face !== 'play';
      if (face === 'play') {
        arrive = 0;
        fitDock();
      } else { openSheet(false); invite.close(); }
      touch();
    }
    view.style.setProperty('--device', face === 'play' || seen ? state.color : 'var(--text)');
    plays.draw(state); // first: it knows whether a song is still on its way
    now.draw(state, mine.note(state));
    asked.draw(state);
    if (face === 'play') drawPlay();
    else if (face === 'ready') drawReady();
    else drawWait();
    paintGround();
    tick();
  }

  function drawPlay() {
    const returning = !!away;
    const hollow = phase === 'quiet' || state.muted || returning;
    const role = state.layout === 'surround' ? ROLES[state.role] : '';
    view.dataset.note = hollow ? 'hollow' : 'full';
    view.toggleAttribute('data-returning', returning && !state.orphan);
    if (!hollow && !hintTimer) {
      hint.classList.remove('gone');
      hintTimer = setTimeout(() => hint.classList.add('gone'), 8000);
    }
    ember.hidden = !dark;
    glow.hidden = who.hidden = dark;
    view.toggleAttribute('data-dark', dark);
    // In surround the place matters most: that is what somebody carrying phones around looks for.
    setBig(role || state.name);
    put(small, state.orphan ? '' : returning ? state.silent ? `${host()} does not answer right now` : 'Coming back' : state.muted ? 'Muted' : role ? state.name : '');
    small.hidden = !small.textContent;
    put(status, state.orphan ? '' : returning ? (phase === 'syncing' ? 'Getting in time'
      : state.silent ? 'It comes back by itself.'
      : Date.now() - away > LONG ? `Still looking for ${host()}. Is this device online?`
      : 'The music returns by itself.')
      : state.muted ? 'Tap to turn the sound on again.'
      : phase === 'quiet' ? ''
      : state.phase !== 'playing' ? 'One moment'
      : state.needMs > state.delay ? 'Too slow for this room. Give it more delay.'
      : !state.inSync ? 'Getting in time'
      // Keeping to the clock is all this device can know by itself. What is heard, only the microphone can say.
      : state.tuned ? 'In sync'
      : ''); // one that keeps time but was never lined up may be late, and must not call that in sync
    announce(`${role ? `${role}. ` : ''}${status.textContent}`);
    drawSheet();
  }

  function drawReady() {
    if (!typed && document.activeElement !== name) name.value = state.name || suggestName();
    called.hidden = seen;
    put(ask, seen ? 'The sound was paused' : 'Make this device a speaker');
    put(go, seen ? 'Go on' : 'Join');
    put(note, seen ? 'By a call, the lock button or another app.' : 'Turn its volume up.');
    announce(ask.textContent);
  }

  const again = () => press('Join again', () => session.attach({ name: state.name }), { class: 'btn primary' });
  const home = () => press('Start page', goHome);
  const stop = label => press(label, () => session.detach());

  function drawWait() {
    const [step, head1, text, ...buttons] = {
      searching: () => (state.silent ? ['searching', known ? `${known.name} does not answer right now` : 'Nobody answers there', 'It keeps trying.', home()]
        : known ? ['searching', `Looking for ${known.name}`, '', stop('Stop')]
          : ['searching', 'Looking for the room', `Is it open on another device, with the code ${room}?`, stop('Stop')]),
      connecting: () => ['connecting', 'Found it', `Connecting to ${host()}.`, stop('Stop')],
      syncing: () => ['syncing', 'Getting in time', 'A few seconds, then it plays.', stop('Stop')],
      blocked: () => ['blocked', 'No way through', 'These two networks keep the devices apart. Join the same Wi‑Fi, or let one phone open a hotspot for all. It keeps trying meanwhile.', stop('Stop')],
      detached: () => ['over', 'You left', 'This device is silent.', again(), home()],
      kicked: () => ['over', 'Removed', 'Somebody took this device out of the room.', again(), home()],
      error: () => ['over', ...trouble(state.error), again(), home()],
    }[phase]();
    if (wait.dataset.phase !== phase + state.silent) {
      wait.dataset.phase = phase + state.silent;
      wait.dataset.step = step;
      acts.replaceChildren(...buttons);
      more.hidden = true;
      clearTimeout(longTimer);
      if (phase === 'searching' && !state.silent) {
        longTimer = setTimeout(() => {
          put(more, 'Nothing so far. Both devices need the internet to find each other.');
          more.hidden = false;
        }, 10_000);
      }
    }
    put(title, head1);
    put(words, text);
    announce(`${head1}. ${text}`);
  }

  const host = () => state.hostName || known?.name || 'the other device';

  function trouble(error) {
    const missing = !window.isSecureContext || !window.AudioWorkletNode || !window.RTCPeerConnection;
    if (missing) return ['This browser cannot do it', 'Open the page in a current Safari, Chrome, Edge or Firefox.'];
    return ['That did not work', error?.message ? `Try it again. The browser says: ${error.message}` : 'Try it again.'];
  }

  function announce(text) { put(say, text); }

  // ---------------------------------------------------------------- the big name

  let size = { w: 0, h: 0, a: 1, b: 1 };
  let bigText = '';

  // Half axes of the note that just reaches all four corners, tilted as it is.
  function measure() {
    const w = view.clientWidth, H = view.clientHeight;
    let b = 0;
    for (const x of [-w / 2, w / 2]) b = Math.max(b, reach(x, H / 2));
    size = { w, h: H, a: b * ROUND, b };
    glow.style.setProperty('--w', `${b * ROUND}px`);
    glow.style.setProperty('--h', `${b}px`);
    for (const el of [mid, head, ring]) el.style.transform = scaled(REST);
    bigText = '';
    draw();
    fitDock();
    makeRoom();
  }
  // How large the note has to be (its shorter half axis) to touch this point, seen from the middle.
  function reach(x, y) {
    const along = x * Math.cos(TILT) + y * Math.sin(TILT);
    const across = y * Math.cos(TILT) - x * Math.sin(TILT);
    return Math.hypot(along / ROUND, across);
  }
  // The elements are drawn at half size, see css.
  const scaled = s => `rotate(${TILT}rad) scale(${(s * 2).toFixed(4)})`;

  // As large as the note allows even at its smallest, in one to three lines, whichever gives the largest letters.
  function setBig(text) {
    if (text === bigText) return;
    bigText = text;
    pen.font = `740 100px ${getComputedStyle(big).fontFamily}`;
    const wide = s => pen.measureText(s).width / 100 - s.length * .05;
    const parts = text.trim().split(/\s+/);
    let best = { px: 0, lines: [text] };
    for (const lines of splits(parts, 3)) {
      const widths = lines.map(wide);
      let px = Math.min(size.h * .3, (size.w - 40) / Math.max(...widths));
      const fits = () => widths.every((w, i) => reach(w * px / 2, ((lines.length - i) * .86 + .1) * px) < size.b * REST * .97);
      while (px > 20 && !fits()) px *= .97;
      if (px > best.px) best = { px, lines };
    }
    for (const el of [big, flashBig]) {
      el.style.fontSize = `${best.px.toFixed(1)}px`;
      el.replaceChildren(...best.lines.map(l => h('span', {}, l)));
    }
    who.style.setProperty('--small', `${Math.max(22, Math.min(best.px * .42, 64)).toFixed(0)}px`);
  }
  function splits(parts, most) {
    if (most === 1 || parts.length === 1) return [[parts.join(' ')]];
    const all = [[parts.join(' ')]];
    for (let i = 1; i < parts.length; i++) {
      for (const rest of splits(parts.slice(i), most - 1)) all.push([parts.slice(0, i).join(' '), ...rest]);
    }
    return all;
  }

  // ---------------------------------------------------------------- the breathing

  let beat = 0;
  let arrive = 0; // 0..1: the note grows out of its place on the line when the music starts
  let last = 0;

  function tick() {
    const moving = face === 'play' && !document.hidden && view.dataset.note === 'full';
    if (moving && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
    if (!moving && raf) { cancelAnimationFrame(raf); raf = 0; }
    if (face === 'play' && !moving) {
      ring.style.transform = scaled(REST);
      emberNote.style.opacity = .14;
      arrive = 0;
    }
  }

  function frame(t) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(100, Math.max(0, t - last));
    last = t;
    const l = session.levels();
    // Bass moves it; music without bass still has to be seen.
    const now = Math.min(1, Math.max(l.low, l.rms * .9));
    const slow = calm.matches ? 900 : 110;
    // Up at once, down gently: that is how a loudspeaker looks, and all screens rise in the same frame.
    beat = now > beat && !calm.matches ? now : beat + (now - beat) * (1 - Math.exp(-dt / slow));
    arrive += (1 - arrive) * (1 - Math.exp(-dt / 160));
    if (dark) { emberNote.style.opacity = (.12 + .55 * beat).toFixed(3); return; }
    if (calm.matches) { // no growing and shrinking, only a slow change of light
      head.style.transform = mid.style.transform = scaled(1);
      head.style.opacity = (.72 + .28 * beat).toFixed(3);
      return;
    }
    const s = arrive * (REST + (1 - REST) * beat);
    head.style.transform = scaled(s);
    mid.style.transform = scaled(arrive * Math.min(1.05, REST + .12 + .5 * l.rms + (1 - REST) * beat * .6));
  }

  // ---------------------------------------------------------------- controls

  const sheetOpen = () => sheet.classList.contains('open');

  function openSheet(open) {
    if (open === sheetOpen()) return;
    sheet.classList.toggle('open', open);
    sheet.inert = !open;
    tap.setAttribute('aria-expanded', String(open));
    hint.classList.add('gone');
    view.toggleAttribute('data-open', open);
    if (open) { drawSheet(); sheet.scrollTop = 0; }
    makeRoom();
    keepSheet();
  }
  // The controls stand on the slab, so their place depends on its height.
  function fitDock() { view.style.setProperty('--dock', `${now.el.offsetHeight}px`); }
  // The name stays readable in what the controls leave free.
  function makeRoom() {
    const beside = matchMedia('(min-aspect-ratio: 13/10)').matches; // as in css/sat.css
    // Where the slab is tall there is less room above it: then all of it stands a little higher.
    const free = size.h - now.el.offsetHeight - size.h / 2 - 104;
    const over = sheetOpen() ? sheet : invite.isOpen ? invite.el : null;
    const by = !over ? [0, face === 'play' && !beside ? Math.min(0, free) : 0] : beside ? [-over.offsetWidth / 2, 0]
      : [0, -Math.min(over.offsetHeight / 2, size.h * .28)];
    lift.style.transform = `translate(${by[0]}px, ${by[1]}px)`;
  }
  const ticking = setInterval(() => { if (document.hidden) return; now.tick(); if (sheetOpen()) keys.tick(); }, 500);
  // Every touch gives the controls new time. Reading the details takes longer.
  function keepSheet() {
    clearTimeout(hideTimer);
    if (sheetOpen()) hideTimer = setTimeout(() => (isLiningUp(state) ? keepSheet() : openSheet(false)), facts.hidden ? HIDE_AFTER : HIDE_AFTER * 4);
  }

  function drawSheet() {
    if (!sheetOpen()) return;
    keys.draw(state);
    lineUp.draw(state, { lead: !state.tuned, tuned: state.tuned });
    const v = Math.round(state.gain * 100);
    if (+slide.value !== v) slide.value = v;
    slide.style.setProperty('--fill', `${v}%`);
    slideBox.toggleAttribute('data-full', v > 86);
    put(level, `${v}`);
    if (mute.getAttribute('aria-pressed') !== String(state.muted)) {
      mute.setAttribute('aria-pressed', String(state.muted));
      mute.replaceChildren(icon(state.muted ? 'mute' : 'sound'));
    }
    const trim = Math.round(state.trim);
    put(shift, trim ? `${Math.abs(trim)} ms ${trim < 0 ? 'earlier' : 'later'}` : 'not shifted');
    zero.hidden = !trim;
    darkButton.setAttribute('aria-pressed', String(dark));
    if (facts.hidden) return;
    const ms = (v, digits = 0) => `${(+v || 0).toFixed(digits)} ms`;
    const rows = [
      [`To ${host()} and back`, ms(state.rtt, 1)],
      ['Sound in reserve', ms(state.bufferMs)],
      ['Speaker says it takes', ms(state.outLatencyMs)], // these two are not what is heard, and must not sound like it
      ['Player misses the clock by', ms(state.errorMs, 1)],
      ['Shortest delay', `${Math.round(state.needMs)} of ${ms(state.delay)}`],
      ['Lost pieces', `${state.lost}`],
      ['Connection', { direct: 'Same network', internet: 'Over the internet', relay: 'Through the relay' }[state.path] || 'Not known yet'],
      ['Format', state.codec === 'pcm' ? 'Uncompressed' : 'Opus'],
      ['Data used so far', `${(state.dataMB || 0).toFixed(state.dataMB >= 10 ? 0 : 1)} MB`], // on a mobile network it costs money
      ['Room', room],
    ];
    if (facts.childElementCount !== rows.length * 2) facts.replaceChildren(...rows.flatMap(() => [h('dt'), h('dd')]));
    rows.forEach(([label, value], i) => { put(facts.children[i * 2], label); put(facts.children[i * 2 + 1], value); });
  }

  // ---------------------------------------------------------------- "which one is it?"

  function show() {
    touch();
    setBig(bigText || state.name);
    navigator.vibrate?.([150, 100, 150]);
    // Below three flashes a second, which is where flashing begins to be dangerous for some people.
    const on = { opacity: 1 }, off = { opacity: 0 };
    flash.animate(calm.matches ? [on, { ...on, offset: .85 }, off]
      : [on, on, off, off, on, on, off, off, on, on, on, off].map(k => ({ ...k, easing: 'ease-in-out' })), { duration: 2800 });
  }

  // ---------------------------------------------------------------- rest

  function touch() {
    touched = performance.now();
    view.removeAttribute('data-dim');
  }

  // Slow housekeeping: dim a screen nobody touches, and move what stands still. All phones move by the same amount at
  // the same time, so the line through them stays one line.
  const rest = setInterval(() => {
    if (face === 'play' && !sheetOpen() && !invite.isOpen && performance.now() - touched > DIM_AFTER) view.dataset.dim = '';
    if (away) draw(); // no news arrives while it is lost, but the words change after a while
    const n = Math.floor(Date.now() / DRIFT_EVERY);
    const x = [0, 9, 4, -7, -10, -3, 6, 0][n % 8], y = [0, 5, -6, -9, 3, 9, -4, 7][n % 8];
    who.style.transform = `translate(${x}px, ${y}px)`;
    ember.style.transform = `translate(${x * 4}px, ${y * 9}px) scale(1.4)`;
  }, 5000);

  // The browser's own bars take the colour of the page.
  let painted = '';
  function paintGround() {
    const key = `${face} ${dark} ${view.dataset.note} ${state.color}`;
    if (key === painted) return;
    painted = key;
    const colour = face !== 'play' ? '' : dark ? '#000' : getComputedStyle(play).backgroundColor;
    if (theme) theme.content = colour || before.theme;
    document.body.style.backgroundColor = colour || before.ground;
  }

  const onkey = e => { if (e.key === 'Escape' && !plays.el.open) { openSheet(false); invite.close(); } };
  const onshow = () => { touch(); tick(); };
  const watch = new ResizeObserver(measure);
  view.addEventListener('pointerdown', touch);
  sheet.addEventListener('pointerdown', keepSheet);
  sheet.addEventListener('input', keepSheet);
  sheet.addEventListener('click', keepSheet);
  addEventListener('keydown', onkey);
  document.addEventListener('visibilitychange', onshow);

  const unsubscribe = session.subscribe(next => {
    state = next;
    if (next.identify > identified) show();
    identified = next.identify;
    if (size.w) draw();
  });
  watch.observe(view); // measures and draws for the first time
  watch.observe(now.el);
  if (wasTapped(state.room)) session.attach({}); // the tap on the start page was the one that counts
  document.fonts?.ready.then(() => { if (view.isConnected) measure(); });

  return {
    destroy() {
      unsubscribe();
      asked.destroy();
      plays.destroy();
      watch.disconnect();
      cancelAnimationFrame(raf);
      clearInterval(rest);
      clearInterval(ticking);
      for (const t of [hideTimer, graceTimer, hintTimer, longTimer]) clearTimeout(t);
      removeEventListener('keydown', onkey);
      document.removeEventListener('visibilitychange', onshow);
      if (theme) theme.content = before.theme;
      document.body.style.backgroundColor = before.ground;
      view.remove();
    },
  };
}

// Private windows may refuse storage; then the choice lasts as long as the page.
function read(key) { try { return localStorage.getItem(key); } catch { return null; } }
function write(key, value) { try { localStorage.setItem(key, value); } catch {} }
