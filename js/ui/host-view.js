// The page of a room: the code to join, what plays, who is here. Everything about the sound itself (the room from above,
// lining up, the delay, the numbers of each device) is folded away behind one word, "Sound". It runs beside the sound engine
// and mostly in a background tab, so it draws only from requestAnimationFrame (which sleeps when nobody looks) and touches
// only what changed.
import { DELAY } from '../config.js';
import { deviceShape, h, hide, icon, put } from './bits.js';
import { createAsked } from './asked.js';
import { createLineUp, heardApart, isLiningUp } from './line-up.js';
import { createNow } from './now.js';
import { codeField } from './home-view.js';
import { createPlaySheet } from './play-sheet.js';
import { createMine, fillRange as fill } from './playing.js';
import { mountTooltips } from './tooltip.js';

const HEARD = 0.0005;     // louder than this on a device = something comes out of it
const FRAME_MS = 32;      // the lights and the level are drawn about 30 times a second
const SPEAK_MS = 1600;    // how long a button says "Copied"
const OFFLINE_MS = 4000;  // finding the meeting point at the start takes a moment, that is no news
const ASK_MS = 4000;      // how long a button waits for the second click

const ROLES = [
  ['all', 'Everything'], ['left', 'Left'], ['center', 'Middle'], ['right', 'Right'],
  ['rear-left', 'Back left'], ['rear-right', 'Back right'], ['sub', 'Bass'],
];

// "In sync" is a promise to the ear, and only the microphone can make it. A device that is 'ok' keeps to the clock; how late
// its speaker is, nobody knows before they were lined up. See about() and headline().
const STATES = {
  joining: 'Joining',
  syncing: 'Getting in time',
  late: 'Falling behind',
  waiting: 'Needs a tap on its screen',
  away: 'Gone, may come back',
};

const PATHS = { direct: 'Same network', internet: 'Over the internet', relay: 'Through the relay' };

