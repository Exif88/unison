// The one thing to do on every page, and what lies behind it, against the mock session: "Play a tab" on a computer, the search
// for a song on a phone, taking over and taking back, and the question on a computer that has to open its player window.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { lab } from '../lab.mjs';

const FIND = await readFile(new URL('../lab/find-standin.js', import.meta.url), 'utf8'); // the same shape, fixed songs

// What the services say about a link, so that nothing is asked outside (js/stage/about.js). The link itself is read by the
// real js/stage/link.js.
const ABOUT = `export async function about(link) {
  if (link.id === 'gone4567890') throw Object.assign(new Error('gone'), { code: 'link-gone' });
  return { title: 'Never Gonna Give You Up', artist: 'Rick Astley', picture: '', link };
}`;
const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', STREAM = 'https://stream.example.org/night.mp3';

let l, page;
const errors = [];
before(async () => {
  l = await lab({ quiet: true });
  page = l.page;
  page.on('pageerror', e => errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', r => {
    const body = r.url().endsWith('/js/stage/about.js') ? ABOUT : r.url().endsWith('/js/find/find.js') ? FIND : null;
    return body ? r.respond({ contentType: 'text/javascript', body }) : r.continue();
  });
}, { timeout: 200_000 });
after(() => l?.close());

const sleep = ms => new Promise(r => setTimeout(r, ms));
const set = patch => page.evaluate(p => window.unison.mockSet(p), patch);
const state = path => page.evaluate(p => p.split('.').reduce((o, k) => o?.[k], window.unison.state), path);
const text = sel => page.$eval(sel, e => e.textContent);
const shown = sel => page.$eval(sel, e => e.checkVisibility({ visibilityProperty: true }));
// The pages draw once a frame, and a busy Mac takes its time for one.
const frames = () => page.evaluate(() => new Promise(done => { let n = 4; const next = () => (n-- ? requestAnimationFrame(next) : setTimeout(done, 60)); next(); }));
const press = async words => {
  await page.evaluate(w => {
    const b = [...(document.querySelector('dialog[open]') || document).querySelectorAll('button')].find(e => e.checkVisibility({ visibilityProperty: true }) && e.innerText.replace(/\s+/g, ' ').trim().startsWith(w));
    if (!b) throw new Error(`No button "${w}"`);
    b.click();
  }, words);
  await frames();
};
// As a person types: letter by letter.
const type = async words => {
  await page.click('.now-find');
  await page.keyboard.type(words);
  await page.waitForFunction(() => !document.querySelector('.ps-search').classList.contains('loading'), { polling: 50 });
  await sleep(320);
  await frames();
};
const songs = () => page.$$eval('.ps-songs b', all => all.map(b => b.textContent));
const tapSong = async name => {
  await page.evaluate(n => [...document.querySelectorAll('.ps-songs button')].find(b => b.querySelector('b').textContent === n).click(), name);
  await frames();
};
const isOpen = () => page.$eval('.ps-sheet', e => e.open);
// What the page asks the session for, and still does.
const record = () => page.evaluate(() => {
  window.asked = [];
  for (const name of ['chooseSource', 'wish', 'transport', 'openStage']) {
    const real = window.unison[name];
    window.unison[name] = (...a) => { window.asked.push([name, ...a]); return real(...a); };
  }
});
const asked = () => page.evaluate(() => window.asked.splice(0));

async function phone(phase = 'playing') {
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await page.goto('about:blank');
  await page.goto(`${l.url}/index.html?mock&phase=${phase}#K7MX2P`);
  await page.waitForFunction(() => window.unison && document.querySelector('.now-find')?.checkVisibility());
  await record();
}
async function computer(query = '') {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto('about:blank');
  await page.goto(`${l.url}/index.html?mock${query}`);
  await page.waitForFunction(() => window.unison && document.querySelector('.now-go'));
  await frames();
  await record();
}

test('a computer: one click, and the browser asks which tab', async () => {
  await computer('&idle&devices=1');
  const words = await page.evaluate(() => [...document.querySelectorAll('.now button')].filter(b => b.checkVisibility()).map(b => b.innerText.trim()));
  assert.deepEqual(words, ['Play a tab', 'More'], 'nothing else to decide');
  await press('Play a tab');
  assert.deepEqual(await asked(), [['chooseSource', 'tab', {}]]);
  assert.equal(await isOpen(), false);
  assert.equal(await text('.now-title'), 'Spotify – Web Player');
  await press('Stop');
  assert.equal(await text('.now-title'), 'Nothing is playing');
  await press('More');
  assert.deepEqual(await page.$$eval('.ps-ways [data-pick]', all => all.filter(e => e.checkVisibility()).map(e => e.dataset.pick)), ['file', 'radio', 'mic', 'test']);
  await press('Test beat');
  assert.deepEqual(await asked(), [['chooseSource', 'test', {}]]);
  assert.equal(await isOpen(), false);
});

