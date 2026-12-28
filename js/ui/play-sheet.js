// What lies behind the slab (now.js): the search for a song, own files and radio, and what to do when something goes wrong.
// One sheet, in the colour of the device it belongs to. "Play a tab" needs none of it, only the browser's own question.
import { STATIONS } from '../audio/radio.js';
import { h, hide, icon, put } from './bits.js';
import { clockTime, computerFor } from './playing.js';
import { SERVICES, mark } from './services.js';

/**
 * createPlaySheet({ session, mine, redraw }) → {
 *   el, draw(state), close()
 *   search()      the field with the keyboard up, call it straight from the tap      more()   files, radio, microphone, beat
 *   paste(service)  somebody went to the app of this service for a link: when they are back, "Paste" is all there is
 *   tab()         the browser asks which tab                    pick()   own files      radio()  the stations
 *   run(start)    starts something and, when it fails, says what to do about it          files(list)   files that were dropped
 *   preview()     only the first seconds of a song play: says what to do about it
 *   waiting       null | { title, on }: a song that was tapped and does not play yet. on = the device where somebody has to press Play
 * }  redraw() is called when `waiting` changes by itself.
 */
export function createPlaySheet({ session, mine, redraw }) {
  let state = session.state;
  let face = '';            // 'search' | 'paste' | 'ways' | 'radio' | 'trouble'
  let retry = null;         // what "Try again" does
  let busy = false;
  let waiting = null;

  // ---------------------------------------------------------------- the search

  let finding = null;
  const finder = () => (finding ||= import('../find/find.js').then(m => m.createFinder({ session })).catch(e => { finding = null; throw e; }));
  let asked = 0;

  const field = h('input', {
    type: 'text', inputmode: 'search', enterkeyhint: 'search', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
    placeholder: 'Search a song', 'aria-label': 'Search a song', 'aria-controls': 'ps-found',
    oninput() { clear.hidden = !field.value; find(); }, // it waits for a moment of rest by itself
  });
  const clear = h('button', {
    class: 'ps-clear', type: 'button', 'aria-label': 'Clear', hidden: true,
    onclick() { field.value = ''; clear.hidden = true; find(); field.focus(); },
  }, icon('close', 22));
  const form = h('form', { class: 'ps-field', role: 'search', onsubmit(e) { e.preventDefault(); field.blur(); } },
    icon('search', 24), field, clear);
  const list = h('ul', { class: 'ps-songs', id: 'ps-found' });
  const nothing = h('p', { class: 'ps-nothing', 'aria-live': 'polite' });
  const searchFace = h('div', { class: 'ps-face ps-search' }, list, nothing);

  // What was found before stays until the next answer is here.
  async function find() {
    const text = field.value.trim(), mineNow = ++asked;
    if (!text) { list.replaceChildren(); put(nothing, ''); searchFace.classList.remove('loading'); return; }
    searchFace.classList.add('loading');
    let songs, failed = false;
    try { songs = await linkIn(text) || await (await finder()).search(text); } catch (e) { if (e.name === 'AbortError') return; failed = true; }
    if (mineNow !== asked) return; // typed on meanwhile
    searchFace.classList.remove('loading');
    if (failed) { put(nothing, 'The search does not answer right now.'); list.replaceChildren(); return; }
    // The same songs again, one letter later: a finger may be on one of them right now.
    const found = songs.map(s => s.id).join('\n');
    if (!found || found !== list.dataset.found || !list.children.length) {
      list.replaceChildren(...songs.map(songRow));
      list.scrollTop = 0;
      list.dataset.found = found;
    }
    put(nothing, songs.length ? '' : `Nothing found for “${text}”. You can also paste a link.`);
  }

  // A pasted link is a result like any other, the only one.
  async function linkIn(text) {
    if (!/\S[.:]\S/.test(text)) return null;
    const [{ parseLink }, { about }] = await Promise.all([import('../stage/link.js'), import('../stage/about.js')]);
    let link = parseLink(text);
    if (!link) return null;
    let told = {};
    if (link.needs === 'stage') {
      try { told = await about(link); } catch (e) { return [{ title: e.code === 'link-short' ? 'This link is too short' : 'Nobody can play this link', artist: link.name, sources: [link.service], no: e.code }]; }
      link = told.link || link;
    }
    return [{ title: told.title || link.name, artist: told.title ? told.artist : '', cover: told.picture, sources: [link.service], link }];
  }

  function songRow(song) {
    const { title, artist, cover, ms, sources = [] } = song;
    const picture = h('span', { class: 'ps-cover' }, icon('file', 26), cover && h('img', { src: cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: e => e.target.remove() }));
    // The song itself plays from the first of them. Whoever wants it from another one presses its sign.
    const from = sources.filter(s => SERVICES[s]), several = from.length > 1;
    return h('li', { class: several ? 'several' : null }, h('button', { type: 'button', onclick: () => tapped(song) }, picture,
      h('span', { class: 'ps-name' }, h('b', {}, title), h('span', {}, artist)),
      several ? null : h('span', { class: 'ps-mark', ...(from[0] && { role: 'img', 'aria-label': `from ${SERVICES[from[0]].name}` }) }, mark(from[0], 20)), h('span', { class: 'num' }, ms ? clockTime(ms) : '')),
    several && h('span', { class: 'ps-from' }, from.map(s => h('button', { type: 'button', 'aria-label': `${title} from ${SERVICES[s].name}`, 'data-tip': `From ${SERVICES[s].name}`, onclick: () => tapped(song, s) }, mark(s, 22)))));
  }

  function tapped(song, from = '') {
    const { link } = song;
    if (song.no) { fail({ code: song.no }); return; }
    if (link?.needs === 'tab') { if (canTab()) tab(); else fail({ code: 'only-there' }); return; }
    if (link?.needs === 'any') { run(() => mine.choose('link', { link: link.url, title: song.title }), song); return; }
    if (!song.alone && !state.can.stage && !computerFor(state)) { fail({ code: 'nobody' }); return; }
    run(() => (link ? mine.wish(link.url, song.title) : mine.song(async () => (await finder()).play(song, from))), song);
  }

  const canTab = () => state.can.tab && state.can.tabMute;

  // No computer here yet: this is how the room gets onto one.
  let copied = false;
  async function invite() {
    const url = state.link || location.href;
    if (navigator.share) { navigator.share({ title: 'Unison', url }).catch(() => {}); return; }
    copied = await navigator.clipboard.writeText(url).then(() => true, () => false);
    drawTrouble({ code: 'nobody' });
  }

  // ---------------------------------------------------------------- back from another app, with a link

  const pasteHow = h('p', { 'aria-live': 'polite' });
  const pasteDo = h('button', { class: 'ps-paste', type: 'button', onclick: () => pasted() }, 'Paste');
  const pasteAgain = h('a', { class: 'ps-other', target: '_blank', rel: 'noopener' });
  const pasteFace = h('div', { class: 'ps-face ps-back' }, pasteHow, pasteDo, pasteAgain);
  let beforeIt = null; // what lay in the clipboard when they left; only known where the browser may look without asking

  const mayLook = async () => {
    try { return (await navigator.permissions.query({ name: 'clipboard-read' })).state === 'granted'; } catch { return false; }
  };
  async function paste(service) {
    const { name, app } = SERVICES[service];
    put(pasteHow, `In ${name}: Share, Copy link.`);
    put(pasteAgain, `Back to ${name}`);
    pasteAgain.href = app;
    show('paste');
    open();
    beforeIt = await mayLook() ? await navigator.clipboard.readText().catch(() => '') : null;
  }
  async function pasted(text) {
    try { text ??= await navigator.clipboard.readText(); } catch { search(); return; } // then by hand, into the field
    const songs = await linkIn(text.trim()).catch(() => null);
    if (songs) tapped(songs[0]); else put(pasteHow, `No link yet. ${pasteHow.textContent.replace(/^No link yet\. /, '')}`);
  }
  // Where the browser allows it, coming back is enough.
  async function isBack() {
    if (document.hidden || face !== 'paste' || !el.open || beforeIt === null) return;
    for (let i = 0; i < 20 && !document.hasFocus(); i++) await new Promise(done => setTimeout(done, 50));
    const text = await navigator.clipboard.readText().catch(() => '');
    if (text && text !== beforeIt) { beforeIt = text; pasted(text); }
  }
  document.addEventListener('visibilitychange', isBack);

  // ---------------------------------------------------------------- files, radio, microphone, beat

  const picker = h('input', {
    type: 'file', multiple: true, accept: 'audio/*,video/*', hidden: true,
    onchange() { if (picker.files.length) files([...picker.files]); picker.value = ''; },
  });
  const files = given => run(() => mine.choose('file', { file: given[0], files: given }));
  const tab = () => run(() => mine.choose('tab'));

  const way = (id, name, words, act) => h('button', { type: 'button', 'data-pick': id, onclick: act }, icon(id, 30), h('b', {}, name), h('span', {}, words));
  const micWay = way('mic', 'Microphone or line-in', 'A record player, an instrument', () => run(() => mine.choose('mic')));
  const beatWay = way('test', 'Test beat', 'Is everybody together?', () => run(() => mine.choose('test')));
  const waysFace = h('div', { class: 'ps-face ps-ways' },
    way('file', 'Own files', 'Songs or a film', () => picker.click()),
    way('radio', 'Radio', STATIONS.slice(0, 2).map(s => s.name).join(', '), () => radio()),
    micWay, beatWay);

  const radioFace = h('div', { class: 'ps-face ps-ways ps-radio' }, STATIONS.map(({ name, about, url }) =>
    h('button', { type: 'button', onclick: () => run(() => mine.choose('link', { link: url, title: name }), { title: name }) }, h('b', {}, name), h('span', {}, about))));

  // ---------------------------------------------------------------- what went wrong

  const wrongTitle = h('h3');
  const wrongText = h('p');
  const wrongDo = h('button', { class: 'ps-go', type: 'button' }, h('b'));
  const wrongElse = h('button', { class: 'ps-other', type: 'button' });
  const troubleFace = h('div', { class: 'ps-face ps-found', role: 'alert' }, wrongTitle, wrongText, h('div', { class: 'ps-do' }, wrongDo, wrongElse));
  const again = label => [label, retry && (() => run(retry))];
  const pickFiles = label => [label, () => picker.click()];
  const other = ['Another song', () => search()];
  const TROUBLE = {
    'capture-denied': () => ['Chrome is not allowed to', 'Allow it to record the screen in the settings of this computer, then try again.', again('Try again')],
    'no-audio': () => ['There was no sound', 'Switch on “Also share tab audio” in Chrome’s window, then press Share.', again('Share again')],
    'not-a-tab': () => ['That was not a tab', 'Only a tab can be held back until everybody plays it. Spotify works in one too: open.spotify.com.', again('Pick a tab')],
    nobody: () => ['Almost', `Songs play through a computer. Open this room on one, in Chrome, with the code ${state.room.slice(0, 3)}\u00A0${state.room.slice(3)}.`,
      [copied ? 'Link copied' : 'Send it the link', invite], ['Own files or radio', () => show('ways')]],
    'only-there': () => ['Not from here', 'Only its own page plays this. Open it on a computer and press “Play a tab” there.', other],
    'song-nowhere': () => ['Not this one', 'Its owner lets no other page play it. Another version may do.', other],
    'no-answer': () => ['No answer', 'The computer in the room does not answer. Is it asleep?', again('Try again')],
    'search-failed': () => ['No answer', 'The search does not answer right now.', ['Try again', () => search()], ['Radio', () => radio()]],
    'capture-unsupported': () => ['Not in this browser', 'Chrome and Edge on a computer can pass the sound of a tab on.', pickFiles('Play own files')],
    'mic-denied': () => ['The microphone is blocked', 'Allow it in the browser, next to the address, then try again.', again('Try again')],
    'mic-missing': () => ['No microphone found', 'Plug one in, or a cable into the line input.', again('Try again')],
    'stage-blocked': () => ['One more click', 'The browser did not open the player window.', again('Play')],
    'stage-closed': () => ['The player window is closed', 'It has to stay open. Behind other windows is fine.', again('Open it again')],
    'link-failed': () => ['It did not start', 'The service does not answer right now.', again('Try again')],
    'link-short': () => ['Too short', 'This short link does not say what is behind it. Open it once and copy the long address.', other],
    'not-for-stage': () => ['No player for this', 'Open it in a tab, press play there, then pick that tab.', ['Pick that tab', () => run(() => mine.choose('tab'))]],
    preview: e => ['Only a preview', e.message, ['Pick a tab', () => run(() => mine.choose('tab'))]],
    'link-refused': () => ['Not allowed', 'Its owner lets no other page play it. Try another one.', other],
    'link-gone': () => ['Nothing there', 'It may be private or deleted.', other],
    'link-closed': () => ['This link is closed', 'Its server lets no other page play it. Another station or song will do.', other],
    'link-broken': () => ['No sound there', 'Nothing answers at this address, or it is an ordinary web page.', other],
    'link-unsupported': () => ['Not on this device', 'This browser cannot pass this link on. Try it from another device.', other],
    'needs-tap': () => ['One more tap', 'The browser holds the sound back until this page is tapped again.', again('Play')],
    'not-heard': () => ['The others do not hear it', 'The connection of this device is too weak right now. Try again, or play it from another one.', again('Try again')],
    'file-unsupported': () => ['This file does not play', 'MP3, M4A, WAV, FLAC and MP4 work everywhere.', pickFiles('Pick another')],
  };
  function drawTrouble(e) {
    const [name, words, [label, act], second] = (TROUBLE[e.code] || (() => ['That did not work', e.message || 'Try it once more.', again('Try again')]))(e);
    put(wrongTitle, name);
    put(wrongText, words);
    put(wrongDo.firstChild, label);
    wrongDo.onclick = act;
    hide(wrongDo, !act);
    hide(wrongElse, !second);
    if (second) { put(wrongElse, second[0]); wrongElse.onclick = second[1]; }
  }
  function fail(e) {
    waiting = null;
    drawTrouble(e);
    show('trouble');
    open();
    redraw();
  }

  // ---------------------------------------------------------------- the sheet

  const heading = h('h2', { tabindex: -1 });
  const away = h('button', { class: 'ps-round', type: 'button', onclick: leave });
  const faces = { search: searchFace, paste: pasteFace, ways: waysFace, radio: radioFace, trouble: troubleFace };
  const body = h('div', { class: 'ps' }, h('header', {}, heading, form, away), h('div', { class: 'ps-body' }, Object.values(faces)), picker);
  const el = h('dialog', {
    class: 'ps-sheet', 'aria-label': 'Play something',
    onclick(e) { if (e.target === el) close(); },
    oncancel(e) { e.preventDefault(); leave(); },
  }, body);

  let from = ''; // the face the radio was opened from
  function show(next) {
    if (next === 'radio') from = face === 'ways' && el.open ? 'ways' : '';
    face = next;
    for (const [name, box] of Object.entries(faces)) { box.classList.toggle('on', name === face); box.inert = name !== face; }
    body.dataset.face = face;
    hide(form, face !== 'search');
    hide(heading, face === 'search' || face === 'paste');
    put(heading, { ways: 'Play from here', radio: 'Radio' }[face] || '');
    const inside = face === 'radio' && from;
    away.replaceChildren(icon(inside ? 'back' : 'close', 26));
    away.setAttribute('aria-label', inside ? 'Back' : 'Close');
  }
  function leave() { if (face === 'radio' && from) show('ways'); else close(); }

  function open() {
    if (!el.open) { el.showModal(); heading.focus({ preventScroll: true }); }
    draw(state);
  }
  function close() {
    if (state.error) session.dismissError();
    if (el.open) el.close();
  }
  // The keyboard comes up only while the tap is still being handled. What was found the last time is still there.
  function search() {
    field.placeholder = state.offers?.search ? 'Song or artist, or paste a link' : 'Search a song';
    el.classList.toggle('wide', !!state.offers?.search && canTab()); // it stands above the field it belongs to (now.js)
    show('search'); open(); field.focus(); field.select(); finder().catch(() => {});
  }
  function more() { show('ways'); open(); }
  function radio() { show('radio'); open(); }

  // The keyboard of a phone covers the page without telling its layout.
  const screenLeft = () => el.style.setProperty('--tall', `${Math.round(visualViewport.height)}px`);
  if (window.visualViewport) { visualViewport.addEventListener('resize', screenLeft); screenLeft(); }

  // Straight from the click: choosing a tab, a file or the microphone needs one. `song` = its name can be shown at once, so
  // the sheet goes away and the slab says that it is coming.
  let runs = 0;
  async function run(start, song = null) {
    const mineNow = ++runs;
    retry = () => run(start, song);
    busy = true;
    waiting = song && { title: song.title, on: '' };
    if (song) close();
    if (state.error) session.dismissError();
    draw(session.state);
    redraw();
    let thrown = null;
    try { await start(); } catch (e) { thrown = e; }
    if (mineNow !== runs) return; // pressed once more meanwhile: that one decides
    busy = false;
    state = session.state;
    // The finder says so when the computer is silent, the session when nobody hears this device.
    const error = state.error || (thrown?.code === 'not-heard' ? { code: 'no-answer' } : thrown);
    if (isNone(error)) { waiting = null; if (state.error) session.dismissError(); }
    else if (error) { fail(error); return; }
    else if (!song) close();
    draw(session.state);
    redraw();
  }

  function preview() {
    const isSpotify = /spotify/.test(state.wish?.link || mine.link || '');
    fail({ code: 'preview', message: isSpotify ? 'For whole songs pick a tab with open.spotify.com.' : 'For whole songs pick a tab where you are logged in.' });
  }

  // Somebody else was faster, or this person thought better of it: no trouble at all.
  const isNone = e => e?.code === 'replaced' || (e?.code === 'capture-denied' && !e.system);
  let shownError = null;
  function draw(next) {
    state = next;
    const { wish, error } = state;
    if (error && !isNone(error) && error !== shownError && state.phase !== 'error' && !busy) { shownError = error; fail(error); return; }
    shownError = error;

    // A song goes to a computer, and the wish says what became of it.
    if (waiting) {
      waiting.on = wish?.state === 'asks' ? wish.on : '';
      // While it is busy the finder may still try another video.
      if (!busy && ['nobody', 'failed'].includes(wish?.state)) { fail({ code: wish.state === 'nobody' ? 'nobody' : 'link-failed' }); return; }
      if (!busy && !['sent', 'asks'].includes(wish?.state)) waiting = null;
    }
    if (!el.open) return;
    const me = state.devices.find(d => d.self);
    el.style.setProperty('--device', me?.color || state.color);
    hide(micWay, !state.can.mic || !canTab()); // on a phone only what one really does there
    hide(beatWay, !canTab());
    body.toggleAttribute('data-busy', busy);
  }

  show('ways');
  return {
    el, draw, close, search, paste, more, radio, tab, run, files, preview, pick: () => picker.click(),
    get waiting() { return waiting; },
    destroy() { document.removeEventListener('visibilitychange', isBack); window.visualViewport?.removeEventListener('resize', screenLeft); },
  };
}
