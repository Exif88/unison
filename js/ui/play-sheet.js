// "Play something from here": one sheet, the same on every device, in the colour of the device it belongs to. On top a
// link, below it only what this device can really do. It has one place for whatever it has to say (the ways, a link it
// recognised, the radio, what went wrong), so nothing in it ever moves.
import { STATIONS } from '../audio/radio.js';
import { deviceShape, h, hide, icon, put } from './bits.js';
import { askLine, computerFor, thisDevice, whoPlays } from './playing.js';

const ASKING_LONG = 7000; // ms; by then a computer that can play it has begun

/**
 * createPlaySheet({ session, mine }) → { el, open(), close(), draw(state), run(start), files(list), preview() }
 *   run(start)    starts something and, when it fails, opens the sheet with what to do about it
 *   files(list)   the same for files that were dropped on the page
 *   preview()     only the first seconds of the song play: says what to do about it
 */
export function createPlaySheet({ session, mine }) {
  let state = session.state;
  let face = '';            // 'ways' | 'link' | 'radio' | 'trouble'
  let found = null;         // the link in the field, as parseLink() sees it (js/stage/link.js)
  let known = null;         // what its service tells about it: { title, artist }, or { no: why nobody can play it }
  let retry = null;         // what "Try again" does
  let busy = false;
  let asking = 0, slow = false;
  const links = () => Promise.all([import('../stage/link.js'), import('../stage/about.js')]);

  // ---------------------------------------------------------------- the link

  const field = h('input', {
    type: 'text', inputmode: 'url', enterkeyhint: 'go', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
    placeholder: 'Paste a link', 'aria-label': 'Paste a link', oninput: read,
  });
  const paste = h('button', {
    class: 'ps-paste', type: 'button',
    async onclick() {
      if (field.value) { field.value = ''; read(); field.focus(); return; }
      try {
        field.value = (await navigator.clipboard.readText()).trim();
        read();
      } catch { /* not allowed: then by hand */ }
      if (!found) { field.focus(); field.select(); }
    },
  });
  const form = h('form', { class: 'ps-link', onsubmit(e) { e.preventDefault(); if (found && !go.disabled) play(); } }, field, paste);

  async function read() {
    const text = field.value.trim();
    const isNew = () => text !== field.value.trim(); // typed on meanwhile
    const [{ parseLink }, { about }] = await links();
    if (isNew()) return;
    found = parseLink(text);
    known = null;
    show(found || /\S\.\S/.test(text) ? 'link' : 'ways');
    draw(state);
    if (found?.needs !== 'stage') return;
    const link = found;
    const told = await about(link).catch(e => ({ no: e.code }));
    if (isNew() || found !== link) return;
    known = told;
    if (told.link) found = told.link; // a short one, resolved
    draw(state);
  }

  const service = h('h3');
  const where = h('span');
  const whereShape = deviceShape('laptop');
  const song = h('p', { class: 'ps-song' });
  const goWords = h('b');
  const goSub = h('small');
  const go = h('button', { class: 'ps-go', type: 'button', onclick: play }, goWords, goSub);
  const alone = h('button', { class: 'ps-other', type: 'button', onclick: reset }, 'Play own files or radio');
  const linkFace = h('div', { class: 'ps-face ps-found' }, service, song, h('p', { class: 'ps-where', 'aria-live': 'polite' }, whereShape, where),
    h('div', { class: 'ps-do' }, go, alone));

  // Where the link can play: here, on a computer in the room, or nowhere yet. An open player window comes first: it plays
  // without a question. A page that nobody else may play is shared as a tab, on this computer or not at all.
  function placeFor(link) {
    const me = state.devices.find(d => d.self) || { kind: state.kind };
    if (link.needs === 'any') return { on: me, by: 'link' };
    if (link.needs === 'tab') return { on: canTab() ? me : null, by: 'tab' };
    const other = computerFor(state);
    if (state.can.stage && (state.stage === 'open' || other?.stage !== 'open')) return { on: me, by: 'stage' };
    return other ? { on: other, by: 'wish' } : { on: null };
  }
  const canTab = () => state.can.tab && state.can.tabMute;

  function play() {
    const { on, by } = placeFor(found);
    if (!on) invite();
    else if (by === 'wish') mine.wish(found.url);
    else if (by === 'tab') run(() => mine.choose('tab', { link: found.url }));
    else run(() => mine.choose(by, { link: found.url }));
  }

  // No computer here yet: this is how the room gets onto one. The button turns into "Play" when it has arrived.
  let copied = false;
  async function invite() {
    const url = state.link || location.href;
    if (navigator.share) { navigator.share({ title: 'Unison', url }).catch(() => {}); return; }
    copied = await navigator.clipboard.writeText(url).then(() => true, () => false);
    draw(state);
  }

  const NO = {
    'link-refused': 'Its owner lets no other page play it. Try another one.',
    'link-gone': 'There is nothing to play. It may be private or deleted.',
    'link-short': 'This short link does not say what is behind it. Open it once and copy the long address.',
  };
  // [what stands large, the line under it]
  function nameIt() {
    const { title = '', artist = '' } = known || {};
    if (found.service !== 'sound') return [found.name, title.includes(artist) ? title : `${title}, ${artist}`]; // many titles begin with it
    return [found.kind === 'station' ? 'Radio' : 'Sound', found.name];
  }
  // Where it plays, or what is missing for that. As few words as will do.
  function placeIt({ on, by }) {
    const { wish, stage, room } = state;
    if (known?.no) return NO[known.no] || 'Nobody can play this link.';
    if (by === 'tab') {
      return on ? 'Open it in another tab and press play there. Then pick that tab.'
        : 'Only its own page plays this. Open it on a computer with Chrome and share the tab from there.';
    }
    if (!on) return `This needs a computer with Chrome in the room, code ${room.slice(0, 3)}\u00A0${room.slice(3)}.`;
    if (wish?.state === 'asks' || slow) return `Press Play on ${wish.on}.`;
    if (by === 'wish') return `Plays through ${on.name}, on all devices.`;
    if (by === 'stage' && stage !== 'open') return stage === 'opening' ? 'Press Allow in the small window.' : askLine;
    return `Plays from ${thisDevice(state)}, on all devices.`;
  }

  function drawLink() {
    hide(go, !found || !!known?.no);
    hide(whereShape, true);
    hide(alone, true);
    linkFace.classList.remove('asks');
    if (!found) {
      put(service, 'No link');
      put(song, '');
      put(where, 'Copy the whole address of a song, a video or a radio stream.');
      return;
    }
    const place = placeFor(found), { on, by } = place, { wish } = state;
    const waits = wish?.state === 'asks' || slow, isSent = wish?.state === 'sent' || waits;
    const [large, line] = nameIt();
    put(service, large);
    service.classList.toggle('long', large.length > 11);
    put(song, line);
    put(where, placeIt(place));
    linkFace.classList.toggle('asks', waits);
    if (on && !known?.no) { whereShape.className = `shape shape-${on.kind}`; hide(whereShape, false); }
    hide(alone, !!on && !known?.no);
    // The player window waits for a click of its own, or for one here.
    const asksAgain = busy && by === 'stage' && state.stage === 'opening';
    go.disabled = isSent || (busy && !asksAgain);
    put(goWords, !on ? copied ? 'Link copied' : navigator.share ? 'Send the room’s link' : 'Copy the room’s link'
      : waits ? `Waiting for ${wish.on}` : isSent ? `Asking ${wish.on}` : asksAgain ? 'Ask again' : busy ? 'Starting' : by === 'tab' ? 'Pick that tab' : 'Play');
    const from = on ? takesOver() : '';
    put(goSub, from);
    hide(goSub, !from);
  }

  const takesOver = () => {
    const who = whoPlays(state);
    return who && !who.self ? `Takes over from ${who.name}` : '';
  };

  // ---------------------------------------------------------------- the ways

  const picker = h('input', {
    type: 'file', multiple: true, accept: 'audio/*,video/*', hidden: true,
    onchange() { if (picker.files.length) files([...picker.files]); picker.value = ''; },
  });
  const files = list => run(() => mine.choose('file', { file: list[0], files: list }));

  const way = (id, name, words, act) => h('button', { type: 'button', 'data-pick': id, onclick: act }, icon(id, 30), h('b', {}, name), h('span', {}, words));
  const ways = {
    tab: way('tab', 'A browser tab', 'Spotify with your own account, or anything else', () => run(() => mine.choose('tab'))),
    file: way('file', 'Own files', 'Songs or a film', () => picker.click()),
    radio: way('radio', 'Radio', STATIONS.slice(0, 2).map(s => s.name).join(', '), () => { show('radio'); radioFace.querySelector('button').focus(); }),
    mic: way('mic', 'Microphone or line-in', 'A record player, an instrument', () => run(() => mine.choose('mic'))),
    test: way('test', 'Test beat', 'Is everybody together?', () => run(() => mine.choose('test'))),
  };
  const waysFace = h('div', { class: 'ps-face ps-ways' }, Object.values(ways));

  const radioFace = h('div', { class: 'ps-face ps-ways ps-radio' }, STATIONS.map(({ name, about, url }) =>
    h('button', { type: 'button', onclick: () => run(() => mine.choose('link', { link: url, title: name })) }, h('b', {}, name), h('span', {}, about))));

  // ---------------------------------------------------------------- what went wrong

  const wrongTitle = h('h3');
  const wrongText = h('p');
  const wrongDo = h('button', { class: 'ps-go', type: 'button' }, h('b'));
  const troubleFace = h('div', { class: 'ps-face ps-found', role: 'alert' }, wrongTitle, wrongText, wrongDo);
  const again = label => [label, retry && (() => run(retry))];
  const pickFiles = label => [label, () => picker.click()];
  const other = ['Something else', () => reset()];
  const TROUBLE = {
    'capture-denied': e => e.system
      ? ['Chrome is not allowed to', 'Allow it to record the screen in the settings of this computer, then try again.', again('Try again')]
      : ['Nothing was shared', 'Pick the tab with the music in Chrome’s window, then press Share.', again('Try again')],
    'no-audio': () => ['There was no sound', 'Switch on “Also share tab audio” in Chrome’s window, then press Share.', again('Share again')],
    'not-a-tab': () => ['That was not a tab', 'Only a tab can be held back until everybody plays it. Spotify works in one too: open.spotify.com.', again('Pick a tab')],
    'capture-unsupported': () => ['Not in this browser', 'Chrome and Edge on a computer can pass the sound of a tab on.', pickFiles('Play own files')],
    'mic-denied': () => ['The microphone is blocked', 'Allow it in the browser, next to the address, then try again.', again('Try again')],
    'mic-missing': () => ['No microphone found', 'Plug one in, or a cable into the line input.', again('Try again')],
    'stage-blocked': () => ['One more click', 'The browser did not open the player window.', again('Play')],
    'stage-closed': () => ['The player window is closed', 'It has to stay open. Behind other windows is fine.', again('Open it again')],
    'link-failed': () => ['It did not start', 'The service does not answer right now.', again('Try again')],
    'link-short': () => ['Too short', NO['link-short'], other],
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
    const [name, words, [label, act]] = (TROUBLE[e.code] || (() => ['That did not work', e.message || 'Try it once more.', again('Try again')]))(e);
    put(wrongTitle, name);
    put(wrongText, words);
    put(wrongDo.firstChild, label);
    wrongDo.onclick = act;
    hide(wrongDo, !act);
  }

  // ---------------------------------------------------------------- the sheet

  const takes = h('p', { class: 'ps-takes' });
  const away = h('button', { class: 'ps-round', type: 'button', onclick: leave });
  const faces = { ways: waysFace, link: linkFace, radio: radioFace, trouble: troubleFace };
  const body = h('div', { class: 'ps' },
    h('header', {}, h('div', {}, h('h2', { tabindex: -1 }, 'Play from here'), takes), away),
    form, h('div', { class: 'ps-body' }, Object.values(faces)), picker);
  const el = h('dialog', {
    class: 'ps-sheet', 'aria-label': 'Play something from here',
    onclick(e) { if (e.target === el) close(); },
    oncancel(e) { e.preventDefault(); leave(); },
  }, body);

  function show(next) {
    if (next === face) return;
    face = next;
    for (const [name, box] of Object.entries(faces)) { box.classList.toggle('on', name === face); box.inert = name !== face; }
    away.replaceChildren(icon(inside() ? 'back' : 'close', 26));
    away.setAttribute('aria-label', inside() ? 'Back' : 'Close');
  }
  // One step back from the radio and from what went wrong, out of the sheet from everywhere else.
  const inside = () => face === 'radio' || face === 'trouble';
  function leave() { if (inside()) reset(); else close(); }
  function reset() {
    field.value = '';
    found = known = null;
    if (state.error) session.dismissError();
    show('ways');
    draw(state);
  }

  function open() {
    if (el.open) return;
    if (!state.error) reset();
    el.showModal();
    el.querySelector('h2').focus({ preventScroll: true }); // not the field: on a phone that would bring the keyboard up
    draw(state);
  }
  function close() {
    if (state.error) session.dismissError();
    if (el.open) el.close();
  }

  // Straight from the click: choosing a tab, a file or the microphone needs one.
  let runs = 0;
  async function run(start) {
    const mineNow = ++runs;
    retry = start;
    busy = true;
    if (state.error) { session.dismissError(); show(found ? 'link' : 'ways'); }
    draw(session.state);
    try { await start(); } catch { /* the session says it in state.error */ }
    if (mineNow !== runs) return; // pressed once more meanwhile: that one decides
    busy = false;
    state = session.state;
    if (state.error?.code === 'replaced') { session.dismissError(); state = session.state; } // somebody was faster, that is no trouble
    if (!state.error) close(); else { drawTrouble(state.error); show('trouble'); if (!el.open) open(); }
    draw(state);
  }

  function preview() {
    const isSpotify = /spotify/.test(state.wish?.link || mine.link || '');
    open();
    drawTrouble({ code: 'preview', message: isSpotify ? 'For whole songs pick a tab with open.spotify.com.' : 'For whole songs pick a tab where you are logged in.' });
    show('trouble');
  }

  let shown = {};
  function draw(next) {
    const was = state;
    state = next;
    if (state.error && state.error.code !== 'replaced' && state.error !== shown.error && state.phase !== 'error' && !busy) {
      drawTrouble(state.error);
      show('trouble');
      open();
    }
    shown.error = state.error;

    // Somebody else's computer: it answers by the wish.
    const { wish } = state;
    if (wish?.state === 'sent' && !asking) asking = setTimeout(() => { slow = true; draw(state); }, ASKING_LONG);
    if (wish?.state !== 'sent' && asking) { clearTimeout(asking); asking = 0; slow = false; }
    if (el.open && ['sent', 'asks'].includes(was.wish?.state) && wish?.state === 'playing') close();
    if (el.open && wish?.state === 'failed' && was.wish?.state !== 'failed') {
      retry = () => mine.wish(wish.link);
      drawTrouble({ message: `${wish.on} could not play this link.` });
      show('trouble');
    }
    if (!el.open) return;

    const me = state.devices.find(d => d.self);
    el.style.setProperty('--device', me?.color || state.color);
    put(takes, takesOver() || 'Everybody in the room hears it');
    hide(ways.tab, !canTab());
    hide(ways.mic, !state.can.mic);
    body.toggleAttribute('data-busy', busy);
    paste.replaceChildren(field.value ? 'Clear' : 'Paste');
    hide(paste, !field.value && !navigator.clipboard?.readText);
    drawLink();
  }

  show('ways');
  return { el, open, close, draw, run, files, preview };
}