test('a phone: a field, the songs while typing, one tap', async () => {
  await phone('quiet');
  const words = await page.evaluate(() => [...document.querySelectorAll('.now button')].filter(b => b.checkVisibility()).map(b => b.innerText.trim()));
  assert.deepEqual(words, ['Search a song', 'Invite', 'Own files', 'Radio']);
  await page.evaluate(() => window.unison.mockSet({ devices: window.unison.state.devices.map(d => (d.stage === 'closed' ? { ...d, stage: 'open' } : d)) }));
  await page.tap('.now-find');
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.ps-field input')), true, 'the keyboard is up at once');
  await page.keyboard.type('golden br');
  await page.waitForFunction(() => document.querySelectorAll('.ps-songs li').length === 1);
  assert.equal(await page.$eval('.ps-songs button', e => e.innerText.replace(/\s+/g, ' ').trim()), 'Golden Brown The Stranglers 3:28');
  assert.equal(await page.$eval('.ps-songs .ps-mark', e => e.getAttribute('aria-label')), 'from YouTube');
  assert.ok((await page.evaluate(() => window.searched)).length < 4, 'not every letter is a question');
  await sleep(400); // the sheet has come up
  await page.evaluate(() => { window.row = document.querySelector('.ps-songs button'); });
  await page.keyboard.type('o');
  await sleep(400);
  assert.equal(await page.evaluate(() => window.row.isConnected), true, 'the same song stays under the finger');
  await page.tap('.ps-songs button');
  await frames();
  assert.equal(await isOpen(), false, 'the sheet is gone at once');
  assert.deepEqual(await page.evaluate(() => window.played), ['Golden Brown']);
  assert.equal(await text('.now-title'), 'Golden Brown', 'and its name is there before the sound');
  assert.equal(await text('.now-from'), 'Coming');
  await page.waitForFunction(() => window.unison.state.playing);
  await frames();
  assert.equal(await page.$eval('.now', e => e.classList.contains('waits')), false);
});

test('what was found stays until the next answer is here, and an old answer never replaces a new one', async () => {
  await phone('quiet');
  await type('golden');
  const before = await songs();
  assert.equal(before.length, 7);
  await page.evaluate(() => { window.findSlow = 900; });
  await page.keyboard.type(' sl');
  await sleep(400);
  assert.deepEqual(await songs(), before);
  await page.evaluate(() => { window.findSlow = 10; });
  await page.keyboard.type('x');
  await sleep(1300);
  await frames();
  assert.deepEqual(await songs(), [], 'the slow answer about "golden sl" came later and does not count');
  assert.match(await text('.ps-nothing'), /Nothing found for “golden slx”/);
  await page.click('.ps-clear');
  assert.equal(await text('.ps-nothing'), '');
});

test('a pasted link is a result like any other', async () => {
  await phone('quiet');
  await type(VIDEO);
  assert.deepEqual(await songs(), ['Never Gonna Give You Up']);
  await tapSong('Never Gonna Give You Up');
  assert.deepEqual(await asked(), [['wish', VIDEO, 'Never Gonna Give You Up']]);
  await phone('quiet');
  await type(STREAM);
  await tapSong('night');
  assert.deepEqual(await asked(), [['chooseSource', 'link', { link: STREAM, title: 'night' }]], 'this one the phone plays by itself');
  await phone('quiet');
  await type('https://youtu.be/gone4567890');
  assert.deepEqual(await songs(), ['Nobody can play this link']);
  await phone('quiet');
  await type('https://music.apple.com/us/album/1440857781');
  await tapSong('Apple Music');
  assert.match(await text('.ps-face.on p'), /Only its own page plays this/);
});

