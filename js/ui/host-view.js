// The page of the device that plays. It runs beside the sound engine and mostly in a background tab, so it draws only
// from requestAnimationFrame (which sleeps when nobody looks) and touches only what changed.
import { DELAY } from '../config.js';
import { deviceShape, h, hide, icon, put } from './bits.js';
import { mountTooltips } from './tooltip.js';

const HEARD = 0.0005;     // louder than this on a device = something comes out of it
const BAR_STEP = 11, BAR_GAP = 5; // px, in the strip
const TOGETHER = 15;      // ms between the first and the last sound that still pass for one: 5 m of air make as much
const ECHO = 40;          // from here on music is heard twice
const FRAME_MS = 32;      // the lights and the level are drawn about 30 times a second
const SPEAK_MS = 1600;    // how long a button says "Copied"
const OFFLINE_MS = 4000;  // finding the meeting point at the start takes a moment, that is no news
const ASK_MS = 4000;      // how long a button waits for the second click

const ROLES = [
  ['all', 'Everything'], ['left', 'Left'], ['center', 'Middle'], ['right', 'Right'],
  ['rear-left', 'Back left'], ['rear-right', 'Back right'], ['sub', 'Bass'],
];

// "In sync" is a promise to the ear, and only the microphone can make it. A device that is 'ok' keeps to the clock; how late
// its speaker is, nobody knows before the tuning. See about() and headline().
const STATES = {
  joining: 'Attaching',
  syncing: 'Getting in time',
  late: 'Falling behind',
  waiting: 'Tap the screen on this device',
  away: 'Gone, may come back',
};

const PATHS = { direct: 'Same network', internet: 'Over the internet', relay: 'Through the relay' };

