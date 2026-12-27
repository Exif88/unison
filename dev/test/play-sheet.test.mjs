// "Play something from here" and what goes with it, on a phone and on a computer, against the mock session: what the sheet
// offers, where a link goes, taking over and taking back, and the question on the computer that has to open its player window.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lab.mjs';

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
  page.on('request', r => (r.url().endsWith('/js/stage/about.js') ? r.respond({ contentType: 'text/javascript', body: ABOUT }) : r.continue()));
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
const link = async href => {
  await page.$eval('.ps-link input', (e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }, href);
  await frames();
};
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
  await page.waitForFunction(() => window.unison && document.querySelector('.now-go')?.checkVisibility());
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

test('offers only what this device can do', async () => {
  const ways = () => page.$$eval('.ps-ways [data-pick]', all => all.filter(e => e.checkVisibility()).map(e => e.dataset.pick));
  await phone('quiet');
  await press('Play something from here');
  assert.deepEqual(await ways(), ['file', 'radio', 'mic', 'test']);
  await computer('&idle');
  await press('Play something from here');
  assert.deepEqual(await ways(), ['tab', 'file', 'radio', 'mic', 'test']);
  await set({ can: { tab: true, tabMute: false, mic: false, stage: false } });
  await frames();
  assert.deepEqual(await ways(), ['file', 'radio', 'test'], 'a tab that cannot be silenced is not offered');
});

test('one tap to the sheet, one to the sound, and everybody sees whose it is', async () => {
  await phone('quiet');
  assert.equal(await text('.now-title'), 'Nothing is playing');
  await press('Play something from here');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H2', 'no keyboard comes up by itself');
  await press('Test beat');
  assert.deepEqual(await asked(), [['chooseSource', 'test', {}]]);
  assert.equal(await page.$eval('.ps-sheet', e => e.open), false);
  assert.equal(await text('.now-title'), 'Test beat');
  assert.equal(await text('.now-from'), 'From this phone');
  await press('Stop');
  assert.equal(await text('.now-title'), 'Nothing is playing');
});

test('a link: here when this device can play it, else through a computer', async () => {
  await phone();
  await press('Play something from here');
  await link(STREAM);
  assert.equal(await text('.ps-found h3'), 'Sound');
  assert.equal(await text('.ps-where'), 'Plays from this phone, on all devices.');
  assert.match(await page.$eval('.ps-go', e => e.innerText), /Play\s+Takes over from Notebook/);
  assert.equal(await text('.ps-song'), 'night');
  await press('Play');
  assert.deepEqual(await asked(), [['chooseSource', 'link', { link: STREAM }]]);

  await press('Play something else');
  await link(VIDEO);
  assert.equal(await text('.ps-found h3'), 'YouTube');
  assert.equal(await text('.ps-song'), 'Never Gonna Give You Up, Rick Astley');
  assert.equal(await text('.ps-where'), 'Plays through Notebook, on all devices.');
  await press('Play');
  assert.deepEqual(await asked(), [['wish', VIDEO]]);

  await computer();
  await press('Play something else');
  await link(VIDEO);
  assert.match(await text('.ps-where'), /press Allow/, 'prepares for what the browser asks');
  await page.keyboard.press('Tab');
  await page.focus('.ps-link input');
  await page.keyboard.press('Enter');
  assert.deepEqual((await asked())[0], ['chooseSource', 'stage', { link: VIDEO }]);
});

test('a player window that is open somewhere else plays without a question, so it goes first', async () => {
  await computer();
  await page.evaluate(() => {
    const [me, mia, ...rest] = window.unison.state.devices;
    window.unison.mockSet({ devices: [me, { ...mia, name: 'Office PC', kind: 'desktop', stage: 'open' }, ...rest] });
  });
  await frames();
  await press('Play something else');
  await link(VIDEO);
  assert.equal(await text('.ps-where'), 'Plays through Office PC, on all devices.');
  await press('Play');
  assert.deepEqual((await asked())[0], ['wish', VIDEO]);
});