test('a computer needs a click: the phone names it, and goes on when it plays', async () => {
  await phone();
  await page.evaluate(() => { window.unison.wish = async link => window.unison.mockSet({ wish: { link, by: 'Mia’s iPhone', on: 'Notebook', state: 'asks' } }); });
  await type('golden');
  await tapSong('Golden Hour');
  assert.equal(await text('.now-title'), 'Golden Hour');
  assert.equal(await text('.now-from'), 'Press Play on Notebook');
  await page.evaluate(() => window.unison.mockSet({ wish: { ...window.unison.state.wish, state: 'playing' }, playing: { ...window.unison.state.playing, title: 'Golden Hour', kind: 'stage' } }));
  await frames();
  assert.equal(await text('.now-from'), 'From this phone', 'hers, whatever plays it');
});

test('nothing in the room can play a song: one sentence, and what to do', async () => {
  await phone('quiet');
  await page.evaluate(() => window.unison.mockSet({ devices: window.unison.state.devices.filter(d => d.stage === 'none') }));
  await type('golden');
  await tapSong('Golden Hour');
  assert.match(await text('.ps-face.on p'), /^Songs play through a computer\. Open this room on one, in Chrome, with the code K7M\sX2P\.$/);
  assert.deepEqual(await page.$$eval('.ps-face.on button', all => all.filter(b => b.checkVisibility()).length), 2);
  assert.equal(await page.evaluate(() => window.played), undefined);
  assert.deepEqual(await asked(), []);
  // Some songs any device plays by itself.
  await page.keyboard.press('Escape');
  await type('');
  await tapSong('Golden Ticket (Live at the Warehouse)');
  assert.equal((await asked())[0][1], 'link');
  assert.equal(await isOpen(), false);
  await phone('quiet');
  await page.evaluate(() => window.unison.mockSet({ devices: window.unison.state.devices.filter(d => d.stage === 'none') }));
  await type('golden');
  await tapSong('Golden Hour');
  await press('Own files or radio');
  assert.equal(await shown('[data-pick=file]'), true);
  // It failed on the way.
  await phone('quiet');
  await page.evaluate(() => { window.unison.wish = async link => { window.unison.mockSet({ wish: { link, by: 'x', on: 'Notebook', state: 'sent' } }); }; });
  await type('golden');
  await tapSong('Golden Hour');
  await page.evaluate(() => window.unison.mockSet({ wish: { ...window.unison.state.wish, state: 'failed' } }));
  await frames();
  assert.equal(await text('.ps-face.on h3'), 'It did not start');
  assert.equal(await page.$eval('.now', e => e.classList.contains('waits')), false);
});

test('radio: a tap on a station, and all of them can be reached', async () => {
  await phone('quiet');
  await press('Radio');
  const last = await page.$eval('.ps-radio', e => {
    const b = e.lastElementChild;
    b.scrollIntoView();
    const r = b.getBoundingClientRect(), box = e.getBoundingClientRect();
    return { name: b.firstChild.textContent, inside: r.bottom <= box.bottom + 1 && r.bottom <= innerHeight };
  });
  assert.equal(last.inside, true);
  await press(last.name);
  const [[kind, what, options]] = await asked();
  assert.deepEqual([kind, what, options.title], ['chooseSource', 'link', last.name]);
  assert.match(options.link, /^https:/);
});

test('taken over: calm words, and mine goes on where it was', async () => {
  await phone('quiet');
  await page.evaluate(() => {
    const data = new DataTransfer();
    for (const name of ['One.mp3', 'Two.mp3']) data.items.add(new File(['x'], name, { type: 'audio/mpeg' }));
    const picker = document.querySelector('.ps input[type=file]');
    picker.files = data.files;
    picker.dispatchEvent(new Event('change'));
  });
  await frames();
  assert.equal(await text('.now-title'), 'One');
  await page.evaluate(() => { window.unison.transport('next'); window.unison.transport('seek', 61_000); });
  await frames();
  await page.evaluate(() => window.unison.mockTakeover('d2'));
  await frames();
  assert.equal(await text('.now-title'), 'Holiday mix');
  assert.equal(await text('.now-from'), 'Pixel 9 took over');
  assert.equal(await isOpen(), false, 'nothing pops up');
  await press('Play mine again');
  assert.equal(await text('.now-title'), 'Two');
  const { position } = await state('playing.controls');
  assert.ok(position >= 61_000 && position < 63_000, `goes on at ${position}`);
  // Stopped by hand is not taken over.
  await press('Stop');
  await page.evaluate(() => window.unison.mockTakeover('d2'));
  await frames();
  assert.doesNotMatch(await page.$eval('.now-quiet', e => e.innerText), /again/);
  // A song that was found comes again through the finder.
  await type('golden');
  await tapSong('Golden Hour');
  await page.waitForFunction(() => window.unison.state.wish?.state === 'playing');
  await page.evaluate(() => window.unison.mockTakeover('d2'));
  await frames();
  await press('Play mine again');
  assert.deepEqual(await page.evaluate(() => window.played), ['Golden Hour', 'Golden Hour']);
});

