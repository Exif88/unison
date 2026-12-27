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

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
let ownAgent;
async function asPhone(is) {
  ownAgent ||= await l.browser.userAgent();
  await page.setUserAgent(is ? { userAgent: PHONE } : { userAgent: ownAgent });
}
const sound = async () => { await page.click('.hv-soundgo'); await frames(); };

async function open(query, width = 1440, height = 900) {
  await asPhone(query.includes('home'));
  await page.setViewport({ width, height });
  await page.goto(`${l.url}/index.html?mock${query}`);
  await page.waitForSelector(query.includes('home') ? '.hm' : '.hv');
  await sleep(300);
}

const press = async words => {
  await page.evaluate(w => [...document.querySelectorAll('.hv button, .hm button')].find(b => b.checkVisibility() && b.textContent.trim() === w).click(), words);
  await frames();
};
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

test('home: open a room or type a code, and both fit on the first screen, lying and standing', async () => {
  for (const [w, h] of [[1920, 1080], [1440, 931], [1024, 700], [844, 390], [820, 1180], [390, 844], [390, 664], [360, 640]]) {
    await open('&home', w, h);
    await page.waitForSelector(w > h ? '.hm.wide .tw .screen' : '.hm.tall .tp .screen');
    const at = await page.evaluate(() => ['.hm h1', '.hm-go', '.hm-ask', '.hm-cells', '.hm-foot'].map(s => {
      const r = document.querySelector(s).getBoundingClientRect();
      return { s, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }));
    for (const r of at) assert.ok(r.left >= 0 && r.top >= 0 && r.right <= w && r.bottom <= h, `${w}x${h}: ${JSON.stringify(r)}`);
    for (const a of at) for (const b of at) {
      const apart = a === b || a.right <= b.left || b.right <= a.left || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
      assert.ok(apart, `${w}x${h}: ${a.s} lies on ${b.s}`);
    }
  }
  await open('&home', 390, 844);
  await press('Open a room');
  await page.waitForSelector('.hv');
});

test('home: every letter of a code puts one device on, and turning the window changes the picture', async () => {
  await open('&home', 1440, 931);
  await page.waitForSelector('.tw .screen');
  const dark = () => page.$$eval('.tw .dev.dark', all => all.length);
  assert.equal(await dark(), 0, 'nobody types: all are on');
  await page.click('.hm-code');
  await page.keyboard.type('k7');
  assert.equal(await dark(), 4, 'two of six are on'); // the notebook has two parts, and is on
  assert.equal(await page.$$eval('.hm-cells .on', all => all.length), 2);
  await page.setViewport({ width: 390, height: 844 });
  await page.waitForSelector('.tp .screen');
  assert.equal(await page.$('.tw'), null);
  assert.equal(await text('.hm-cells'), 'K7', 'what was typed stays');
  await page.evaluate(() => { const input = document.querySelector('.hm-code input'); input.value = ''; input.dispatchEvent(new Event('input')); });
});

test('start page: a room one was in comes first and large, and can be forgotten', async () => {
  const known = async list => {
    await open('&home', 390, 844);
    await page.evaluate(l => { localStorage['unison.rooms'] = JSON.stringify(l.map(r => ({ at: Date.now(), ...r }))); }, list);
    await page.reload();
    await page.waitForSelector('.hm');
    await sleep(200);
  };
  const names = () => page.$$eval('.hm-room > :first-child', all => all.map(e => e.textContent));
  await known([{ code: 'P4RTY9', name: 'MacBook' }, { code: 'K7MX2P', name: 'Home', home: true, at: 5 }, { code: 'AAAAAA', name: 'Last week', at: 5 }]);
  assert.deepEqual(await names(), ['Home', 'MacBook'], 'the one that is always there first and for good, others for a day');
  const [big, small] = await page.$$eval('.hm-room', all => all.map(e => e.getBoundingClientRect().height));
  assert.ok(big > 1.5 * small);
  assert.equal(await shown('.hm-code'), false);
  await press('Type a code');
  assert.equal(await page.evaluate(() => document.activeElement.matches('.hm-code input')), true);
  await page.click('.hm-room:nth-child(2) .hm-forget');
  assert.deepEqual(await names(), ['Home']);
  await page.click('.hm-room .hm-forget');
  assert.equal(await shown('.hm h1'), true, 'as on the first day');
  assert.equal(await page.evaluate(() => localStorage['unison.rooms']), '[]');
  // A computer that knows a room is asked, too.
  await known([{ code: 'K7MX2P', name: 'Home', home: true }]);
  await asPhone(false);
  await page.reload();
  await page.waitForSelector('.hm-room');
  await page.click('.hm-room button');
  await page.waitForFunction(() => location.hash === '#K7MX2P');
  await page.waitForFunction(() => window.unison && window.unison.state.phase !== 'ready', { timeout: 5000 }); // no second tap
  await page.evaluate(() => localStorage.clear());
});

test('a computer has the start page, too, and joining another room from its own is a small thing', async () => {
  await asPhone(false);
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto('about:blank');
  await page.goto(`${l.url}/index.html?mock&home&idle&devices=1`); // the way app.js goes without a code
  await page.waitForSelector('.hm');
  await press('Open a room');
  await page.waitForSelector('.hv');
  await frames();
  assert.equal(await page.$('.hm'), null);
  assert.equal(await shown('.hv-qr'), true);
  await press('Join a room instead');
  assert.equal(await page.evaluate(() => document.activeElement.matches('.hv-elsewhere input')), true);
  await page.keyboard.type('p4rt');
  await press('Stay here');
  assert.equal(await shown('.hv-elsewhere'), false);
  await press('Join a room instead');
  await page.keyboard.type('y9');
  await page.waitForFunction(() => location.hash === '#P4RTY9', { timeout: 3000 });
  // Whoever is in the room would lose it, so it asks once.
  await open('&devices=3');
  await press('Join a room instead');
  assert.equal(await shown('.hv-elsewhere'), false);
  await press('End this room?');
  assert.equal(await shown('.hv-elsewhere'), true);
});

const STATES = {
  tab: () => {},
  silent: () => window.unison.mockSet({ phase: 'paused' }),
  other: () => { window.unison.mockSet({ phase: 'live' }); window.unison.mockTakeover('d4'); },
  long: () => window.unison.mockTakeover('d1', { title: 'Khruangbin – Evan Finds the Third Room (Official Video) – YouTube', kind: 'tab', controls: null }),
  mine: () => window.unison.chooseSource('file', { files: [new File(['x'], 'One.mp3'), new File(['x'], 'Two.mp3')] }),
  tuned: () => import('/dev/lab/strip-states.js').then(m => m.tuned()),
  untuned: () => import('/dev/lab/strip-states.js').then(m => m.untuned()),
  offline: () => window.unison.mockSet({ signal: { up: 0, total: 3 } }),
  empty: () => { window.unison.mockSet({ signal: { up: 2, total: 3 } }); window.unison.mockTakeover('d1'); window.unison.mockSet({ playing: null, phase: 'idle' }); },
};
const SOUND = {
  open: () => document.querySelector('.hv-soundgo').click(),
  clicked: () => window.unison.mockSet({ tuning: { step: 'done', id: null, done: 3, total: 3, message: '', results: { d1: { heard: true, offsetMs: 40 }, d2: { heard: true, offsetMs: 47.3 }, d3: { heard: false, offsetMs: null } } } }),
  delay: () => { window.unison.mockSet({ tuning: null }); window.unison.setDelay('manual', 300); document.querySelector('.hv-delay .btn').click(); },
  surround: () => { document.querySelector('.hv-delay .btn').click(); window.unison.setLayout('surround'); },
  details: () => document.querySelectorAll('.hv-more')[1].click(),
};

test('host: one screen without scrolling, and nothing below the slab ever moves', async () => {
  for (const [w, h] of [[1440, 900], [1920, 1080], [1100, 700]]) {
    await open('', w, h);
    const places = {};
    for (const [name, go] of Object.entries({ ...STATES, ...SOUND })) {
      await page.evaluate(go);
      if (name === 'offline') await page.waitForSelector('.cut', { timeout: 6000 });
      await frames();
      const over = await page.evaluate(() => {
        const low = s => { const e = document.querySelector(s); return e.checkVisibility() ? e.getBoundingClientRect().bottom - innerHeight : 0; };
        const cut = ['.lineup > p', '.now-from', '.now-title', '.now button', '.lineup-row', '.hv-links', '.hv-seg b'].flatMap(s => [...document.querySelectorAll(s)]).filter(e => e.checkVisibility());
        return {
          x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight,
          room: low('.hv-room'), join: low('.hv-links'), devices: low('.hv-sound'),
          words: Math.max(...cut.map(e => Math.max(e.scrollWidth - e.clientWidth, e.matches('p:not(.now-from), h1') ? e.scrollHeight - e.clientHeight - 6 : 0))),
        };
      });
      for (const [side, by] of Object.entries(over)) assert.ok(by <= 0.5, `${w}x${h} ${name}: ${side} too big by ${by}`);
      places[name] = await page.evaluate(() => ['.hv-main', '.hv-list', '.hv-soundgo', '.now-title', '.now-go, .now-find'].map(s => {
        const r = document.querySelector(s).getBoundingClientRect();
        return `${s} ${Math.round(r.left)},${Math.round(r.top)}`;
      }).join(' '));
    }
    assert.equal(new Set(Object.values(places)).size, 1, `${w}x${h}: ${JSON.stringify(places, null, 1)}`);
  }
});

test('host: the first look is the code, what plays and who is here; the rest waits behind "Sound"', async () => {
  await open('');
  const seen = () => page.evaluate(() => Object.fromEntries(['.hv-qr', '.hv-list', '.hv-room', '.lineup', '.hv-delay', '.hv-more', '.c-role'].map(s => [s, document.querySelector(s).checkVisibility()])));
  assert.deepEqual(await seen(), { '.hv-qr': true, '.hv-list': true, '.hv-room': false, '.lineup': false, '.hv-delay': false, '.hv-more': false, '.c-role': false });
  await sound();
  assert.deepEqual(await seen(), { '.hv-qr': false, '.hv-list': true, '.hv-room': true, '.lineup': true, '.hv-delay': true, '.hv-more': true, '.c-role': false });
  assert.ok((await page.$$('.room-device')).length === 5);
  await sound();
  assert.equal(await shown('.hv-qr'), true);
});

test('host: "in sync" is said only after a microphone has listened and nothing speaks against it', async () => {
  await open('&devices=3');
  await sound();
  const all = () => page.evaluate(() => ['.hv-count', '.hv-list', '.room-devices', '.lineup', '.hv-sound'].map(s => {
    const e = document.querySelector(s).cloneNode(true);
    for (const x of e.querySelectorAll('[hidden], option')) x.remove();
    return e.textContent;
  }).join(' | '));
  await show('getting');
  assert.doesNotMatch(await all(), /in sync/i);
  await show('untuned');
  assert.doesNotMatch(await all(), /in sync/i);
  await show('tuned');
  assert.match(await all(), /All 3 in sync/);
  await show('apart');
  await page.evaluate(() => window.unison.mockSet({ devices: window.unison.state.devices.map(d => ({ ...d, tuned: true })) }));
  await frames();
  assert.doesNotMatch(await all(), /in sync/i, 'the ear is right, not what was measured before');
});

test('host: one gentle line while it is worth lining up, then never again for the same devices', async () => {
  await open('&devices=3');
  const hint = () => page.$eval('.hv-sound p', e => (e.checkVisibility() ? e.innerText.trim() : ''));
  await show('tuned');
  assert.equal(await hint(), '');
  await show('untuned');
  assert.match(await hint(), /^Not lined up yet: one may be late\. Line up$/);
  // One of them stands in another room and is not heard. It stays as it was, and nobody is asked a second time.
  await page.evaluate(() => window.unison.mockSet({
    tuning: { step: 'done', id: null, done: 3, total: 3, message: '', results: { d0: { heard: true, offsetMs: 0 }, d1: { heard: true, offsetMs: 9 }, d2: { heard: false, offsetMs: null } } },
    devices: window.unison.state.devices.map(d => ({ ...d, tuned: d.id !== 'd2' })),
  }));
  await frames();
  await page.evaluate(() => window.unison.dismissTuning());
  await frames();
  assert.equal(await hint(), '');
  // Somebody new is another matter.
  await page.evaluate(() => {
    const [, d] = window.unison.state.devices;
    window.unison.mockSet({ devices: [...window.unison.state.devices.map(o => ({ ...o, tuned: true })), { ...d, id: 'new', name: 'New one', tuned: false }] });
  });
  await frames();
  assert.equal(await hint(), 'New one is not lined up yet. Line up');
  await press('Line up');
  assert.equal(await state('tuning.step'), 'listening');
  assert.equal(await shown('.lineup'), true, 'and one sees what happens');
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
  await sound();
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
  await sound();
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
  await page.click('.hv-count');
  assert.equal(await shown('.hv-delaybox'), false, 'a click beside it closes it');
});

test('host: a phone that opened the room has the slab under the thumb, wherever the page is scrolled', async () => {
  await open('&devices=5', 390, 844);
  for (const y of [0, 700, 3000]) {
    await page.evaluate(to => scrollTo(0, to), y);
    await frames();
    const { top, bottom } = await page.$eval('.now-do', e => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    assert.ok(top > 600 && bottom <= 844, `at ${y}: ${top} to ${bottom}`);
  }
  // Nothing at the end of the page hides behind it.
  const [end, slab] = await page.evaluate(() => [document.querySelector('.hv-sound').getBoundingClientRect().bottom, document.querySelector('.now').getBoundingClientRect().top]);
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

  await page.evaluate(() => { location.hash = '#K7MX2P'; });
  await page.waitForSelector('.sat');
  assert.equal(await page.$('.tip'), null);
  assert.deepEqual(errors, []);
});
