// The film on this screen, exactly as late as its sound, so lips and voices match whatever the delay is.
//
//   const cinema = createCinema({ host });   cinema.open(container);   cinema.close();   cinema.state
//
// state: { open, kind: 'tab'|'file'|null, picture: 'none'|'waiting'|'playing'|'black', adjustMs, shown, skipped, bytes }
// `host` is the session from js/session/host.js. The picture comes from host.engine.source: its videoTrack (a captured
// tab or window) or its file (then the page itself is the player).
import { h, put, icon } from './bits.js';
import { remember } from '../session/store.js';
import { tabPicture } from '../video/tab-picture.js';
import { filmPicture } from '../video/film-picture.js';
import { parseSubtitles, decodeText, cuesAt } from '../video/subtitles.js';

const QUIET_AFTER = 2000;
const STEP = 10;          // ms per press of [ or ]
const ADJUST_MOST = 500;
const SKIP = 10_000;      // ms per arrow key
const WAIT_BEFORE_SAYING = 1500;
// A protected film arrives black. If nothing but black ever came, say so soon. After a real picture (the service's menu)
// wait longer: films do have black moments with sound.
const BLACK_FROM_START = 4000;
const BLACK_LATER = 12_000;
const HEARD = 0.003;

const SIGNS = {
  back: '<path d="M19 12H5.500M11 6l-6 6 6 6"/>',
  full: '<path d="M4 9.500V4.500h5M20 9.500V4.500h-5M4 14.500v5h5M20 14.500v5h-5"/>',
  window: '<path d="M9 4.500v5H4M15 4.500v5h5M9 19.500v-5H4M15 19.500v-5h5"/>',
  words: '<rect x="3" y="5" width="18" height="14" rx="2.400"/><path d="M6.500 12.200h4.500M14 12.200h3.500M6.500 15.500h7.500"/>',
};
const sign = name => h('span', { class: 'ico', 'aria-hidden': 'true',
  html: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${SIGNS[name]}</svg>` });

const clock = ms => {
  const s = Math.max(0, Math.floor(ms / 1000)), two = n => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
};
const adjustWords = ms => ms === 0 ? 'on time' : `${Math.abs(ms)} ms ${ms > 0 ? 'later' : 'earlier'}`;

export function createCinema({ host }) {
  let adjustMs = Number(remember.get('picture')) || 0;
  let state = { open: false, kind: null, picture: 'none', adjustMs, shown: 0, skipped: 0, bytes: 0 };
  let view = null; // everything that exists only while it is open

  const cinema = {
    get state() { return state; },
    open(container) { if (!view) { view = mount(container); state = { ...state, open: true }; view.begin(); } },
    close() { view?.end(); },
  };
  return cinema;

  function mount(container) {
    const off = new AbortController();
    const on = (target, type, fn, more) => target.addEventListener(type, fn, { signal: off.signal, ...more });

    // ---- what is on the page

    const screen = h('div', { class: 'cinema-place' });
    const words = h('div', { class: 'cinema-subtitles', 'aria-hidden': 'true' });
    const note = h('p', { class: 'cinema-note num', role: 'status' });

    const back = h('button', { class: 'cinema-button', type: 'button', onclick: () => cinema.close() }, sign('back'), 'Back');
    const title = h('p', { class: 'cinema-title' });
    const fullSign = h('span', { class: 'cinema-sign' }, sign('full'));
    const fullWords = h('span');
    const full = h('button', { class: 'cinema-button', type: 'button', onclick: toggleFull }, fullSign, fullWords, h('kbd', {}, 'F'));
    full.hidden = !document.fullscreenEnabled;

    const playSign = h('span', { class: 'cinema-sign' });
    const play = h('button', { class: 'cinema-button cinema-play', type: 'button', onclick: togglePlay }, playSign);
    const here = h('span', { class: 'cinema-time num' });
    const long = h('span', { class: 'cinema-time num' });
    const seek = h('input', { type: 'range', min: 0, max: 1000, step: 1, value: 0, 'aria-label': 'Place in the film' });
    const film = h('div', { class: 'cinema-film' }, play, here, seek, long);

    const dots = h('span', { class: 'cinema-dots', 'aria-hidden': 'true' });
    const count = h('span', { class: 'num' });
    const speakers = h('p', { class: 'cinema-speakers' }, dots, count);

    const picker = h('input', { type: 'file', accept: '.srt,.vtt', hidden: true });
    const subtitlesWords = h('span');
    const subtitles = h('button', { class: 'cinema-button', type: 'button', onclick: () => picker.click() }, sign('words'), subtitlesWords);

    const adjustText = h('output', { class: 'cinema-adjust-ms num' });
    const adjust = h('div', { class: 'cinema-adjust', role: 'group', 'aria-label': 'Picture against sound' },
      h('span', {}, 'Picture'),
      h('button', { class: 'cinema-button', type: 'button', 'aria-label': 'Show the picture earlier', onclick: () => nudge(-STEP) }, icon('minus', 20), h('kbd', {}, '[')),
      adjustText,
      h('button', { class: 'cinema-button', type: 'button', 'aria-label': 'Show the picture later', onclick: () => nudge(STEP) }, icon('plus', 20), h('kbd', {}, ']')));

    const top = h('header', { class: 'cinema-bar cinema-top' }, back, title, full);
    const bottom = h('footer', { class: 'cinema-bar cinema-bottom' }, film,
      h('div', { class: 'cinema-line' }, speakers, subtitles, adjust));

    const say = h('h2'), more = h('p'), answers = h('div', { class: 'cinema-answers' });
    const message = h('section', { class: 'cinema-message', hidden: true, 'aria-live': 'polite' }, say, more, answers);
    const drop = h('div', { class: 'cinema-drop', hidden: true }, h('p', {}, 'Let go to add the subtitles.'));

    // The dialog keeps the page behind it out of reach; full screen is not allowed on a dialog, so the stage inside gets it.
    const stage = h('div', { class: 'cinema-stage' }, screen, words, note, top, bottom, message, drop, picker);
    const root = h('dialog', { class: 'cinema', 'aria-label': 'Film' }, stage);

    // ---- the picture

    let source = null, picture = null, cues = null, cueKey = '', raf = 0, openedAt = 0;
    let seenPicture = false, heardAt = 0, blackIsFine = false, mirrorIsFine = false, failed = false, wordsFor = null;

    const set = patch => { state = { ...state, ...patch }; };
    const hasPicture = s => !!s && (s.kind === 'file' ? s.hasVideo : !!s.videoTrack && s.videoTrack.readyState === 'live');

    function swap(next) {
      picture?.close();
      picture = null;
      screen.replaceChildren();
      source = next;
      seenPicture = blackIsFine = mirrorIsFine = failed = false;
      openedAt = performance.now();
      if (!source) { set({ kind: null, picture: 'none', shown: 0, skipped: 0, bytes: 0 }); return; }
      const kind = source.kind === 'file' ? 'file' : 'tab';
      picture = kind === 'file' ? filmPicture({ source })
        : tabPicture({ track: source.videoTrack, onreport: report, onfail: () => { failed = true; set({ picture: 'none' }); tell(); } });
      set({ kind, picture: 'waiting', shown: 0, skipped: 0, bytes: 0 });
      picture.resting = document.hidden;
      screen.append(picture.el);
      if (kind === 'file') on(picture.el, 'loadeddata', () => { set({ picture: 'playing' }); tell(); });
    }

    function report(r) {
      const t = performance.now();
      if (host.levels().rms > HEARD) heardAt = t;
      if (r.came && !r.blackMs) { seenPicture = true; blackIsFine = false; }
      const black = r.blackMs > (seenPicture ? BLACK_LATER : BLACK_FROM_START) && t - heardAt < 3000;
      set({ picture: black ? 'black' : r.shown ? 'playing' : 'waiting', shown: r.shown, skipped: r.skipped, bytes: r.bytes });
      tell();
    }

    function shift() {
      if (picture) picture.shift = (host.engine?.delayNow() ?? host.state.delay.ms) + adjustMs;
    }

    // ---- words over the picture: only when there is something to say

    let told = null;
    function tell() {
      const now = host.state.source;
      const which = !now ? 'over' : failed ? 'failed' : !picture ? 'none' : now.surface === 'monitor' && !mirrorIsFine ? 'mirror'
        : state.picture === 'black' && !blackIsFine ? 'black'
        : state.picture === 'waiting' && state.kind === 'tab' && performance.now() - openedAt > WAIT_BEFORE_SAYING ? 'waiting' : '';
      if (which === told) return;
      told = which;
      message.hidden = !which;
      const button = (label, primary, onclick) => h('button', { class: primary ? 'btn primary' : 'btn', type: 'button', onclick }, label);
      const leave = primary => button('Back', primary, () => cinema.close());
      const texts = {
        over: ['Nothing is playing any more', 'Choose something new to play, then come back here.', leave(true)],
        none: ['There is no picture', 'What is playing right now is only sound.', leave(true)],
        failed: ['The picture can not be shown', 'This browser hands over the sound of the tab, but it has no way to draw its picture here.', leave(true)],
        mirror: ['The whole screen is shared', 'A film shown here would film itself. Share only the tab with the film, then come back here.', leave(true),
          button('Show it anyway', false, () => { mirrorIsFine = true; tell(); })],
        waiting: ['Waiting for the picture', 'Play something in the shared tab.'],
        black: ['The picture stays black',
          // Chrome on a Mac hands every protected film to the system as a layer nobody may record, so in a shared window
          // or screen it is always black. Whether it is in a shared tab too is up to the service.
          !now?.surface || now.surface === 'browser'
            ? 'Most likely this film is protected: its sound gets through, its picture does not. Watch it in the service’s own tab and choose the Film delay: it keeps the sound as close to the lips as your speakers allow.'
            : 'Most likely this film is protected, and then a shared window or screen stays black. Share the tab itself instead. If that is black too, watch it in the service’s own tab with the Film delay: it keeps the sound as close to the lips as your speakers allow.',
          button('Use the Film delay', true, () => { host.setDelay('film'); cinema.close(); }),
          button('Stay here', false, () => { blackIsFine = true; tell(); })],
      }[which];
      if (!texts) return;
      const [head, text, ...buttons] = texts;
      put(say, head);
      put(more, text);
      answers.replaceChildren(...buttons);
      wake();
    }

    // ---- the bars

    function showDevices({ devices }) {
      const playing = devices.filter(d => d.state !== 'away' && !d.muted);
      const good = playing.filter(d => d.state === 'ok').length;
      dots.replaceChildren(...playing.map(d => {
        const dot = h('i', { class: d.state === 'ok' ? '' : 'is-off', title: d.name });
        dot.style.setProperty('--device', d.color);
        return dot;
      }));
      put(count, !playing.length ? 'No speaker is on' : playing.length === 1 && playing[0].self ? 'Only this device is playing'
        : good < playing.length ? `${good} of ${playing.length} speakers play along` : `${good} ${good === 1 ? 'speaker' : 'speakers'} ${good === 1 ? 'plays' : 'play'} along`);
    }

    let deviceKey = '';
    function refresh(s) {
      const live = host.engine?.source ?? null;
      const wanted = hasPicture(live) ? live : null;
      if (wanted !== source) swap(wanted);
      shift();
      const key = JSON.stringify(s.devices.map(d => [d.id, d.state, d.muted, d.color, d.name]));
      if (key !== deviceKey) { deviceKey = key; showDevices(s); }
      put(title, s.source?.kind === 'file' ? s.source.title : '');
      if ((source?.file ?? null) !== wordsFor) { wordsFor = source?.file ?? null; takeSubtitles(null); } // the next film
      const controls = source?.controls;
      film.hidden = !controls;
      subtitles.hidden = !controls;
      showPlay();
      keepScreenOn();
      tell();
    }

    let shownPaused = null;
    function showPlay() {
      const paused = source?.controls?.paused;
      if (paused === shownPaused || paused === undefined) return;
      shownPaused = paused;
      playSign.replaceChildren(icon(paused ? 'play' : 'pause', 28));
      play.setAttribute('aria-label', paused ? 'Play' : 'Pause');
    }

    let dragging = false;
    function showPlace() {
      const c = source?.controls;
      if (!c) return;
      const at = dragging ? seek.value / 1000 * c.duration : c.position;
      const part = c.duration ? at / c.duration : 0;
      put(here, clock(at));
      put(long, clock(c.duration));
      here.style.minWidth = long.textContent.length + 'ch'; // so the bar does not move when the minutes get a digit
      if (!dragging) seek.value = Math.round(part * 1000);
      seek.style.setProperty('--fill', part * 100 + '%');
      seek.setAttribute('aria-valuetext', clock(at));
    }
    on(seek, 'input', () => { dragging = true; showPlace(); });
    on(seek, 'change', () => { dragging = false; source?.controls?.seek(seek.value / 1000 * source.controls.duration); });

    function togglePlay() {
      const c = source?.controls;
      if (c) { if (c.paused) c.play(); else c.pause(); }
    }

    function nudge(ms) {
      adjustMs = Math.max(-ADJUST_MOST, Math.min(ADJUST_MOST, adjustMs + ms));
      remember.set('picture', adjustMs);
      set({ adjustMs });
      shift();
      showAdjust();
      flash(`Picture ${adjustWords(adjustMs)}`);
    }
    function showAdjust() { put(adjustText, adjustWords(adjustMs)); }

    let noteTimer = 0;
    function flash(text) {
      put(note, text);
      note.classList.add('is-on');
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => note.classList.remove('is-on'), 1400);
    }

    // ---- subtitles

    function takeSubtitles(list, name = '') {
      cues = list;
      put(subtitlesWords, list ? name : 'Add subtitles');
      showCues();
    }

    async function readSubtitles(file) {
      const mine = source, list = parseSubtitles(decodeText(await file.arrayBuffer()));
      if (mine !== source || !view) return;
      if (!list.length) { flash('No subtitles in this file'); return; }
      takeSubtitles(list, file.name);
      flash('Subtitles added');
    }

    function showCues() {
      const now = cues && picture ? cuesAt(cues, picture.at) : [];
      const key = now.map(c => c.from + '/' + c.to).join();
      if (key === cueKey) return;
      cueKey = key;
      words.replaceChildren(...now.flatMap(c => c.lines).map(line => h('p', {}, line.map(p => {
        const el = h('span', {}, p.text);
        if (p.i) el.style.fontStyle = 'italic';
        if (p.b) el.style.fontWeight = 750;
        return el;
      }))));
    }
    on(picker, 'change', () => { if (picker.files[0]) readSubtitles(picker.files[0]); picker.value = ''; });

    // The page behind takes dropped files as something to play, so nothing about dragging may get through to it.
    const isSubtitle = f => /\.(srt|vtt)$/i.test(f.name);
    let inside = 0;
    on(root, 'dragenter', e => { e.preventDefault(); e.stopPropagation(); inside++; drop.hidden = !source?.controls; });
    on(root, 'dragover', e => { e.preventDefault(); e.stopPropagation(); });
    on(root, 'dragleave', e => { e.stopPropagation(); if (--inside <= 0) { inside = 0; drop.hidden = true; } });
    on(root, 'drop', e => {
      e.preventDefault();
      e.stopPropagation();
      inside = 0;
      drop.hidden = true;
      const file = [...e.dataTransfer.files].find(isSubtitle);
      if (!source?.controls) flash('Subtitles can be added to film files only');
      else if (file) readSubtitles(file);
      else flash('Only .srt and .vtt files');
    });

    // ---- full screen, keys, the pointer

    function toggleFull() {
      if (document.fullscreenElement) document.exitFullscreen();
      else stage.requestFullscreen?.().catch(() => {});
    }
    function showFull() {
      const yes = !!document.fullscreenElement;
      fullSign.replaceChildren(sign(yes ? 'window' : 'full'));
      put(fullWords, yes ? 'Leave full screen' : 'Full screen');
    }
    on(document, 'fullscreenchange', showFull);
    on(screen, 'dblclick', toggleFull);

    let quietTimer = 0, pressed = false;
    function wake() {
      stage.classList.remove('is-quiet');
      clearTimeout(quietTimer);
      quietTimer = setTimeout(() => { if (pressed || !message.hidden) wake(); else stage.classList.add('is-quiet'); }, QUIET_AFTER);
      showPlace();
    }
    let lastX = -1, lastY = -1;
    on(stage, 'pointermove', e => {
      // Browsers also report a move when something moves under a pointer that lies still.
      if (e.clientX === lastX && e.clientY === lastY) return;
      [lastX, lastY] = [e.clientX, e.clientY];
      wake();
    });
    on(stage, 'pointerdown', () => { pressed = true; wake(); });
    for (const type of ['pointerup', 'pointercancel']) on(window, type, () => { pressed = false; });
    on(stage, 'focusin', wake);
    // A button that was clicked must not catch the next press of the space bar.
    on(stage, 'click', e => { if (e.detail) document.activeElement?.blur(); });

    on(window, 'keydown', e => {
      if (e.ctrlKey || e.metaKey) return;
      const c = source?.controls, button = e.target.closest?.('button');
      // By place as well as by sign: many keyboards have no [ of its own.
      const earlier = e.key === '[' || e.code === 'BracketLeft', later = e.key === ']' || e.code === 'BracketRight';
      if (earlier || later) nudge(earlier ? -STEP : STEP);
      else if (e.key.toLowerCase() === 'f' && !e.repeat) toggleFull();
      else if (e.key === ' ' && button) { wake(); return; }
      else if (e.key === ' ' && c) { if (!e.repeat) togglePlay(); wake(); }
      else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && c) {
        c.seek(Math.max(0, Math.min(c.duration, c.position + (e.key === 'ArrowLeft' ? -SKIP : SKIP))));
        wake();
      } else { if (e.key === 'Tab') wake(); return; }
      e.preventDefault();
      e.stopPropagation();
    }, { capture: true });
    // Escape: the browser itself uses the first one to leave full screen.
    on(root, 'cancel', e => { e.preventDefault(); if (document.fullscreenElement) document.exitFullscreen(); else cinema.close(); });
    on(root, 'close', () => cinema.close());

    // ---- the screen stays on

    let lock = null, locking = false;
    async function keepScreenOn() {
      const wanted = !!picture && !document.hidden && host.state.phase === 'live' && !source.controls?.paused;
      if (!wanted) { lock?.release().catch(() => {}); lock = null; return; }
      if (lock || locking || !navigator.wakeLock) return;
      locking = true;
      try {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => { lock = null; }); // the browser takes it back when the page is hidden
      } catch { /* battery saver */ }
      locking = false;
      if (!view) lock?.release().catch(() => {});
    }
    on(document, 'visibilitychange', () => { if (picture) picture.resting = document.hidden; keepScreenOn(); });

    // ---- begin and end

    let unsubscribe = () => {}, slow = 0;
    function frame() {
      raf = requestAnimationFrame(frame);
      if (cues) showCues();
      if (source?.controls) { showPlay(); if (!stage.classList.contains('is-quiet')) showPlace(); }
    }

    return {
      begin() {
        container.append(root);
        root.showModal();
        document.activeElement?.blur();
        showFull();
        showAdjust();
        takeSubtitles(null);
        unsubscribe = host.subscribe(refresh);
        slow = setInterval(() => { tell(); keepScreenOn(); }, 1000);
        raf = requestAnimationFrame(frame);
        wake();
      },
      end() {
        view = null;
        off.abort();
        unsubscribe();
        clearInterval(slow);
        clearTimeout(quietTimer);
        clearTimeout(noteTimer);
        cancelAnimationFrame(raf);
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        picture?.close();
        lock?.release().catch(() => {});
        root.close();
        root.remove();
        state = { ...state, open: false, kind: null, picture: 'none', shown: 0, skipped: 0, bytes: 0 };
      },
    };
  }
}