const ms = v => (Number.isFinite(v) ? `${Math.abs(v) < 10 ? Math.abs(v).toFixed(1) : Math.round(Math.abs(v))} ms` : '–');
const signed = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v))} ms`;
const clockTime = v => {
  const s = Math.max(0, Math.floor((v || 0) / 1000));
  const m = Math.floor(s / 60);
  return m >= 60
    ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
    : `${m}:${String(s % 60).padStart(2, '0')}`;
};
const fill = (range) => {
  const share = (range.value - range.min) / (range.max - range.min || 1);
  range.style.setProperty('--fill', `${(share * 100).toFixed(1)}%`);
};
// A slider the person is holding must not be moved under the finger.
const setRange = (range, value) => {
  if (range.matches(':active')) return;
  if (+range.value !== value) range.value = value;
  fill(range);
};

// Real radio buttons, so arrow keys and screen readers work without any help.
function radios(label, name, options, onpick) {
  const inputs = {};
  const el = h('div', { class: 'hv-seg', role: 'radiogroup', 'aria-label': label },
    options.map(([value, title, sub]) => h('label', {},
      inputs[value] = h('input', { type: 'radio', name, value, onchange: () => onpick(value) }),
      h('span', {}, h('b', {}, title), sub && h('small', {}, sub)))));
  return { el, set(value) { if (inputs[value] && !inputs[value].checked) inputs[value].checked = true; } };
}

// Says something in place of its own label for a moment.
function speak(button, words) {
  const label = button.querySelector('.say') || button;
  button.dataset.label ??= label.textContent;
  label.textContent = words;
  clearTimeout(button.speaking);
  button.speaking = setTimeout(() => { label.textContent = button.dataset.label; }, SPEAK_MS);
}

// Two clicks for what cannot be taken back. Never confirm(): it stops the page, and with it the sound of everybody.
function sure(button, question, needed, act) {
  let asked = 0;
  const label = button.textContent;
  const reset = () => { clearTimeout(asked); asked = 0; button.textContent = label; button.classList.remove('asking'); };
  button.addEventListener('click', () => {
    if (asked || !needed()) { reset(); act(); return; }
    button.textContent = question;
    button.classList.add('asking');
    asked = setTimeout(reset, ASK_MS);
  });
  button.addEventListener('blur', () => { if (asked) reset(); });
}

export function mountHost(root, session, { goHome }) {
  let state = session.state;
  let choosing = false;     // the choice is open again while something plays
  let pending = null;       // the kind that is being opened right now
  let retry = null;         // what "try again" does after an error
  let selected = null;
  let opened = null;        // the device whose details are unfolded
  let silenced = false;     // the person says that this computer's own volume is at zero; no page can see that
  let asked = new Set();    // devices the microphone has listened to: no more asking to tune them
  let gone = false;
  const rows = new Map();

  // What reaches the ear, as far as anybody knows. ahead: this computer plays the original, that much before the others.
  // apart: so far apart the microphone heard them. plays: whose sound is ours to line up.
  let ear = { here: [], plays: [], ahead: 0, apart: 0 };
  function listen() {
    const { devices: all, delay, check } = state;
    const here = all.filter(d => d.state !== 'away');
    const original = all.some(d => d.original);
    if (!original) silenced = false;
    const apart = check?.step === 'done' ? Math.round(check.spreadMs) : 0;
    ear = {
      here, plays: here.filter(d => !d.original), ahead: original && !silenced ? Math.round(delay.ms) : 0,
      apart: apart > TOGETHER ? apart : 0,
    };
  }
  const isTuning = () => ['listening', 'playing'].includes(state.tuning?.step);

  const seen = {};
  const changed = (key, ...now) => {
    const before = seen[key];
    if (before && before.length === now.length && before.every((v, i) => Object.is(v, now[i]))) return false;
    seen[key] = now;
    return true;
  };

  // ---------------------------------------------------------------- what plays

  const leave = h('button', { class: 'hv-mark', type: 'button', 'data-tip': 'Back to the start' }, 'Unison');
  sure(leave, 'End for all?', () => !!state.source || state.devices.length > 1, goHome);

  const title = h('h1', { class: 'hv-title' });
  const sub = h('p', { class: 'hv-sub' });
  const inputPick = h('select', {
    class: 'hv-select', 'aria-label': 'Which input', hidden: true,
    onchange: () => choose('mic', { deviceId: inputPick.value }),
  });
  const control = (name, label, act) => h('button', {
    class: 'hv-round', type: 'button', 'aria-label': label, 'data-tip': label, onclick: () => state.source?.controls && act(state.source.controls),
  }, icon(name));
  const prev = control('prev', 'Previous', c => c.prev());
  const next = control('next', 'Next', c => c.next());
  const toggle = control('play', 'Play', c => (c.paused ? c.play() : c.pause()));
  const at = h('span', { class: 'num' });
  const total = h('span', { class: 'num' });
  const seek = h('input', {
    type: 'range', min: 0, max: 1, step: 500, 'aria-label': 'Position',
    oninput() { fill(seek); put(at, clockTime(+seek.value)); },
    onchange() { state.source?.controls?.seek(+seek.value); place = { raw: null, base: +seek.value, t: performance.now() }; },
  });
  const transport = h('div', { class: 'hv-transport', hidden: true }, prev, toggle, next, at, seek, total);
  const watch = h('button', { class: 'btn', type: 'button', hidden: true, onclick: openCinema }, 'Watch here in sync');
  const change = h('button', { class: 'btn', type: 'button', onclick: () => { choosing = !choosing; render(); if (choosing) firstPick()?.focus(); } }, 'Change');
  const stop = h('button', { class: 'btn', type: 'button', onclick: () => { choosing = false; session.stopSource(); } }, 'Stop');
  const buttons = h('div', { class: 'hv-does' }, watch, change, stop);
  const flow = h('b');
  const flowSub = h('small');
  const strip = h('canvas');
  const pen = strip.getContext('2d');
  // The words about the source have the whole width of the strip, so they stay on one line whatever they say.
  const head = h('header', { class: 'hv-head' },
    leave, title,
    h('div', { class: 'hv-side' }, inputPick, buttons),
    h('div', { class: 'hv-flow' }, h('p', { 'aria-live': 'polite' }, flow, flowSub), h('div', { class: 'hv-wave' }, sub, transport, strip)));

  // Position of a file between two states: the engine need not report every second for the clock to move.
  let place = { raw: null, base: 0, t: 0 };
  function position(c) {
    if (c.position !== place.raw) place = { raw: c.position, base: c.position || 0, t: performance.now() };
    const p = place.base + (c.paused ? 0 : performance.now() - place.t);
    return Math.min(p, c.duration || p);
  }
  function drawPosition() {
    const c = state.source?.controls;
    if (!c || seek.matches(':active')) return;
    const p = position(c);
    const second = Math.floor(p / 1000);
    if (!changed('position', second, c.duration)) return;
    put(at, clockTime(p));
    seek.setAttribute('aria-valuetext', clockTime(p));
    seek.value = p;
    fill(seek);
  }

  function aboutSource(s) {
    if (s.kind === 'tab' && s.localMuted) return 'The tab itself is silent. This computer plays it from here, together with the others.';
    if (s.kind === 'tab') return silenced ? 'Only the others play. This computer stays at zero.' : 'This computer plays the original at once, the others play it later.';
    if (s.kind === 'mic') return 'Straight from the input. If it howls, move the microphone away from the devices.';
    if (s.kind === 'test') return 'One knock from everybody at once. If it stutters, somebody is off.';
    return 'Your own file.';
  }

  function drawHead() {
    const s = state.source;
    if (changed('head', s?.title, s?.kind, s?.localMuted, state.phase, s?.controls?.title, silenced)) {
      put(title, s ? s.controls?.title || s.title : 'What should everyone hear?');
      head.classList.toggle('ask', !s);
      const quiet = state.phase === 'paused' && !s?.controls;
      put(sub, !s ? '' : !quiet ? aboutSource(s)
          : 'Press play over there.');
    }
    drawFlow();
    const c = s?.controls;
    hide(transport, !c);
    hide(sub, !s || c);
    if (c && changed('controls', c.paused, c.duration, c.index, c.count)) {
      toggle.replaceChildren(icon(c.paused ? 'play' : 'pause'));
      toggle.setAttribute('aria-label', c.paused ? 'Play' : 'Pause');
      toggle.dataset.tip = c.paused ? 'Play' : 'Pause';
      seek.max = c.duration || 1;
      seek.disabled = !c.duration;
      put(total, c.duration ? clockTime(c.duration) : '');
      hide(prev, !(c.count > 1));
      hide(next, !(c.count > 1));
      seen.position = null;
    }
    drawPosition();
    hide(watch, !s?.hasVideo || ear.ahead); // the picture waits for the others, this computer's sound does not
    hide(change, !s);
    hide(stop, !s);
    put(change, choosing ? 'Keep this' : 'Change');
    if (changed('inputs', s?.kind)) listInputs(s?.kind === 'mic');
  }

  // Does it arrive here, does it go out, and does it come out over there? The last one is what the devices themselves say.
  function drawFlow() {
    const { source, phase, devices: all } = state;
    const to = all.filter(d => !d.self && ['ok', 'late', 'syncing'].includes(d.state));
    const plays = to.filter(d => d.level > HEARD).length;
    if (!changed('flow', !!source, phase, to.length, plays, isTuning())) return;
    const [big, small] = seen.flow[4] ? ['Quiet for the tuning', 'The music goes on after it']
      : phase !== 'live' ? ['No sound comes in', 'So nothing goes out']
        : !to.length ? ['Sound comes in', 'Nobody is attached yet']
          : [`Sending to ${to.length} ${to.length === 1 ? 'device' : 'devices'}`,
            plays === to.length ? (plays === 1 ? 'It comes out there' : 'It comes out on all of them')
              : plays ? `It comes out on ${plays} of them` : 'Nothing comes out there yet'];
    put(flow, big);
    put(flowSub, small);
    head.classList.toggle('flowing', phase === 'live');
  }

  // The outgoing sound from bass to treble, on the line under the title.
  let bars = new Float32Array(0);
  function drawStrip(isLive) {
    const { clientWidth: w, clientHeight: tall } = strip;
    if (!w) return;
    const ratio = devicePixelRatio;
    if (strip.width !== Math.round(w * ratio) || strip.height !== Math.round(tall * ratio)) {
      strip.width = Math.round(w * ratio);
      strip.height = Math.round(tall * ratio);
    }
    const n = Math.max(12, Math.floor((w + BAR_GAP) / BAR_STEP));
    if (bars.length !== n) bars = new Float32Array(n);
    if (isLive) session.bands(bars); else bars.fill(0);
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    pen.clearRect(0, 0, w, tall);
    const step = (w + BAR_GAP) / n;
    pen.fillStyle = isLive ? '#EFEDE8' : '#3C4148';
    for (let i = 0; i < n; i++) {
      const high = 2 + bars[i] * (tall - 2);
      pen.fillRect(i * step, tall - high, step - BAR_GAP, high);
    }
  }

  // A record player hangs on another input than the built-in microphone. Names exist only once the microphone is allowed.
  async function listInputs(wanted) {
    inputPick.hidden = true;
    if (!wanted || !navigator.mediaDevices?.enumerateDevices) return;
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const inputs = all.filter(d => d.kind === 'audioinput' && d.label);
    if (gone || inputs.length < 2 || state.source?.kind !== 'mic') return;
    inputPick.replaceChildren(...inputs.map(d => h('option', { value: d.deviceId }, d.label)));
    inputPick.value = (inputs.find(d => d.label === state.source.title) || inputs[0]).deviceId;
    inputPick.hidden = false;
  }

  // ---------------------------------------------------------------- the choice

  const files = h('input', {
    type: 'file', multiple: true, accept: 'audio/*,video/*', hidden: true,
    onchange() { if (files.files.length) playFiles([...files.files]); files.value = ''; },
  });

  // [id, icon, name, words, what this computer does meanwhile, true = it must be silent]
  function choices() {
    const { can } = state;
    const list = [];
    if (can.tab && can.tabMute) list.push(['tab', 'tab', 'A browser tab', 'Spotify on the web, YouTube, SoundCloud, anything. This computer and all the others play it together.', 'plays along']);
    list.push(['file', 'file', 'Your own files', can.tab ? 'Songs or a film. You can also drop them anywhere on this page.' : 'Songs or a film from this device.', 'plays along']);
    if (can.mic) list.push(['mic', 'mic', 'Microphone or line-in', 'A record player, an instrument, a mixer. Keep a microphone away from the devices.', 'plays along']);
    list.push(['test', 'test', 'A test beat', 'Hear at once whether everybody is together.', 'plays along']);
    return list;
  }

  const picks = h('div', { class: 'hv-picks' });
  const pickNote = h('p', { class: 'hv-small', hidden: true }, 'To play a browser tab, open this page in Chrome or Edge on a computer.');
  const instead = h('h2', {}, 'What should it be instead?');
  // Said before the click, because afterwards it is an echo: which of these can this computer itself play along with?
  const hereLabel = h('p', { class: 'hv-herelabel', 'aria-hidden': 'true' }, 'This computer');
  const choice = h('section', { class: 'hv-choice', 'aria-label': 'What to play' }, instead, hereLabel, picks, pickNote, files);
  const firstPick = () => picks.querySelector('button');

  function drawChoice() {
    if (changed('can', state.can.tab, state.can.tabMute, state.can.mic)) {
      picks.replaceChildren(...choices().map(([id, art, name, words, here, silent]) => h('button', {
        type: 'button', 'data-pick': id, onclick: () => pick(id),
      }, icon(art, 34), h('b', {}, name), h('span', {}, words),
      state.can.tab && h('em', { class: silent ? 'silent' : '' }, icon(silent ? 'mute' : 'sound', 20), h('span', {}, h('i', {}, 'This computer '), here)))));
      pickNote.hidden = state.can.tab;
      hereLabel.hidden = !state.can.tab;
      seen.pending = null;
    }
    if (changed('pending', pending)) {
      for (const b of [...picks.children, pickTab]) {
        b.classList.toggle('busy', b.dataset.pick === pending);
        b.setAttribute('aria-busy', b.dataset.pick === pending);
      }
    }
  }

  function pick(id) {
    if (id === 'file') files.click();
    else if (id === 'tab') choose('tab', { surface: 'browser' }, id);
    else choose(id);
  }

  async function choose(kind, options = {}, id = kind) {
    retry = () => choose(kind, options, id);
    pending = id;
    render();
    try {
      await session.chooseSource(kind, options);
      if (state.source && !state.error) choosing = false;
    } catch { /* the session puts it into state.error */ } finally {
      pending = null;
      if (!gone) render();
    }
  }

  const playFiles = list => choose('file', { file: list[0], files: list });

  // ---------------------------------------------------------------- what went wrong

  const wrongTitle = h('b');
  const wrongText = h('p');
  const wrongDo = h('button', { class: 'btn', type: 'button' });
  const wrong = h('div', { class: 'hv-wrong', role: 'alert', hidden: true },
    h('div', {}, wrongTitle, wrongText),
    h('div', { class: 'hv-does' }, wrongDo,
      h('button', { class: 'btn quiet', type: 'button', onclick: () => session.dismissError() }, 'Close')));

  const pickFiles = () => { session.dismissError(); files.click(); };
  const again = label => [label, () => { session.dismissError(); retry?.(); }];
  const WRONG = {
    'capture-denied': () => ['Nothing was shared.',
      'Pick the tab with the music in Chrome’s window, then press Share.', again('Try again')],
    'no-audio': () => ['The picture came, the sound did not.',
      'Switch on “Also share tab audio” at the bottom of Chrome’s window, then press Share.', again('Share again')],
    'not-a-tab': () => ['That was a window, not a tab.',
      'Only a browser tab can be held back, so that everybody hears it at the same moment. Open the music in a tab of this browser, Spotify too: open.spotify.com.', again('Pick a tab')],
    'mic-denied': () => ['The microphone is blocked.',
      'Click the small icon to the left of the address, allow the microphone, then try again.', again('Try again')],
    'mic-missing': () => ['No microphone was found.', 'Plug one in, or a cable into the line input, then try again.', again('Try again')],
    'file-unsupported': () => ['This browser cannot play that file.',
      'MP3, M4A, WAV, FLAC and MP4 work everywhere.', ['Pick another', pickFiles]],
    'capture-unsupported': () => ['This browser cannot pass its sound on.',
      'Open this page in Chrome or Edge on a computer, or play your own files here.', ['Play own files', pickFiles]],
  };

  function drawWrong() {
    const e = state.error;
    if (!changed('error', e?.code, e?.message)) return;
    wrong.hidden = !e;
    if (!e) return;
    const [headline, words, [label, act]] = WRONG[e.code]?.() || ['That did not work.', e.message || 'Try it once more.', again('Try again')];
    put(wrongTitle, headline);
    put(wrongText, words);
    put(wrongDo, label);
    wrongDo.onclick = act;
    wrongDo.hidden = act !== pickFiles && !retry;
  }

  // ---------------------------------------------------------------- how to attach

  const qr = h('div', { class: 'hv-qr', role: 'img', 'aria-label': 'QR code that opens this room on a phone' });
  const code = h('p', { class: 'hv-code' });
  const address = h('b');
  const copy = h('button', {
    class: 'btn', type: 'button',
    async onclick() {
      try { await navigator.clipboard.writeText(state.link); speak(copy, 'Copied'); } catch { speak(copy, 'Not allowed'); }
    },
  }, 'Copy link');
  const share = navigator.share && h('button', {
    class: 'btn', type: 'button',
    onclick: () => navigator.share({ title: 'Unison', url: state.link }).catch(() => {}),
  }, 'Send');
  const fresh = h('button', { class: 'btn quiet', type: 'button', 'data-tip': 'The old code stops working and everybody has to attach again' }, 'New code');
  sure(fresh, 'Cut all off?', () => state.devices.length > 1, () => session.newRoom());
  const offline = h('p', { class: 'hv-offline', role: 'status', hidden: true },
    'Nobody new can attach right now: the meeting point does not answer. It keeps trying. Whoever is attached stays.');
  const attach = h('section', { class: 'hv-attach', 'aria-label': 'Attach a device' },
    qr, code,
    h('p', { class: 'hv-how' }, 'Point a phone’s camera at it, or open ', address, ' and type the code.'),
    offline,
    h('div', { class: 'hv-links' }, copy, share, fresh));

  let offlineTimer = 0;
  async function drawAttach() {
    if (changed('up', state.signal.up > 0)) {
      const cut = yes => { offline.hidden = !yes; attach.classList.toggle('cut', yes); };
      clearTimeout(offlineTimer);
      if (state.signal.up) cut(false); else offlineTimer = setTimeout(cut, OFFLINE_MS, true);
    }
    if (!changed('link', state.link, state.room)) return;
    const { link, room } = state;
    code.replaceChildren(...[...room].map(c => h('span', { 'aria-hidden': 'true' }, c)), h('span', { class: 'sr-only' }, `Code ${[...room].join(' ')}`));
    put(address, link.replace(/^https?:\/\//, '').replace(/#.*$/, '').replace(/\/$/, ''));
    try {
      const { qrSvg } = await import('./qr.js');
      if (!gone && state.link === link) { qr.innerHTML = qrSvg(link); qr.classList.add('ready'); }
    } catch { /* the code and the address are enough to get in */ }
  }

  // ---------------------------------------------------------------- the delay

  const delayMs = h('span', { class: 'num' });
  const delayWords = h('p', { class: 'hv-small' });
  const delayMode = radios('Delay', 'hv-delay', [['auto', 'Auto'], ['music', 'Music'], ['film', 'Film'], ['manual', 'By hand']],
    mode => (mode === 'manual' ? session.setDelay('manual', state.delay.ms) : session.setDelay(mode)));
  const delaySlider = h('input', {
    type: 'range', min: DELAY.min, max: DELAY.max, step: 10, 'aria-label': 'Delay in milliseconds', hidden: true,
    oninput() { fill(delaySlider); session.setDelay('manual', +delaySlider.value); },
  });
  const delay = h('section', { class: 'hv-delay', 'aria-labelledby': 'hv-delay-h' },
    h('h2', { id: 'hv-delay-h' }, h('span', { 'data-tip': 'Everybody waits this long, so everybody plays at the same moment' }, 'Delay'), delayMs),
    delayMode.el, delaySlider, delayWords);

  function aboutDelay({ mode, ms: value, needMs }) {
    if (value < needMs) {
      const need = d => d.needMs - (d.trim || 0);
      const slow = state.devices.filter(d => d.state !== 'away').sort((a, b) => need(b) - need(a))[0];
      const [who, much] = slow && need(slow) > value ? [slow.name, need(slow)] : ['The slowest device', needMs];
      return `Too short: ${who} needs ${Math.ceil(much)} ms.${mode === 'auto' ? '' : ' Auto takes care of that.'}`;
    }
    // Mobile networks may need this much. It sounds alarming and is harmless, so say what it means.
    if (value >= 750) return `Everything reacts ${value >= 1500 ? 'two seconds' : 'a second'} later, the music stays together.`;
    if (mode === 'auto') return 'Recommended. As short as every device can manage.';
    if (mode === 'film' || value <= 120) return 'Sound follows the picture closely. Needs a good connection.';
    if (value < 250) return 'Fine for music. In a film, lips and voices drift apart.';
    return 'Survives a bad connection. Too long for films, unless you watch here in sync.';
  }

  function drawDelay() {
    const d = state.delay;
    delayMode.set(d.mode);
    put(delayMs, `${Math.round(d.ms)} ms`);
    put(delayWords, aboutDelay(d));
    hide(delaySlider, d.mode !== 'manual');
    setRange(delaySlider, d.ms);
  }

  // ---------------------------------------------------------------- the room

  const layout = radios('Who plays what', 'hv-layout', [
    ['party', 'Party', 'Everyone plays everything'], ['surround', 'Surround', 'By where they stand'],
  ], value => session.setLayout(value));
  const slot = h('div', { class: 'room-slot', id: 'room-slot' });
  let map = null;
  import('./room-map.js').then(({ createRoomMap }) => {
    if (gone) return;
    map = createRoomMap(slot, {
      onmove: (id, at) => session.setDevice(id, at),
      onrole: (id, role) => session.setDevice(id, { role }),
      onselect: select,
      levels: () => session.levels(),
    });
    seen.map = null;
    render();
  }).catch(() => {
    slot.classList.add('missing');
    slot.append(h('p', {}, 'The picture of the room did not load. The sound does not need it.'));
  });

  const tuneButton = h('button', { class: 'btn', type: 'button', onclick: tune }, icon('mic', 20), h('span', { class: 'say' }, 'Tune with the microphone'));
  const checkButton = h('button', { class: 'btn', type: 'button', onclick: checkByEar, 'data-tip': 'The microphone listens to the music and says how far apart it arrives' },
    h('span', { class: 'say' }, 'Check by ear'));
  const tuneWords = h('p', { class: 'hv-small', 'aria-live': 'polite' });
  const marks = h('div', { class: 'hv-marks', 'aria-hidden': 'true', hidden: true });
  const tuneStop = h('button', { class: 'btn quiet', type: 'button', onclick: () => (isTuning() ? session.cancelTuning() : session.dismissTuning()) });
  const tuning = h('div', { class: 'hv-tune' }, h('div', { class: 'hv-does' }, tuneButton, checkButton, tuneStop), h('div', { class: 'hv-heard' }, marks, tuneWords));
  const room = h('section', { class: 'hv-room', 'aria-label': 'The room' }, layout.el, slot, tuning);

  const TUNE_FAILED = {
    'too-noisy': 'It is too loud here to hear the clicks. Try again when it is quieter.',
    'mic-denied': 'The microphone is blocked. Click the small icon to the left of the address and allow it.',
    'mic-missing': 'No microphone was found on this device.',
  };
  const CHECK_FAILED = { ...TUNE_FAILED, 'too-quiet': 'No music was heard. Turn it up, or lay this device closer.' };

  function tune() {
    session.tune().catch(() => speak(tuneButton, 'Did not start'));
  }
  function checkByEar() {
    if (state.tuning) session.dismissTuning();
    session.checkByEar().catch(() => speak(checkButton, 'Did not start'));
  }

  // What the microphone says about one device. It stands in that device's row until the tuning is closed.
  function tuned(id) {
    const t = state.tuning;
    if (!t) return '';
    if (t.step === 'playing' && t.id === id) return 'Clicking now';
    const r = t.results?.[id];
    if (t.step !== 'done' || !r) return '';
    if (!r.heard) return 'Not heard';
    // The microphone's own delay is in every number, so only the distance to the first one means something.
    const first = Math.min(...Object.values(t.results).filter(o => o.heard).map(o => o.offsetMs));
    const off = Math.round(r.offsetMs - first);
    return off ? `Was ${off} ms late` : 'Was on time';
  }

  const ready = () => ear.plays.filter(d => d.state === 'ok' || d.state === 'late');
  // Ask for the tuning only while it is what helps next, and never again for a device the microphone has listened to.
  const wantsTuning = () => !state.tuning && state.can.mic && !ear.ahead && ready().length > 1
    && (ear.apart > 0 || (state.check?.step !== 'done' && ready().some(d => !d.tuned && !asked.has(d.id))));

  function drawTuning() {
    const t = state.tuning, c = t ? null : state.check;
    if (t?.step === 'done') for (const id of Object.keys(t.results)) asked.add(id);
    const count = ready().length, lead = wantsTuning();
    const audible = ear.here.filter(d => (d.original ? ear.ahead : !d.muted) && ['ok', 'late', 'syncing'].includes(d.state)).length;
    const allTuned = ready().every(d => d.tuned);
    if (!changed('tuning', t, c, count, audible, allTuned, lead, state.can.mic, state.phase, ear.ahead > 0)) return;
    const running = isTuning();
    const over = !!t && !running;
    const checking = c?.step === 'listening';
    tuning.className = `hv-tune ${running || checking ? 'running' : over || c ? 'over' : ''}`;
    tuneButton.hidden = running;
    tuneButton.disabled = checking || (!t && (count < 2 || !state.can.mic));
    tuneButton.classList.toggle('primary', lead);
    put(tuneButton.lastChild, over || (count > 1 && allTuned) ? 'Tune again' : 'Tune with the microphone');
    checkButton.hidden = running || !session.checkByEar;
    checkButton.disabled = checking || audible < 2 || state.phase !== 'live' || !state.can.mic;
    put(checkButton.firstChild, checking ? 'Listening' : c ? 'Check again' : 'Check by ear');
    tuneStop.hidden = !t;
    put(tuneStop, over ? 'Close' : 'Cancel');
    marks.hidden = c?.step !== 'done';
    if (!marks.hidden) drawMarks(c);
    put(tuneWords, t ? aboutTuning(t) : c ? aboutCheck(c)
      : !state.can.mic ? 'This device has no microphone to listen with.'
        : count < 2 ? `Once ${ear.plays.length < ear.here.length ? 'two others are' : 'a second device is'} here, the microphone can line them all up.`
          : ear.ahead ? 'Before you tune: pause the music. This computer plays it straight and would drown the clicks.'
            : allTuned ? 'Tuned in this room. Do it again when somebody moves far.'
              : 'Lay this device where you sit. It hears how late each speaker is and lines them all up.');
  }

  function aboutTuning(t) {
    const name = state.devices.find(d => d.id === t.id)?.name;
    const results = Object.values(t.results || {});
    const missed = results.filter(r => !r.heard).length;
    return t.step === 'listening' ? 'Listening. Quiet, please.'
      : t.step === 'playing' ? `${name || 'A device'} is clicking, ${t.done + 1} of ${t.total}`
        : t.step === 'failed' ? TUNE_FAILED[t.message] || 'That did not work. Try it once more.'
          : missed && missed === results.length ? 'None of them was heard. Turn them up, or lay this device closer.'
            : missed ? `${missed === 1 ? 'One was' : `${missed} were`} not heard: turn it up or bring it closer. The others are lined up.`
              : 'All lined up. Do it again when somebody moves far.';
  }

  function aboutCheck(c) {
    if (c.step === 'listening') return 'Listening to the music. Let it play.';
    if (c.step === 'failed') return CHECK_FAILED[c.message] || 'That did not work. Try it once more.';
    if (c.parts.length < 2) return 'Heard as one sound. Nothing comes late.';
    const by = Math.round(c.spreadMs);
    if (by <= TOGETHER) return `Heard as one sound, ${by} ms apart.`;
    if (by < ECHO) return `${by} ms apart: close, but not one sound.`;
    return `${by} ms apart: that is the echo${ear.ahead ? '. It comes from this computer.' : ' you hear.'}`;
  }

  // Every copy the microphone heard, one stroke each, from the first to the last. One stroke = one sound.
  function drawMarks({ parts, spreadMs }) {
    const wide = 132, tall = 34, most = Math.max(80, spreadMs * 1.04);
    const strokes = parts.map(p => {
      const high = Math.max(5, p.level * (tall - 2));
      return `<rect x="${(1 + p.ms / most * (wide - 5)).toFixed(1)}" y="${(tall - 1 - high).toFixed(1)}" width="3" height="${high.toFixed(1)}"/>`;
    });
    marks.innerHTML = `<svg width="${wide}" height="${tall}" viewBox="0 0 ${wide} ${tall}" preserveAspectRatio="none"><path d="M0 ${tall - .5}H${wide}"/>${strokes.join('')}</svg>`;
  }

  // ---------------------------------------------------------------- the devices

  const count = h('h2', { class: 'hv-count' });
  const countWords = h('span');
  const countDo = h('button', { class: 'hv-link', type: 'button', onclick: tune }, 'Tune now');
  const countSub = h('p', { class: 'hv-stage' }, countWords, ' ', countDo);
  const list = h('ul', { class: 'hv-list' });

  // The whole computer is shared, so it plays the original while the others play the copy. Two ways out, right where the
  // page says so.
  const twice = h('p');
  const pickTab = h('button', { class: 'btn primary', type: 'button', 'data-pick': 'tab', onclick: () => pick('tab') }, 'Pick that tab');
  const wayTab = h('li', {}, h('div', {}, h('b', {}, 'Use a browser tab'),
    h('p', {}, 'Play Spotify at ', h('a', { href: 'https://open.spotify.com', target: '_blank', rel: 'noopener' }, 'open.spotify.com'))), pickTab);
  const waySilent = h('li', {}, h('div', {}, h('b', {}, 'Let only the others play'),
    h('p', {}, 'Turn this computer’s volume to zero, not the one in Spotify')),
  h('button', { class: 'btn', type: 'button', onclick: () => { silenced = true; render(); } }, 'It is at zero'));
  const aheadBox = h('div', { class: 'hv-ahead', hidden: true }, twice, h('ul', {}, wayTab, waySilent));
  const hushed = h('p', { class: 'hv-stage', hidden: true }, 'This computer’s volume is at zero. ',
    h('button', { class: 'hv-link', type: 'button', onclick: () => { silenced = false; render(); } }, 'Not any more'));
  const alone = h('p', { class: 'hv-alone', hidden: true }, 'Nobody else yet. Every phone that attaches gets its own colour and lights up in it.');
  const devices = h('section', { class: 'hv-devices', 'aria-label': 'Devices' },
    h('div', { class: 'hv-verdict', 'aria-live': 'polite' }, count, countSub, hushed),
    aheadBox,
    h('div', { class: 'hv-row hv-labels', 'aria-hidden': 'true' },
      h('span', { class: 'c-name' }, 'Device'), h('span', { class: 'c-role' }, 'Plays'), h('span', { class: 'c-vol' }, 'Volume')),
    list, alone);

  function select(id) {
    if (selected === id) return;
    selected = id;
    rows.get(id)?.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    render();
  }

  // Getting in time → keeps time → in sync, tuned here. The last one only when nothing speaks against it.
  function about(d) {
    if (d.original) return silenced ? 'Volume at zero' : 'Plays the original';
    if (d.state !== 'ok') return STATES[d.state];
    if (d.muted) return 'Muted';
    const doubt = ear.ahead || ear.apart || ear.plays.length < 2;
    if (d.self) return doubt ? 'This device' : d.tuned ? 'This device, tuned here' : 'This device, not tuned yet';
    return doubt ? 'Keeps time' : d.tuned ? 'In sync, tuned here' : 'Keeps time, not tuned yet';
  }

  // The large words over the list, and the line under them.
  function headline() {
    const { here, plays, ahead, apart } = ear;
    if (ahead) return [`This computer ${here.length > 1 ? 'is' : 'will be'} ${ahead} ms ahead`, ''];
    if (here.length === 1) return [silenced ? 'Nobody plays yet' : 'Only this device', ''];
    const good = plays.filter(d => d.state === 'ok');
    if (!good.length) return ['Getting in time', ''];
    if (plays.length === 1) return [`Only ${plays[0].name} plays`, ''];
    if (apart) return [`Heard ${apart} ms apart`, 'Measured by the microphone.'];
    const untuned = good.filter(d => !d.tuned);
    const does = !untuned.length ? 'in sync' : good.length === 1 ? 'keeps time' : 'keep time';
    const who = silenced ? ' others' : '';
    return [
      good.length < plays.length ? `${good.length} of ${plays.length}${who} ${does}`
        : good.length === 2 ? `Both${who} ${does}` : `All ${good.length}${who} ${does}`,
      !untuned.length ? 'Tuned in this room.'
        : untuned.length === good.length ? 'Not tuned yet: a speaker may still be late.'
          : untuned.length === 1 ? `${untuned[0].name} is not tuned yet.` : `${untuned.length} of them are not tuned yet.`,
    ];
  }

  // Only what really sounds moves: here what this page plays, over there what the device reports.
  const sounds = d => state.phase === 'live' && (d.original ? !silenced : d.self ? !d.muted && !isTuning() : d.level > HEARD);

  function makeRow(id) {
    let d = null;             // as last drawn; what a click builds on is now()
    const now = () => state.devices.find(o => o.id === id);
    let said = '';
    let details = null;
    const flash = () => {
      session.identify(id);
      shape.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.35)' }, { transform: 'scale(1)' }], { duration: 420, iterations: 3 });
    };
    const shape = deviceShape('phone');
    const light = shape.firstChild;
    const find = h('button', { class: 'hv-find', type: 'button', onclick: flash }, shape);
    const name = h('button', { class: 'hv-name', type: 'button', 'data-tip': 'Rename', onclick: rename });
    const words = h('span');
    const ears = h('span', { class: 'hv-ears', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'));
    const role = h('select', { class: 'hv-select', onchange: () => session.setDevice(id, { role: role.value }) },
      ROLES.map(([value, label]) => h('option', { value }, label)));
    const mute = h('button', { class: 'hv-round', type: 'button', onclick: () => session.setDevice(id, { muted: !now().muted }) });
    const volume = h('input', {
      type: 'range', min: 0, max: 1, step: .01,
      oninput() { fill(volume); session.setDevice(id, now().muted ? { gain: +volume.value, muted: false } : { gain: +volume.value }); },
    });
    const sound = h('div', { class: 'c-vol' }, mute, volume);
    const more = h('button', { class: 'hv-round hv-more', type: 'button', 'aria-expanded': 'false', onclick() { opened = opened === id ? null : id; render(); } }, icon('down', 22));
    const line = h('div', { class: 'hv-row' }, find,
      h('div', { class: 'c-name' }, name, h('span', { class: 'hv-state' }, ears, words)),
      h('div', { class: 'c-role' }, role), sound, more);
    const el = h('li', { onclick(e) { if (!e.target.closest('button, input, select, .hv-details')) select(id); } }, line);

    function rename() {
      const field = h('input', { class: 'hv-rename', type: 'text', maxlength: 32, 'aria-label': 'Name of this device' });
      field.value = d.name;
      let open = true;
      const close = keep => {
        if (!open) return;
        open = false;
        const text = field.value.trim();
        field.replaceWith(name);
        if (keep && text && text !== d.name) session.setDevice(id, { name: text });
      };
      field.addEventListener('blur', () => close(true));
      field.addEventListener('keydown', e => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault(); // or the same Enter would press the button that comes back
        close(e.key === 'Enter');
        name.focus();
      });
      name.replaceWith(field);
      field.select();
    }

    function makeDetails() {
      const fact = (label, wide, tip) => {
        const v = h('dd', { class: 'num' });
        return [h('div', { class: wide }, h('dt', {}, tip ? h('span', { 'data-tip': tip }, label) : label), v), v];
      };
      // The last two are the device's own word. Neither of them is what is heard, and they must not look like it.
      const facts = {
        path: fact('Connected', 'wide'), rtt: fact('Round trip'), jitter: fact('Jitter'),
        need: fact('Needs'), buffer: fact('In store'), lost: fact('Packets lost', 'wide'),
        off: fact('Player misses the clock by', 'wide', 'The player’s own count. How late the speaker is, only the microphone can tell.'),
        out: fact('Speaker lag it reports', 'wide', 'What the device says about itself. Bluetooth often adds more than that.'),
      };
      const trim = h('input', {
        type: 'range', min: -400, max: 400, step: 1, 'aria-label': 'Shift by hand in milliseconds',
        oninput() { fill(trim); put(trimMs, signed(+trim.value)); session.setDevice(id, { trim: +trim.value }); },
      });
      const trimMs = h('span', { class: 'num' });
      const step = by => session.setDevice(id, { trim: Math.round(now().trim) + by });
      const trimWords = h('span', { class: 'hv-small' });
      const remove = h('button', { class: 'btn', type: 'button' }, 'Remove');
      sure(remove, 'Really remove?', () => true, () => session.kick(id));
      const box = h('div', { class: 'hv-details' },
        h('dl', {}, Object.values(facts).map(f => f[0])),
        h('div', { class: 'hv-trim' },
          h('span', {}, 'Shift by hand ', trimWords),
          h('div', {},
            h('button', { class: 'hv-round', type: 'button', 'aria-label': '1 ms earlier', 'data-tip': '1 ms earlier', onclick: () => step(-1) }, icon('minus', 20)),
            trim,
            h('button', { class: 'hv-round', type: 'button', 'aria-label': '1 ms later', 'data-tip': '1 ms later', onclick: () => step(1) }, icon('plus', 20)),
            trimMs)),
        !d.self && h('div', { class: 'hv-does' },
          h('button', { class: 'btn', type: 'button', onclick: flash }, 'Make it flash'), remove));
      return {
        box,
        update() {
          put(facts.rtt[1], d.self ? '–' : ms(d.rtt));
          put(facts.jitter[1], d.self ? '–' : ms(d.jitter));
          put(facts.buffer[1], ms(d.bufferMs));
          put(facts.out[1], ms(d.outLatencyMs));
          put(facts.need[1], ms(d.needMs));
          put(facts.lost[1], String(d.lost ?? 0));
          put(facts.off[1], d.state === 'ok' || d.state === 'late' ? ms(d.errorMs) : '–');
          put(facts.path[1], d.self ? 'This device itself' : `${PATHS[d.path] || 'Finding out'}, ${d.codec === 'pcm' ? 'PCM' : 'Opus'}`);
          put(trimMs, signed(d.trim));
          put(trimWords, d.tuned ? 'set by the microphone' : d.trim < 0 ? 'plays earlier' : d.trim > 0 ? 'plays later' : '');
          setRange(trim, d.trim);
        },
      };
    }

    return {
      el, light,
      get device() { return d; },
      update(next, isOpen, result) {
        const fold = isOpen !== !!details;
        // These hang on the others and on the tuning too, not only on this device.
        if (said !== result) {
          said = result;
          el.classList.toggle('told', !!result);
          el.classList.toggle('clicking', result === 'Clicking now');
        }
        put(words, result || about(next));
        el.classList.toggle('sounds', sounds(next));
        el.classList.toggle('muted', next.original ? silenced : next.muted);
        if (next === d && !fold) return;
        const was = d;
        d = next;
        if (!was) { find.disabled = d.self; if (!d.self) find.dataset.tip = 'Make it flash'; }
        if (was?.kind !== d.kind) shape.className = `shape shape-${d.kind}`;
        if (was?.color !== d.color) el.style.setProperty('--device', d.color);
        if (was?.name !== d.name) {
          put(name, d.name);
          find.setAttribute('aria-label', `Make ${d.name} flash`);
          volume.setAttribute('aria-label', `Volume of ${d.name}`);
          role.setAttribute('aria-label', `What ${d.name} plays`);
          more.setAttribute('aria-label', `Details of ${d.name}`);
        }
        if (was?.state !== d.state) el.dataset.state = d.state;
        if (was?.muted !== d.muted || was?.original !== d.original) {
          el.classList.toggle('original', !!d.original);
          mute.disabled = volume.disabled = !!d.original; // our copy on top of the original would be an echo in one speaker
          if (d.original) sound.dataset.tip = 'This computer plays the original. Its own volume keys are what counts.'; else delete sound.dataset.tip;
          mute.replaceChildren(icon(d.muted ? 'mute' : 'sound', 20));
          mute.setAttribute('aria-pressed', d.muted);
        }
        if (was?.muted !== d.muted || was?.name !== d.name) mute.setAttribute('aria-label', `Mute ${d.name}`);
        if (was?.gain !== d.gain) setRange(volume, d.gain);
        if (was?.role !== d.role) role.value = d.role;
        if (fold) {
          more.setAttribute('aria-expanded', isOpen);
          el.classList.toggle('open', isOpen);
          if (isOpen) { details = makeDetails(); el.append(details.box); } else { details.box.remove(); details = null; }
        }
        details?.update();
        if (fold && isOpen) el.scrollIntoView({ block: 'nearest' });
      },
    };
  }

  function drawDevices() {
    const { devices: all } = state;
    if (changed('devices', all, opened, selected, state.tuning, state.phase, ear.ahead, ear.apart, silenced)) {
      const ids = new Set(all.map(d => d.id));
      for (const [id, row] of rows) if (!ids.has(id)) { row.el.remove(); rows.delete(id); }
      if (opened && !ids.has(opened)) opened = null;
      all.forEach((d, i) => {
        let row = rows.get(d.id);
        if (!row) rows.set(d.id, row = makeRow(d.id));
        row.update(d, opened === d.id, tuned(d.id));
        row.el.classList.toggle('selected', selected === d.id);
        if (list.children[i] !== row.el) list.insertBefore(row.el, list.children[i] || null);
      });
      hide(alone, all.length > 1);
      const [big, small] = headline();
      put(count, big);
      put(countWords, small);
    }
    const alarm = ear.ahead > 0 && !view.classList.contains('picking');
    if (changed('ahead', alarm, silenced, ear.here.length > 1, state.source?.surface, state.can.tabMute)) {
      const canPick = state.can.tabMute && state.source?.surface !== 'browser';
      hide(aheadBox, !alarm);
      hide(hushed, !silenced);
      hide(wayTab, !canPick);

      put(twice, `${canPick ? 'No page can hold an app back' : 'This browser cannot hold the tab back (Chrome and Edge can)'}, so you ${ear.here.length > 1 ? '' : 'would '}hear it twice.`);
    }
    hide(countDo, !wantsTuning());
    hide(countSub, !countWords.textContent);
    if (map && changed('map', all, state.layout, selected, ear.ahead)) map.update(all, { layout: state.layout, selected, ahead: ear.ahead });
  }

  // ---------------------------------------------------------------- the picture

  const stage = h('div', { class: 'hv-cinema' });
  let cinema = null;
  async function openCinema() {
    try {
      cinema ||= (await import('./cinema.js')).createCinema({ host: session });
      if (!gone) cinema.open(stage);
    } catch {
      speak(watch, 'Did not open');
    }
  }

  // ---------------------------------------------------------------- everything together

  const main = h('div', { class: 'hv-main' },
    h('div', { class: 'hv-left' }, attach, delay),
    h('div', { class: 'hv-mid' }, wrong, choice, room),
    devices);
  const drop = h('div', { class: 'hv-drop', hidden: true }, h('p', {}, 'Let go, and everyone hears it.'));
  const view = h('main', { class: 'hv' }, head, main, drop, stage);
  root.append(view);
  const tips = mountTooltips(view);

  function render() {
    listen();
    const picking = !state.source || choosing;
    view.classList.toggle('picking', picking);
    view.classList.toggle('surround', state.layout === 'surround');
    hide(choice, !picking);
    hide(instead, !state.source);
    hide(room, picking);
    layout.set(state.layout);
    drawHead();
    drawChoice();
    drawWrong();
    drawAttach();
    drawDelay();
    drawTuning();
    drawDevices();
    if (!raf && awake()) raf = requestAnimationFrame(frame);
    else if (!awake() && state.source) drawStrip(false);
  }

  // Many small state changes a second, one drawing per frame at most, and none at all while the page is hidden.
  let queued = 0;
  const unsubscribe = session.subscribe(s => {
    state = s;
    queued ||= requestAnimationFrame(() => { queued = 0; render(); });
  });

  // The lights breathe with the sound. A device that is not in time shows it: its light comes late.
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const heardLow = new Float32Array(32);
  const few = new Float32Array(4); // for the small bars in the rows
  const LAG = { ok: 0, syncing: 13, late: 7 };
  let beat = 0;
  let raf = 0;
  let last = 0;
  const awake = () => !document.hidden && state.phase === 'live' && !cinema?.state.open;

  function frame(t) {
    raf = 0;
    if (!awake()) { rest(); return; }
    raf = requestAnimationFrame(frame);
    if (t - last < FRAME_MS - 4) return;
    last = t;
    const { low } = session.levels();
    drawStrip(true);
    session.bands(few);
    for (let i = 0; i < few.length; i++) list.style.setProperty(`--e${i}`, (.12 + .88 * few[i]).toFixed(2));
    drawPosition();
    if (calm.matches) return;
    heardLow[beat = (beat + 1) % heardLow.length] = low;
    for (const row of rows.values()) {
      const { state: is, muted } = row.device; // the original is muted too: it must not breathe with the others
      const lag = LAG[is];
      const glow = lag === undefined || muted ? 1 : .45 + .55 * heardLow[(beat - lag + heardLow.length) % heardLow.length];
      if (row.glow !== glow) row.light.style.opacity = (row.glow = glow).toFixed(2);
    }
  }
  function rest() {
    drawStrip(false);
    for (let i = 0; i < few.length; i++) list.style.setProperty(`--e${i}`, .12);
    for (const row of rows.values()) row.light.style.opacity = row.glow = 1;
  }

  // Files may be dropped anywhere.
  let over = 0;
  const hasFiles = e => e.dataTransfer?.types.includes('Files');
  const onenter = e => { if (hasFiles(e)) { e.preventDefault(); over++; drop.hidden = false; } };
  const onover = e => { if (hasFiles(e)) e.preventDefault(); };
  const onleave = e => { if (hasFiles(e) && --over <= 0) { over = 0; drop.hidden = true; } };
  const ondrop = e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    over = 0;
    drop.hidden = true;
    const media = [...e.dataTransfer.files].filter(f => /^(audio|video)\//.test(f.type) || /\.(mp3|m4a|aac|flac|ogg|opus|wav|mp4|m4v|mov|webm|mkv)$/i.test(f.name));
    if (media.length) playFiles(media);
  };
  addEventListener('dragenter', onenter);
  addEventListener('dragover', onover);
  addEventListener('dragleave', onleave);
  addEventListener('drop', ondrop);

  const onvisible = () => { if (!document.hidden) render(); };
  document.addEventListener('visibilitychange', onvisible);

  // The page usually opens from the click on "Play from this device". Opened by its address there was no click yet, and
  // sound needs one. If starting fails, choosing a source starts it again and reports what is wrong.
  const begin = () => session.start().catch(() => {});
  const wake = () => {
    removeEventListener('click', wake, true);
    removeEventListener('keydown', wake, true);
    begin();
  };
  if (navigator.userActivation?.hasBeenActive) begin();
  else {
    addEventListener('click', wake, true);
    addEventListener('keydown', wake, true);
  }

  render();

  return {
    destroy() {
      gone = true;
      clearTimeout(offlineTimer);
      unsubscribe();
      cancelAnimationFrame(raf);
      cancelAnimationFrame(queued);
      removeEventListener('dragenter', onenter);
      removeEventListener('dragover', onover);
      removeEventListener('dragleave', onleave);
      removeEventListener('drop', ondrop);
      removeEventListener('click', wake, true);
      removeEventListener('keydown', wake, true);
      document.removeEventListener('visibilitychange', onvisible);
      cinema?.close();
      map?.destroy();
      tips.destroy();
      view.remove();
    },
  };
}