test('play, pause, next and the position reach whoever plays', async () => {
  await phone();
  assert.equal(await shown('.now .keys'), false, 'a tab has nothing to press');
  await page.evaluate(() => window.unison.mockTakeover('d2'));
  await frames();
  await page.click('.now .keys-play');
  assert.equal(await state('playing.controls.paused'), true);
  await frames();
  assert.equal(await page.$eval('.now .keys-play', e => e.getAttribute('aria-label')), 'Play');
  await page.click('.now .keys-next');
  assert.equal(await state('playing.controls.index'), 1);
  await page.tap('.sat-tap');
  await sleep(500);
  await page.$eval('.sat-sheet .keys-bar input', e => { e.value = 90_000; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); });
  assert.equal(await state('playing.controls.position'), 90_000);
  await frames();
  assert.equal(await text('.sat-sheet .keys-bar .num'), '1:30');
});

test('what goes wrong is said with the way out, a change of mind is not wrong', async () => {
  await computer('&idle');
  await page.evaluate(() => {
    let first = true;
    const real = window.unison.chooseSource;
    window.unison.chooseSource = async (...a) => { if (!first) return real(...a); first = false; window.unison.mockSet({ error: { code: 'no-audio', message: '' } }); };
  });
  await press('Play a tab');
  assert.equal(await text('.ps-face.on h3'), 'There was no sound');
  await press('Share again');
  assert.equal(await state('source.kind'), 'tab');
  assert.equal(await isOpen(), false);
  await set({ error: { code: 'stage-closed', message: '' } });
  await frames();
  assert.equal(await text('.ps-face.on h3'), 'The player window is closed', 'also when it happens later, by itself');
  await page.keyboard.press('Escape');
  await frames();
  assert.equal(await state('error'), null);
  for (const code of ['replaced', 'capture-denied']) {
    await set({ error: { code, message: '' } });
    await frames();
    assert.equal(await isOpen(), false, `${code}: no trouble`);
    await set({ error: null });
  }
  // The page of a session that broke has its own words.
  await phone();
  await set({ phase: 'error', error: { code: 'failed', message: 'x' } });
  await frames();
  assert.equal(await isOpen(), false);
});

