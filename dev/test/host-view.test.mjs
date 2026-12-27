// The start page and the page of a room in a real Chrome, used with keyboard and mouse, against the mock session. What plays
// and the sheet behind it: play-sheet.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lab.mjs';

let l, page;
const errors = [];
before(async () => {
  l = await lab({ quiet: true });
  page = l.page;
  page.on('pageerror', e => errors.push(e.message));
}, { timeout: 200_000 });
after(() => l?.close());

const sleep = ms => new Promise(r => setTimeout(r, ms));
const state = path => page.evaluate(p => p.split('.').reduce((o, k) => o?.[k], window.unison.state), path);
const device = id => page.evaluate(i => window.unison.state.devices.find(d => d.id === i), id);
const text = sel => page.$eval(sel, e => e.textContent);
const shown = sel => page.$eval(sel, e => e.checkVisibility());

async function open(query, width = 1440, height = 900) {
  await page.setViewport({ width, height });
  await page.goto(`${l.url}/index.html?mock${query}`);
  await page.waitForSelector(query.includes('home') ? '.hm' : '.hv');
  await sleep(300);
}

const show = async name => { await page.evaluate(n => import('/dev/lab/strip-states.js').then(m => m[n]()), name); await frames(); };
// The pages draw once a frame, and a busy Mac takes its time for one.
const frames = () => page.evaluate(() => new Promise(done => { let n = 4; const next = () => (n-- ? requestAnimationFrame(next) : setTimeout(done, 60)); next(); }));

test('home: a code in lower case jumps in by itself', async () => {
  await open('&home');
  await page.click('.hm-code');
  await page.keyboard.type('k7m-x2');
  assert.equal(await text('.hm-cells'), 'K7MX2');
  assert.equal(await page.evaluate(() => location.hash), '');
  await page.keyboard.type('p');
  await page.waitForFunction(() => location.hash === '#K7MX2P', { timeout: 3000 });
});