const ms = v => (Number.isFinite(v) ? `${Math.abs(v) < 10 ? Math.abs(v).toFixed(1) : Math.round(Math.abs(v))} ms` : '–');
const signed = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v))} ms`;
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

export function mountHost(root, session) {
  let state = session.state;
  let selected = null;
  let opened = null;        // the device whose details are unfolded
  let isSound = false;      // the part about the sound is unfolded
  let asked = new Set();    // devices the microphone has listened to: no more asking to tune them
  let gone = false;
  const rows = new Map();

  // Who is here, and how far apart the microphone heard them.
  let ear = { here: [], apart: 0 };
  function listen() { ear = { here: state.devices.filter(d => d.state !== 'away'), apart: heardApart(state) }; }

  const seen = {};
  const changed = (key, ...now) => {
    const before = seen[key];
    if (before && before.length === now.length && before.every((v, i) => Object.is(v, now[i]))) return false;
    seen[key] = now;
    return true;
  };

  // ---------------------------------------------------------------- what plays

  const mine = createMine(session);
  const sheet = createPlaySheet({ session, mine, redraw: () => render() });
  const inputPick = h('select', {
    class: 'hv-select', 'aria-label': 'Which input', hidden: true,
    onchange: () => sheet.run(() => mine.choose('mic', { deviceId: inputPick.value })),
  });
  const watch = h('button', { class: 'now-more', type: 'button', hidden: true, onclick: openCinema }, 'Watch here in sync');
  const now = createNow({ session, sheet, mine, more: [inputPick, watch] });

  const question = createAsked(session);

  function drawNow() {
    sheet.draw(state); // first: it knows whether a song is still on its way
    now.draw(state, mine.note(state));
    question.draw(state);
    hide(watch, !state.source?.hasVideo);
    if (changed('inputs', state.source?.kind)) listInputs(state.source?.kind === 'mic');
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

  // ---------------------------------------------------------------- how to join

  const qr = h('div', { class: 'hv-qr', role: 'img', 'aria-label': 'QR code that opens this room on a phone' });
  const code = h('p', { class: 'hv-code' });
  const address = h('b');
  const copy = h('button', {
    class: 'hv-link', type: 'button',
    async onclick() {
      try { await navigator.clipboard.writeText(state.link); speak(copy, 'Copied'); } catch { speak(copy, 'Not allowed'); }
    },
  }, 'Copy link');
  const share = navigator.share && navigator.maxTouchPoints > 1 && h('button', { // on a computer the code and the link are enough
    class: 'hv-link', type: 'button',
    onclick: () => navigator.share({ title: 'Unison', url: state.link }).catch(() => {}),
  }, 'Send');
  // The rare case: this computer belongs into a room that is open somewhere else.
  const isShared = () => !!state.playing || state.devices.length > 1;
  const instead = h('button', { class: 'hv-link', type: 'button' }, 'Join a room instead');
  sure(instead, 'End this room?', isShared, () => { links.hidden = true; elsewhere.hidden = false; otherCode.focus(); });
  const otherCode = codeField(code => { location.hash = code; }); // app.js takes it from there
  const elsewhere = h('div', { class: 'hv-elsewhere', hidden: true }, otherCode.el,
    h('button', { class: 'hv-link', type: 'button', onclick: () => { links.hidden = false; elsewhere.hidden = true; } }, 'Stay here'));
  const fresh = h('button', { class: 'hv-link', type: 'button', 'data-tip': 'The old code stops working and everybody has to join again' }, 'New code');
  sure(fresh, 'Cut all off?', () => state.devices.length > 1, () => session.newRoom());
  const links = h('div', { class: 'hv-links' }, copy, share, fresh, instead);
  const offline = h('p', { class: 'hv-offline', role: 'status', hidden: true },
    'Nobody new can join right now: the meeting point does not answer. It keeps trying. Whoever is here stays.');
  const join = h('section', { class: 'hv-join', 'aria-label': 'Join' },
    qr, code,
    h('p', { class: 'hv-how' }, 'Scan it with a phone, or open ', address),
    offline, links, elsewhere);

  let offlineTimer = 0;
  async function drawJoin() {
    if (changed('up', state.signal.up > 0)) {
      const cut = yes => { offline.hidden = !yes; join.classList.toggle('cut', yes); };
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

  const delayMs = h('b', { class: 'num' });
  const delayWords = h('p', { class: 'hv-small' });
  const delayMode = radios('Delay', 'hv-delay', [['auto', 'Auto'], ['music', 'Music'], ['film', 'Film'], ['manual', 'By hand']],
    mode => (mode === 'manual' ? session.setDelay('manual', state.delay.ms) : session.setDelay(mode)));
  const delaySlider = h('input', {
    type: 'range', min: DELAY.min, max: DELAY.max, step: 10, 'aria-label': 'Delay in milliseconds', hidden: true,
    oninput() { fill(delaySlider); session.setDelay('manual', +delaySlider.value); },
  });
  const delayBox = h('div', { class: 'hv-delaybox', hidden: true, id: 'hv-delay' }, delayMode.el, delaySlider, delayWords);
  const delayButton = h('button', {
    class: 'btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'hv-delay', onclick: () => openDelay(delayBox.hidden),
    'data-tip': 'Everybody waits this long, so everybody plays at the same moment',
  }, h('span', {}, 'Delay '), delayMs);
  const delay = h('div', { class: 'hv-delay' }, delayButton, delayBox);
  function openDelay(open) {
    hide(delayBox, !open);
    delayButton.setAttribute('aria-expanded', String(open));
  }
  // A click anywhere else or Escape puts it away.
  const outside = e => { if (!delayBox.hidden && !delay.contains(e.target)) openDelay(false); };
  const escape = e => { if (e.key === 'Escape' && !delayBox.hidden) { openDelay(false); delayButton.focus(); } };

  function aboutDelay({ mode, ms: value, needMs }) {
    if (value < needMs) {
      const need = d => d.needMs - (d.trim || 0);
      const slow = state.devices.filter(d => d.state !== 'away').sort((a, b) => need(b) - need(a))[0];
      const [who, much] = slow && need(slow) > value ? [slow.name, need(slow)] : ['The slowest device', needMs];
      return `Too short: ${who} needs ${Math.ceil(much)} ms.${mode === 'auto' ? '' : ' Auto takes care of that.'}`;
    }
    // Mobile networks may need this much. It sounds alarming and is harmless, so say what it means.
    if (value >= 750) return `Everything reacts ${value >= 1500 ? 'two seconds' : 'a second'} later, the music stays together.`;
    if (mode === 'auto') return 'As short as every device can manage.';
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

  const lineUp = createLineUp({ session, more: delay });
  const room = h('section', { class: 'hv-room', 'aria-label': 'The room from above', hidden: true }, layout.el, slot);

  // What the clicks said about one device. It stands in that device's row until that is closed.
  function clicked(id) {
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

  const ready = () => ear.here.filter(d => d.state === 'ok' || d.state === 'late');
  // Ask for it only while it is what helps next, and never again for a device the microphone has listened to.
  const wantsLineUp = () => !state.tuning && state.can.mic && ready().length > 1
    && (ear.apart > 0 || (!state.lineup && ready().some(d => !d.tuned && !asked.has(d.id))));

  function drawLineUp() {
    if (state.tuning?.step === 'done') for (const id of Object.keys(state.tuning.results)) asked.add(id);
    if (state.lineup?.step === 'done') for (const d of ready()) asked.add(d.id);
    lineUp.draw(state, { lead: wantsLineUp(), tuned: ready().every(d => d.tuned) });
  }

  // ---------------------------------------------------------------- the devices

  const count = h('h2', { class: 'hv-count' });

  // One word at the end of the page, and beside it a sentence only when something could be better.
  const hint = h('span');
  const hintDo = h('button', { class: 'hv-link', type: 'button', onclick: () => { openSound(true); lineUp.start(); } }, 'Line up');
  const soundButton = h('button', { class: 'hv-soundgo', type: 'button', 'aria-expanded': 'false', onclick: () => openSound(!isSound) }, 'Sound', icon('down', 24));
  const sound = h('div', { class: 'hv-sound' }, soundButton, h('p', { 'aria-live': 'polite' }, hint, ' ', hintDo));
  function openSound(open) {
    isSound = open;
    soundButton.setAttribute('aria-expanded', String(open));
    if (!open) opened = null;
    render();
  }
  const list = h('ul', { class: 'hv-list' });

  const devices = h('section', { class: 'hv-devices', 'aria-label': 'Devices' },
    count, list, lineUp.el, sound);

  function select(id) {
    if (selected === id) return;
    selected = id;
    rows.get(id)?.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    render();
  }

  // Says something only where there is something to say. "In sync" is a promise to the ear: only after lining up, and only while
  // nothing speaks against it.
  function about(d) {
    if (d.state !== 'ok') return STATES[d.state];
    if (d.muted) return 'Muted';
    if (d.self) return 'This device';
    return d.tuned && !ear.apart ? 'In sync' : sounds(d) ? 'Plays along' : 'Ready';
  }

  function headline() {
    const { here, apart } = ear, isTuned = here.length > 1 && !apart && here.every(d => d.state === 'ok' && d.tuned);
    return here.length === 1 ? 'Only this device' : isTuned ? here.length === 2 ? 'Both in sync' : `All ${here.length} in sync` : `${here.length} devices`;
  }

  function drawSound() {
    const lead = !isSound && wantsLineUp() && !isLiningUp(state), late = ready().filter(d => !d.tuned);
    put(hint, !lead ? '' : ear.apart ? `Heard ${ear.apart} ms apart.` : late.length === 1 ? `${late[0].name} is not lined up yet.` : 'Not lined up yet: one may be late.');
    hide(hintDo, !lead);
    hide(room, !isSound);
    hide(join, isSound && innerWidth > 640);
    hide(lineUp.el, !isSound);
    view.classList.toggle('sound', isSound);
  }

  // Only what really sounds moves: here what this page plays, over there what the device reports.
  const sounds = d => state.phase === 'live' && (d.self ? !d.muted && !state.tuning : d.level > HEARD);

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
    const more = h('button', { class: 'hv-round hv-more', type: 'button', 'aria-expanded': 'false', onclick() { opened = opened === id ? null : id; render(); } }, icon('down', 22));
    const line = h('div', { class: 'hv-row' }, find,
      h('div', { class: 'c-name' }, name, h('span', { class: 'hv-state' }, ears, words)),
      h('div', { class: 'c-role' }, role), h('div', { class: 'c-vol' }, mute, volume), more);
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
        el.classList.toggle('muted', next.muted);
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
        if (was?.muted !== d.muted) {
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
    if (changed('devices', all, opened, selected, state.tuning, state.phase, ear.apart)) {
      const ids = new Set(all.map(d => d.id));
      for (const [id, row] of rows) if (!ids.has(id)) { row.el.remove(); rows.delete(id); }
      if (opened && !ids.has(opened)) opened = null;
      all.forEach((d, i) => {
        let row = rows.get(d.id);
        if (!row) rows.set(d.id, row = makeRow(d.id));
        row.update(d, opened === d.id, clicked(d.id));
        row.el.classList.toggle('selected', selected === d.id);
        if (list.children[i] !== row.el) list.insertBefore(row.el, list.children[i] || null);
      });
      put(count, headline());
    }
    if (map && isSound && changed('map', all, state.layout, selected)) map.update(all, { layout: state.layout, selected });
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

  const drop = h('div', { class: 'hv-drop', hidden: true }, h('p', {}, 'Let go, and everyone hears it.'));
  const view = h('main', { class: 'hv' }, h('p', { class: 'hv-mark' }, 'Unison'), now.el,
    h('div', { class: 'hv-main' }, join, room, devices), drop, stage, sheet.el, question.el);
  root.append(view);
  const tips = mountTooltips(view);

  function render() {
    listen();
    view.classList.toggle('surround', state.layout === 'surround');
    layout.set(state.layout);
    drawNow();
    if (changed('who', now.el.dataset.who)) view.dataset.who = now.el.dataset.who;
    drawJoin();
    drawDelay();
    drawLineUp();
    drawSound();
    drawDevices();
    if (!raf && awake()) raf = requestAnimationFrame(frame);
    else if (!awake()) now.strip(false);
  }

  // Many small state changes a second, one drawing per frame at most, and none at all while the page is hidden. Only who took
  // over from whom has to be known at once: between two drawings somebody may have come and gone.
  let queued = 0;
  const unsubscribe = session.subscribe(s => {
    state = s;
    mine.note(s);
    if (document.hidden) question.draw(s); // nothing is drawn then, but the name of the browser tab has to call somebody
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
    now.strip(true);
    session.bands(few);
    for (let i = 0; i < few.length; i++) list.style.setProperty(`--e${i}`, (.12 + .88 * few[i]).toFixed(2));
    now.tick();
    if (calm.matches) return;
    heardLow[beat = (beat + 1) % heardLow.length] = low;
    for (const row of rows.values()) {
      const { state: is, muted } = row.device;
      const lag = LAG[is];
      const glow = lag === undefined || muted ? 1 : .45 + .55 * heardLow[(beat - lag + heardLow.length) % heardLow.length];
      if (row.glow !== glow) row.light.style.opacity = (row.glow = glow).toFixed(2);
    }
  }
  function rest() {
    now.strip(false);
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
    if (media.length) sheet.files(media);
  };
  addEventListener('dragenter', onenter);
  addEventListener('dragover', onover);
  addEventListener('dragleave', onleave);
  addEventListener('drop', ondrop);

  const onvisible = () => { if (!document.hidden) render(); };
  document.addEventListener('visibilitychange', onvisible);
  addEventListener('pointerdown', outside);
  addEventListener('keydown', escape);

  // The room is open as soon as the page is, but sound needs a click first. If starting fails, playing something starts it
  // again and reports what is wrong.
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
      removeEventListener('pointerdown', outside);
      removeEventListener('keydown', escape);
      cinema?.close();
      map?.destroy();
      tips.destroy();
      question.destroy();
      sheet.destroy();
      otherCode.stop();
      view.remove();
    },
  };
}