test('the computer has to be clicked: the phone says so, and closes when it plays', async () => {
  await phone();
  await press('Play something from here');
  await link(VIDEO);
  await set({ wish: { link: VIDEO, by: 'Mia’s iPhone', on: 'Notebook', state: 'asks' } });
  await frames();
  assert.equal(await text('.ps-where'), 'Press Play on Notebook.');
  await set({ wish: { link: VIDEO, by: 'Mia’s iPhone', on: 'Notebook', state: 'playing' } });
  await frames();
  assert.equal(await page.$eval('.ps-sheet', e => e.open), false);
  assert.equal(await text('.now-from'), 'From this phone, through Notebook', 'it is hers, wherever it comes from');
});

test('no computer in the room: says what is missing and what works, and goes on when one arrives', async () => {
  await phone();
  const all = await state('devices');
  await set({ devices: all.filter(d => d.stage === 'none') });
  await press('Play something from here');
  await link(VIDEO);
  assert.match(await text('.ps-where'), /needs a computer with Chrome in the room, code K7M\sX2P/);
  assert.match(await text('.ps-go'), /link/);
  await set({ devices: all });
  await frames();
  assert.equal(await text('.ps-where'), 'Plays through Notebook, on all devices.');
  assert.equal(await text('.ps-go b'), 'Play');
});