test('Spotify without a login: says that it is only a preview, and how to get the whole song', async () => {
  await computer('&idle');
  const controls = { paused: false, position: 0, duration: 30_000, index: 0, count: 1, preview: true };
  await page.evaluate(async c => {
    await window.unison.chooseSource('stage', { link: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' });
    window.unison.mockSet({ wish: { link: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT', by: 'x', on: 'y', state: 'playing' }, source: { ...window.unison.state.source, controls: c } });
  }, controls);
  await frames();
  assert.equal(await text('.now-from'), 'Only a preview, 30 seconds');
  await press('Whole songs');
  assert.equal(await text('.ps-face.on p'), 'For whole songs pick a tab with open.spotify.com.');
  await asked();
  await press('Pick a tab');
  assert.deepEqual((await asked())[0], ['chooseSource', 'tab', {}]);
});

test('a computer that has to open its player window is asked in letters nobody overlooks', async () => {
  await computer('&idle&devices=3');
  // The page mostly lies behind another tab, where nothing is drawn.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { get: () => window.away, configurable: true });
    window.away = true;
    window.requestAnimationFrame = () => 0;
    window.unison.mockAsk();
  });
  await sleep(150);
  assert.equal(await page.$eval('.ask', e => e.open), true);
  assert.match(await text('.ask'), /Mia’s iPhone wants to play.*Never Gonna Give You Up/);
  assert.match(await page.title(), /Mia’s iPhone wants to play/, 'also while another tab is in front');
  const [box, letters] = await page.$eval('.ask-play', e => [e.getBoundingClientRect().height, parseFloat(getComputedStyle(e).fontSize)]);
  assert.ok(box > 80 && letters > 40);
  await sleep(500); // it has come in
  await page.click('.ask-play');
  assert.deepEqual((await asked())[0], ['chooseSource', 'stage', { link: 'https://youtu.be/dQw4w9WgXcQ' }]);
  assert.equal(await page.title(), 'Unison');
  assert.equal(await page.$eval('.ask', e => e.open), false);
});

test('the first device is gone: one tap, and the room goes on from this one', async () => {
  await phone();
  await page.evaluate(() => window.unison.mockOrphan());
  await sleep(2300); // a hiccup of two seconds changes nothing
  await frames();
  assert.equal(await text('.now-title'), 'Notebook is gone');
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.now button')].filter(b => b.checkVisibility()).map(b => b.innerText.trim())), ['Carry on from here']);
  assert.equal(await page.$eval('.now', e => getComputedStyle(e).opacity), '1');
  await press('Carry on from here');
  assert.equal(await state('hub'), true);
  assert.equal(await shown('.now-find'), true);
});

// Going to another app and back, without going anywhere.
const stayHere = () => page.evaluate(() => {
  for (const a of document.querySelectorAll('.now-app, .ps-other')) a.addEventListener('click', e => { window.went = a.href; e.preventDefault(); }, { capture: true });
});
const clipboard = text => page.evaluate(t => { window.clip = t; Object.defineProperty(navigator, 'clipboard', { value: { readText: async () => { window.reads = (window.reads || 0) + 1; if (window.clip === null) throw new Error('no'); return window.clip; } }, configurable: true }); }, text);

test('at home: three services by name, the search below, everything else behind "More"', async () => {
  await phone('quiet');
  await page.evaluate(() => window.unison.mockHome());
  await frames();
  const seen = () => page.evaluate(() => [...document.querySelectorAll('.now a, .now button')].filter(b => b.checkVisibility()).map(b => b.innerText.trim()));
  assert.deepEqual(await seen(), ['Spotify', 'SoundCloud', 'YouTube', 'Search a song', 'Invite', 'More']);
  assert.equal(await text('.now-how'), 'In Spotify, pick “Web Player (Chrome)”.');
  assert.deepEqual(await page.$$eval('.now-app', all => all.map(a => a.href)), ['https://open.spotify.com/search', 'https://soundcloud.com/search', 'https://www.youtube.com/']);
  const sizes = await page.$$eval('.now-app', all => all.map(a => Math.round(a.getBoundingClientRect().width)));
  assert.equal(new Set(sizes).size, 1, 'three equal ways');
  await press('More');
  assert.deepEqual(await page.$$eval('.ps-ways [data-pick]', all => all.filter(e => e.checkVisibility()).map(e => e.dataset.pick)), ['file', 'radio']);
  // What it plays has the name that somebody gave it, and nothing moves when it begins.
  await page.keyboard.press('Escape');
  const place = () => page.$eval('.now-apps', e => Math.round(e.getBoundingClientRect().top));
  const before = await place();
  await page.evaluate(() => window.unison.mockHome({ playing: 'Golden Brown, The Stranglers' }));
  await frames();
  assert.equal(await text('.now-title'), 'Golden Brown, The Stranglers');
  assert.equal(await text('.now-from'), 'From Home, Spotify');
  assert.equal(await place(), before);
  await set({ offers: null });
  await frames();
  assert.deepEqual((await seen()).slice(0, 2), ['SoundCloud', 'YouTube'], 'only what it offers');
});

test('a computer in Home: one field finds everything, and a sign says where from', async () => {
  await computer('&devices=1');
  await page.goto('about:blank');
  await page.setViewport({ width: 1440, height: 800 });
  await page.goto(`${l.url}/index.html?mock&phase=playing#K7MX2P`);
  await page.waitForFunction(() => window.unison && document.querySelector('.now'));
  await page.evaluate(() => { unison.mockSet({ kind: 'laptop', can: { tab: true, tabMute: true, mic: true, stage: true } }); unison.mockHome(); });
  await frames();
  const seen = () => page.evaluate(() => [...document.querySelectorAll('.now a, .now button')].filter(b => b.checkVisibility()).map(b => b.innerText.trim() || b.ariaLabel));
  assert.deepEqual(await seen(), ['Song or artist, or paste a link', 'Play a tab', 'Invite', 'More']);
  assert.deepEqual([await text('.now-title'), await text('.now-from')], ['Nothing is playing', 'Pick a song. Everybody hears it.']);
  await page.evaluate(() => unison.mockTakeover(unison.state.devices[1].id, { title: 'Golden Brown, The Stranglers', kind: 'tab', controls: { paused: true, position: 9000, duration: 206000, index: 0, count: 2 } }));
  await frames();
  assert.deepEqual(await seen(), ['Play', 'Previous', 'Next', 'Song or artist, or paste a link', 'Play a tab', 'Invite', 'More'].sort((a, b) => (a === 'Previous' ? -1 : 0)));
  assert.equal(await text('.now-from'), 'Paused, from Home, Spotify');
  assert.equal(await page.$eval('.now-title', e => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 3), true, 'its whole name can be read');
  await page.evaluate(() => unison.mockTakeover(unison.state.devices[1].id, { title: 'Kerala, Bonobo', kind: 'tab', controls: { paused: false, position: 9000, duration: 206000, index: 0, count: 2 } }));
  await page.waitForFunction(() => /^0:1\d$/.test(document.querySelector('.now .keys-bar .num').textContent), { timeout: 4000 }); // the position moves
  assert.equal(await page.$eval('.now-title', e => e.scrollWidth <= e.clientWidth), true);
  await page.click('.now-find');
  await frames();
  const [sheet, slab] = await page.evaluate(() => ['.ps', '.now'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return { right: r.right, bottom: r.bottom, top: r.top }; }));
  assert.ok(sheet.bottom <= slab.top, 'it stands above the bar, and what plays stays in sight');
});

test('to SoundCloud and back: "Paste" is all there is, and one tap plays it', async () => {
  await phone('quiet');
  await page.evaluate(() => window.unison.mockHome());
  await frames();
  await stayHere();
  await clipboard('no link in here');
  await page.tap('.now-app:nth-child(2)');
  await frames();
  assert.equal(await page.evaluate(() => window.went), 'https://soundcloud.com/search');
  const share = await page.$eval('.ps-paste', e => { const r = e.getBoundingClientRect(); return r.width * r.height / innerWidth / innerHeight; });
  assert.ok(share > .4, `"Paste" takes ${Math.round(share * 100)} % of the screen`);
  await sleep(400);
  await page.tap('.ps-paste');
  await frames();
  assert.match(await text('.ps-back p'), /^No link yet\. In SoundCloud: Share, Copy link\.$/);
  await clipboard('Listen to Flickermood by Forss on #SoundCloud\nhttps://soundcloud.com/forss/flickermood?si=1');
  await page.tap('.ps-paste');
  await frames();
  assert.deepEqual(await asked(), [['wish', 'https://soundcloud.com/forss/flickermood', 'Never Gonna Give You Up']]);
  assert.equal(await isOpen(), false);
  // Not allowed to look: then by hand.
  await clipboard(null);
  await page.tap('.now-app:nth-child(3)');
  await sleep(500);
  await page.tap('.ps-paste');
  await frames();
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.ps-field input')), true);
});

test('where the browser may look by itself, coming back is enough', async () => {
  await phone('quiet');
  await page.evaluate(() => {
    window.unison.mockHome();
    navigator.permissions.query = async () => ({ state: 'granted' });
    document.hasFocus = () => true;
  });
  await frames();
  await stayHere();
  const old = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
  await clipboard(old);
  await page.tap('.now-app:nth-child(3)');
  await frames();
  const back = () => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await back();
  await frames();
  assert.deepEqual(await asked(), [], 'what lay there before is not what they went for');
  await page.evaluate(v => { window.clip = v; }, VIDEO);
  await back();
  await frames();
  await frames();
  assert.deepEqual(await asked(), [['wish', VIDEO, 'Never Gonna Give You Up']]);
  assert.equal(await isOpen(), false);
});

test('nobody ever reads master, host, hub or slave', async () => {
  const words = () => page.evaluate(() => document.body.innerText + [...document.querySelectorAll('[aria-label], [data-tip], [title]')].map(e => `${e.getAttribute('aria-label')} ${e.dataset.tip} ${e.title}`).join(' '));
  const banned = /\b(master|host|hub|slave|satellite|attach)/i;
  await computer();
  assert.doesNotMatch(await words(), banned);
  await press('Sound');
  assert.doesNotMatch(await words(), banned);
  await phone();
  await type('golden');
  assert.doesNotMatch(await words(), banned);
  await press('Close').catch(() => page.keyboard.press('Escape'));
  assert.doesNotMatch(await page.$eval('.sat', e => e.innerText), /window|computer|link|service/i, 'and on the phone nothing about how it works');
  for (const phase of ['ready', 'searching', 'connecting', 'syncing', 'blocked', 'lost', 'detached', 'kicked']) {
    await set({ phase });
    await sleep(60);
    assert.doesNotMatch(await words(), banned, phase);
  }
  assert.deepEqual(errors, []);
});