test('home: a pasted link works, a letter no code has is explained', async () => {
  await open('&home');
  await page.click('.hm-code');
  await page.keyboard.type('o');
  assert.match(await text('#hm-note'), /never contain/);
  await page.evaluate(() => {
    const input = document.querySelector('.hm-code input');
    input.value = 'https://somewhere.example/unison/#p4rty9';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => location.hash === '#P4RTY9', { timeout: 3000 });
});

test('home: two ways, open or join, and both fit on the first screen', async () => {
  for (const [w, h] of [[1440, 900], [1100, 700], [820, 1180], [390, 844], [390, 664], [360, 640]]) {
    await open('&home', w, h);
    assert.equal((await page.$$('.hm-way')).length, 2);
    const low = await page.$eval('.hm-foot', e => e.getBoundingClientRect().bottom);
    assert.ok(low <= h, `${w}x${h}: ends at ${low}`);
  }
  await open('&home');
  await page.click('.hm-go');
  await page.waitForSelector('.hv');
  assert.equal(await page.$eval('.ps-sheet', e => e.open), false, 'the room comes first, nobody is asked what to play');
});

const STATES = {
  tab: () => {},
  silent: () => window.unison.mockSet({ phase: 'paused' }),
  taken: () => { window.unison.mockSet({ phase: 'live' }); window.unison.mockTakeover('d4'); },
  long: () => window.unison.mockTakeover('d1', { title: 'Khruangbin – Evan Finds the Third Room (Official Video) – YouTube', kind: 'tab', controls: null }),
  mine: () => window.unison.chooseSource('file', { files: [new File(['x'], 'One.mp3'), new File(['x'], 'Two.mp3')] }),
  opening: () => window.unison.mockSet({ stage: 'opening' }),
  listening: () => import('/dev/lab/strip-states.js').then(m => m.listening()),
  together: () => import('/dev/lab/strip-states.js').then(m => m.together()),
  apart: () => import('/dev/lab/strip-states.js').then(m => m.apart()),
  clicked: () => window.unison.mockSet({ lineup: null, tuning: { step: 'done', id: null, done: 3, total: 3, message: '', results: { d1: { heard: true, offsetMs: 40 }, d2: { heard: true, offsetMs: 47.3 }, d3: { heard: false, offsetMs: null } } } }),
  delay: () => { window.unison.mockSet({ tuning: null }); window.unison.setDelay('manual', 300); document.querySelector('.hv-delay .btn').click(); },
  surround: () => { document.querySelector('.hv-delay .btn').click(); window.unison.mockSet({ signal: { up: 0, total: 3 } }); window.unison.setLayout('surround'); },
  details: () => document.querySelectorAll('.hv-more')[1].click(),
  empty: () => { document.querySelectorAll('.hv-more')[1].click(); window.unison.mockTakeover('d1'); window.unison.mockSet({ playing: null, phase: 'idle' }); },
};

test('host: one screen without scrolling, and nothing below the slab ever moves', async () => {
  for (const [w, h] of [[1440, 900], [1920, 1080], [1100, 700]]) {
    await open('', w, h);
    const places = {};
    for (const [name, go] of Object.entries(STATES)) {
      await page.evaluate(go);
      if (name === 'surround') await page.waitForSelector('.cut', { timeout: 6000 });
      await frames();
      const over = await page.evaluate(() => {
        const box = s => document.querySelector(s).getBoundingClientRect();
        const cut = ['.lineup > p', '.now-from', '.now-title', '.hv-stage', '.now-acts button', '.lineup-row'].flatMap(s => [...document.querySelectorAll(s)]).filter(e => e.checkVisibility());
        return {
          x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight,
          room: box('.hv-room').bottom - innerHeight, join: box('.hv-join').bottom - innerHeight, devices: box('.hv-devices').bottom - innerHeight,
          words: Math.max(...cut.map(e => Math.max(e.scrollWidth - e.clientWidth, e.matches('p:not(.now-from), h1') ? e.scrollHeight - e.clientHeight - 6 : 0))),
        };
      });
      for (const [side, by] of Object.entries(over)) assert.ok(by <= 0.5, `${w}x${h} ${name}: ${side} too big by ${by}`);
      places[name] = await page.evaluate(() => ['.hv-main', '.room-slot', '.hv-list', '.lineup-row', '.now-go'].map(s => {
        const r = document.querySelector(s).getBoundingClientRect();
        return `${s} ${Math.round(r.top)}`;
      }).join(' '));
    }
    assert.equal(new Set(Object.values(places)).size, 1, `${w}x${h}: ${JSON.stringify(places, null, 1)}`);
  }
});

test('host: "in sync" is said only after a microphone has listened and nothing speaks against it', async () => {
  await open('&devices=3');
  const all = () => page.evaluate(() => ['.hv-verdict', '.hv-list', '.room-devices', '.lineup'].map(s => {
    const e = document.querySelector(s).cloneNode(true);
    for (const x of e.querySelectorAll('[hidden], option')) x.remove();
    return e.textContent;
  }).join(' | '));
  await show('getting');
  assert.doesNotMatch(await all(), /in sync/i);
  await show('untuned');
  assert.match(await all(), /All 3 keep time/);
  assert.doesNotMatch(await all(), /in sync/i);
  await show('tuned');
  assert.match(await all(), /All 3 in sync/);
  await show('together');
  await show('apart');
  await page.evaluate(() => window.unison.mockSet({ devices: window.unison.state.devices.map(d => ({ ...d, tuned: true })) }));
  await frames();
  assert.match(await all(), /Heard 62 ms apart/);
  assert.doesNotMatch(await all(), /in sync/i, 'the ear is right, not what was measured before');
});

test('host: asks for lining up until it is done, then never again for the same devices', async () => {
  await open('&devices=3');
  const lead = () => page.evaluate(() => ({
    button: document.querySelector('.lineup-go').classList.contains('primary'),
    link: [...document.querySelectorAll('.hv-link')].some(b => b.textContent === 'Line them up' && b.checkVisibility()),
  }));
  await show('untuned');
  assert.deepEqual(await lead(), { button: true, link: true });
  // One of them stands in another room and is not heard. It stays as it was, and nobody is asked a second time.
  await page.evaluate(() => window.unison.mockSet({
    lineup: { step: 'done', done: 0, total: 0, spreadMs: .4, beforeMs: 9, why: 'unheard' },
    devices: window.unison.state.devices.map(d => ({ ...d, tuned: d.id !== 'd2' })),
  }));
  await frames();
  await page.evaluate(() => window.unison.mockSet({ lineup: null }));
  await frames();
  assert.deepEqual(await lead(), { button: false, link: false });
  assert.match(await text('.hv-stage'), /Pixel 9 is not lined up yet/);
  // Somebody new is another matter.
  await page.evaluate(() => {
    const [, d] = window.unison.state.devices;
    window.unison.mockSet({ devices: [...window.unison.state.devices, { ...d, id: 'new', name: 'New one', tuned: false }] });
  });
  await frames();
  assert.deepEqual(await lead(), { button: true, link: true });
});

test('host: rows are updated, never rebuilt', async () => {
  await open('');
  const count = await page.evaluate(async () => {
    const rows = [...document.querySelectorAll('.hv-list > li')];
    const kinds = {};
    const watch = new MutationObserver(list => {
      for (const m of list) if (!(m.target.parentElement || m.target).closest('.room-slot') && m.attributeName !== 'style') {
        const what = m.type + ' ' + (m.attributeName || m.target.className || m.target.parentElement?.className);
        kinds[what] = (kinds[what] || 0) + 1;
      }
    });
    watch.observe(document.querySelector('.hv'), { subtree: true, childList: true, characterData: true, attributes: true });
    await new Promise(r => setTimeout(r, 3200));
    watch.disconnect();
    return { kinds, same: rows.every((r, i) => document.querySelectorAll('.hv-list > li')[i] === r) };
  });
  assert.ok(count.same);
  // The mock moves the numbers of two devices once a second. They stand in the folded details, so nothing may change.
  assert.deepEqual(count.kinds, {});
});

test('host: everything about a device works by keyboard', async () => {
  await open('');
  await page.focus('.hv-list > li:nth-child(2) .hv-name');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Pink one');
  await page.keyboard.press('Enter');
  assert.equal((await device('d1')).name, 'Pink one');
  await frames();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Pink one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Wrong');
  await page.keyboard.press('Escape');
  assert.equal((await device('d1')).name, 'Pink one');

  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  assert.equal((await device('d1')).muted, true);
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowLeft');
  const d = await device('d1');
  assert.ok(Math.abs(d.gain - .79) < .001 && !d.muted, 'moving the volume takes the mute away');

  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  assert.equal(outline, 'solid', 'one sees where the keyboard is');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.hv-details');
  await page.click('.hv-details [aria-label="1 ms earlier"]');
  await page.click('.hv-details [aria-label="1 ms earlier"]');
  assert.equal((await device('d1')).trim, -2);
  await frames();
  assert.match(await text('.hv-trim'), /plays earlier|set by the microphone/);

  const remove = await page.$('.hv-details .hv-does .btn:last-child');
  await remove.click();
  assert.ok(await device('d1'), 'one click only asks');
  await remove.click();
  assert.equal(await device('d1'), undefined);
  await frames();
  assert.equal((await page.$$('.hv-list > li')).length, 4);
});

test('host: every way of being connected and every delay has its words', async () => {
  await open('');
  await page.click('.hv-list > li:nth-child(2) .hv-more');
  for (const [path, words] of [['direct', 'Same network'], ['internet', 'Over the internet'], ['relay', 'Through the relay']]) {
    await page.evaluate(p => window.unison.setDevice('d1', { path: p }), path);
    await frames();
    assert.match(await text('.hv-details dd'), new RegExp(words));
  }
  assert.equal(await shown('.hv-delaybox'), false, 'out of the way');
  await page.evaluate(() => window.unison.setDelay('manual', 1000));
  await page.click('.hv-delay .btn');
  await frames();
  assert.match(await text('.hv-delaybox p'), /a second later, the music stays together/);
  await page.focus('.hv-delaybox input[type=range]');
  await page.keyboard.press('End');
  await frames();
  assert.equal(await state('delay.ms'), 2000);
  assert.match(await text('.hv-delaybox p'), /two seconds later/);
  await page.keyboard.press('Escape');
  assert.equal(await shown('.hv-delaybox'), false);
  await page.click('.hv-delay .btn');
  await page.click('.hv-code');
  assert.equal(await shown('.hv-delaybox'), false, 'a click beside it closes it');
});

test('host: a phone that opened the room has the slab under the thumb, wherever the page is scrolled', async () => {
  await open('&devices=5', 390, 844);
  for (const y of [0, 700, 3000]) {
    await page.evaluate(to => scrollTo(0, to), y);
    await frames();
    const { top, bottom } = await page.$eval('.now-go', e => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    assert.ok(top > 700 && bottom <= 844, `at ${y}: ${top} to ${bottom}`);
  }
  // Nothing at the end of the page hides behind it.
  const [end, slab] = await page.evaluate(() => [document.querySelector('.hv-room').getBoundingClientRect().bottom, document.querySelector('.now').getBoundingClientRect().top]);
  assert.ok(end <= slab, `${end} under ${slab}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});

test('host: files dropped anywhere are played, other things are left alone', async () => {
  await open('&idle');
  const drop = files => page.evaluate(names => {
    const data = new DataTransfer();
    for (const [name, type] of names) data.items.add(new File(['x'], name, { type }));
    for (const kind of ['dragenter', 'dragover', 'drop']) {
      document.querySelector('.hv-code').dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }));
    }
  }, files);
  await drop([['notes.txt', 'text/plain']]);
  assert.equal(await state('source'), null);
  await drop([['notes.txt', 'text/plain'], ['Song.flac', ''], ['Two.mp3', 'audio/mpeg']]);
  await frames();
  assert.equal(await state('source.title'), 'Song');
  assert.equal(await shown('.hv-drop').catch(() => false), false);
});

test('host: draws nothing while the page is hidden, and leaves nothing behind', async () => {
  await open('');
  const calls = await page.evaluate(async () => {
    const wait = t => new Promise(r => setTimeout(r, t));
    const real = window.unison.levels;
    let n = 0;
    window.unison.levels = () => { n++; return real(); };
    let hidden = false;
    Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true });
    const turn = async to => { hidden = to; document.dispatchEvent(new Event('visibilitychange')); await wait(100); n = 0; await wait(1000); return n; };
    return { awake: await turn(false), hidden: await turn(true), again: await turn(false) };
  });
  assert.equal(calls.hidden, 0);
  assert.ok(calls.awake > 10 && calls.again > 10, JSON.stringify(calls));

  await page.click('.hv-mark');
  assert.match(await text('.hv-mark'), /End for all/);
  await page.click('.hv-mark');
  await page.waitForSelector('.hm');
  assert.equal(await page.$('.tip'), null);
  assert.deepEqual(errors, []);
});