test('radio: a tap on a station, and all of them can be reached', async () => {
  await phone('quiet');
  await press('Play something from here');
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

test('says at once what nobody can play, and what only its own page plays', async () => {
  await phone();
  await press('Play something from here');
  await link('https://youtu.be/gone4567890');
  assert.match(await text('.ps-where'), /private or deleted/);
  assert.equal(await shown('.ps-go'), false);
  await link('https://music.apple.com/us/album/1440857781');
  assert.equal(await text('.ps-found h3'), 'Apple Music');
  assert.match(await text('.ps-where'), /on a computer with Chrome/);
  await press('Play own files or radio');
  assert.equal(await page.$eval('.ps-link input', e => e.value), '');
  assert.equal(await shown('[data-pick=file]'), true);
  await computer();
  await press('Play something else');
  await link('https://music.apple.com/us/album/1440857781');
  await press('Pick that tab');
  assert.deepEqual((await asked())[0], ['chooseSource', 'tab', { link: 'https://music.apple.com/us/album/1440857781' }]);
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
  assert.equal(await page.$eval('.ps-sheet', e => e.open), false, 'nothing pops up');
  await press('Play mine again');
  assert.equal(await text('.now-title'), 'Two');
  const { position } = await state('playing.controls');
  assert.ok(position >= 61_000 && position < 63_000, `goes on at ${position}`);
  assert.equal(await shown('.now-again'), false);
  // Stopped by hand is not taken over.
  await press('Stop');
  await page.evaluate(() => window.unison.mockTakeover('d2'));
  await frames();
  assert.equal(await shown('.now-again'), false);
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

test('what goes wrong is said in the sheet, with the way out', async () => {
  await computer('&idle');
  await press('Play something from here');
  await page.evaluate(() => {
    let first = true;
    const real = window.unison.chooseSource;
    window.unison.chooseSource = async (...a) => { if (!first) return real(...a); first = false; window.unison.mockSet({ error: { code: 'no-audio', message: '' } }); };
  });
  await press('A browser tab');
  assert.equal(await text('.ps-face.on h3'), 'There was no sound');
  await press('Share again');
  assert.equal(await state('source.kind'), 'tab');
  assert.equal(await page.$eval('.ps-sheet', e => e.open), false);
  await set({ error: { code: 'stage-closed', message: '' } });
  await frames();
  assert.equal(await text('.ps-face.on h3'), 'The player window is closed', 'also when it happens later, by itself');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await frames();
  assert.equal(await state('error'), null);
  await set({ error: { code: 'replaced', message: '' } });
  await frames();
  assert.equal(await page.$eval('.ps-sheet', e => e.open), false, 'somebody was faster: no trouble');
  // The page of a session that broke has its own words.
  await phone();
  await set({ phase: 'error', error: { code: 'failed', message: 'x' } });
  await frames();
  assert.equal(await page.$eval('.ps-sheet', e => e.open), false);
});

test('Spotify without a login: says that it is only a preview, and how to get the whole song', async () => {
  await computer('&idle');
  await press('Play something from here');
  await link('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');
  await press('Play');
  await page.waitForFunction(() => window.unison.state.source?.kind === 'stage');
  const controls = { paused: false, position: 0, duration: 30_000, index: 0, count: 1, preview: true };
  await page.evaluate(c => window.unison.mockSet({ source: { ...window.unison.state.source, controls: c } }), controls);
  await frames();
  assert.equal(await text('.now-from'), 'Only a preview, 30 seconds');
  await press('Whole songs');
  assert.equal(await text('.ps-face.on h3'), 'Only a preview');
  assert.equal(await text('.ps-face.on p'), 'For whole songs pick a tab with open.spotify.com.');
  await asked();
  await press('Pick a tab');
  assert.deepEqual((await asked())[0], ['chooseSource', 'tab', {}]);
  // A phone sees it too, but it has no tabs to pick.
  await phone();
  await set({ playing: { ...await state('playing'), kind: 'stage', controls } });
  await frames();
  assert.equal(await text('.now-from'), 'Only a preview, 30 seconds');
  assert.doesNotMatch(await page.$eval('.now-acts', e => e.innerText), /Whole/);
});

test('Cancel in the browser is not the end: Play asks again', async () => {
  await computer('&idle');
  await page.evaluate(() => {
    let second = null;
    window.unison.chooseSource = (...a) => {
      window.asked.push(['chooseSource', ...a]);
      if (second) { second(false); window.unison.mockSet({ stage: 'open', source: { kind: 'stage', title: 'x', controls: null } }); return Promise.resolve(true); }
      window.unison.mockSet({ stage: 'opening' });
      return new Promise(done => { second = done; });
    };
  });
  await press('Play something from here');
  await link(VIDEO);
  await press('Play');
  assert.equal(await text('.ps-where'), 'Press Allow in the small window.');
  await press('Ask again');
  assert.equal((await asked()).length, 2);
  assert.equal(await page.$eval('.ps-sheet', e => e.open), false);
});

test('a computer lets everybody play links, or is asked in letters nobody overlooks', async () => {
  await computer('&idle&devices=3');
  await set({ stage: 'closed' });
  await frames();
  await press('Let everyone play links here');
  await press('Press Allow in the small window');
  assert.deepEqual(await asked(), [['openStage'], ['openStage']], 'the window may lie behind this one: once more brings it back');
  await page.waitForFunction(() => window.unison.state.stage === 'open');
  await frames();
  assert.equal(await shown('.links'), false, 'gone once it is open');

  await computer('&idle&devices=3');
  await press('Skip');
  assert.equal(await shown('.links'), false);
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

test('nothing in the sheet moves, whatever it says', async () => {
  for (const open of [phone, computer]) {
    await open();
    await page.click('.now-go');
    await sleep(500);
    const place = () => page.evaluate(() => ['.ps', '.ps-link', '.ps-body'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)].join('+'); }).join(' '));
    const places = { ways: await place() };
    await link(VIDEO); places.link = await place();
    await link(''); await press('Radio'); places.radio = await place();
    await page.evaluate(() => { window.unison.mockSet({ can: { tab: false, tabMute: false, mic: true, stage: false }, devices: window.unison.state.devices.map(d => ({ ...d, stage: 'none' })) }); });
    await link(VIDEO); places.nobody = await place();
    await set({ error: { code: 'not-a-tab', message: '' } }); await frames(); places.trouble = await place();
    assert.equal(new Set(Object.values(places)).size, 1, JSON.stringify(places));
  }
});

test('nobody ever reads master, host, hub or slave', async () => {
  const words = () => page.evaluate(() => document.body.innerText + [...document.querySelectorAll('[aria-label], [data-tip], [title]')].map(e => `${e.getAttribute('aria-label')} ${e.dataset.tip} ${e.title}`).join(' '));
  await computer();
  assert.doesNotMatch(await words(), /\b(master|host|hub|slave|satellite|attach)/i);
  await phone();
  await press('Play something from here');
  assert.doesNotMatch(await words(), /\b(master|host|hub|slave|satellite|attach)/i);
  for (const phase of ['ready', 'searching', 'connecting', 'syncing', 'blocked', 'lost', 'detached', 'kicked']) {
    await set({ phase });
    await sleep(60);
    assert.doesNotMatch(await words(), /\b(master|host|hub|slave|satellite|attach)/i, phase);
  }
  assert.deepEqual(errors, []);
});
