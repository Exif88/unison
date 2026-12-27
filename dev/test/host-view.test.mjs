// Home and host view in a real Chrome, used with keyboard and mouse, against the mock session.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

// Another system than the one this test runs on, until it is taken back.
async function pretend(platform) {
  const { identifier } = await page.evaluateOnNewDocument(p => {
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: p, mobile: false, getHighEntropyValues: async () => ({}) } });
  }, platform);
  return () => page.removeScriptToEvaluateOnNewDocument(identifier);
}
const press = words => page.evaluate(w => [...document.querySelectorAll('.hv button')].find(b => b.checkVisibility() && b.textContent === w).click(), words);
const record = () => page.evaluate(() => {
  const real = window.unison.chooseSource;
  window.asked = [];
  window.unison.chooseSource = (...a) => { window.asked.push(a); return real(...a); };
});
const asked = () => page.evaluate(() => window.asked.splice(0));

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

test('home: attach comes first on a phone, play on a computer, and both fit', async () => {
  for (const [w, h, first] of [[1440, 900, 'Play'], [1100, 700, 'Play'], [390, 844, 'Attach'], [390, 664, 'Attach']]) {
    await open('&home', w, h);
    assert.match(await text('.hm-way:first-child h2'), new RegExp(first), `${w}x${h}`);
    const low = await page.$eval('.hm-way:last-child', e => e.getBoundingClientRect().bottom);
    assert.ok(low <= h, `${w}x${h}: both ways in end at ${low}`);
  }
  await open('&home');
  await page.click('.hm-go');
  await page.waitForSelector('.hv');
});

test('host: one screen without scrolling in every state', async () => {
  const tuning = { step: 'done', id: null, done: 3, total: 3, message: '', results: { d1: { heard: true, offsetMs: 40 }, d2: { heard: true, offsetMs: 47.3 }, d3: { heard: false, offsetMs: null } } };
  const lab = name => `import('./dev/lab/strip-states.js').then(m => m.${name}())`;
  const states = {
    live: () => {},
    original: lab('original'),
    originalError: () => window.unison.mockSet({ error: { code: 'capture-denied', message: '' } }),
    silent: () => window.unison.mockSet({ phase: 'paused', error: null }),
    hushed: () => { window.unison.mockSet({ phase: 'live' }); [...document.querySelectorAll('.hv-ahead .btn')].find(b => b.textContent === 'It is at zero').click(); },
    tab: () => window.unison.chooseSource('tab', { surface: 'browser' }),
    listening: lab('listening'),
    echo: lab('echo'),
    apart: lab('apart'),
    unheard: lab('unheard'),
    back: () => { window.unison.mockSet({ check: null }); return window.unison.chooseSource('tab', { surface: 'browser' }); },
    tuned: t => window.unison.mockSet({ tuning: t }),
    error: () => window.unison.mockSet({ tuning: null, error: { code: 'no-audio', message: '' } }),
    surround: () => { window.unison.mockSet({ error: null, signal: { up: 0, total: 3 } }); window.unison.setLayout('surround'); },
    details: () => document.querySelectorAll('.hv-more')[1].click(),
    hand: () => window.unison.setDelay('manual', 300),
    idle: () => window.unison.stopSource(),
    idleError: () => window.unison.mockSet({ error: { code: 'capture-denied', message: '' } }),
  };
  for (const [w, h] of [[1440, 900], [1920, 1080], [1100, 700]]) {
    await open('', w, h);
    for (const [name, go] of Object.entries(states)) {
      await page.evaluate(go, tuning);
      if (name === 'surround') await page.waitForSelector('.cut', { timeout: 6000 });
      await sleep(120);
      const over = await page.evaluate(() => {
        const box = s => document.querySelector(s)?.getBoundingClientRect();
        const attach = box('.hv-attach'), delay = box('.hv-delay');
        return {
          x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight,
          left: attach.bottom - delay.top, low: delay.bottom - innerHeight,
          // Words that are cut off or run out of their place. With an error above it, the choice may scroll in itself.
          words: Math.max(0, ...['.hv-sub', '.hv-heard p', '.hv-picks em', ...(window.unison.state.error ? [] : ['.hv-picks'])]
            .flatMap(s => [...document.querySelectorAll(s)]).filter(e => e.checkVisibility())
            .map(e => Math.max(e.scrollWidth - e.clientWidth, e.matches('.hv-picks em') ? 0 : e.scrollHeight - e.clientHeight))),
          mid: [...document.querySelectorAll('.hv-mid > *')].filter(e => e.checkVisibility()).at(-1).getBoundingClientRect().bottom - innerHeight,
        };
      });
      for (const [side, by] of Object.entries(over)) assert.ok(by <= 0.5, `${w}x${h} ${name}: ${side} too big by ${by}`);
    }
  }
});

test('host: longer words at the top and below the room move nothing', async () => {
  for (const [w, h] of [[1440, 900], [1100, 700]]) {
    await open('&devices=3', w, h);
    const places = {};
    for (const name of ['tuned', 'untuned', 'original', 'silent', 'hushed', 'listening', 'echo', 'apart', 'unheard']) {
      await page.evaluate(n => { window.unison.mockSet({ check: null, phase: 'live' }); return import('./dev/lab/strip-states.js').then(m => m[n]()); }, name);
      await sleep(300);
      places[name] = await page.evaluate(() => ['.hv-main', '.room-slot'].map(s => {
        const r = document.querySelector(s).getBoundingClientRect();
        return [Math.round(r.top), Math.round(r.height)];
      }).join(' '));
    }
    assert.equal(new Set(Object.values(places)).size, 1, `${w}x${h}: ${JSON.stringify(places, null, 1)}`);
  }
});

test('host: "in sync" is said only after a microphone has listened and nothing speaks against it', async () => {
  await open('&devices=3');
  const all = () => page.evaluate(() => ['.hv-verdict', '.hv-list', '.room-devices', '.hv-sub', '.hv-tune'].map(s => {
    const e = document.querySelector(s).cloneNode(true);
    for (const x of e.querySelectorAll('[hidden], option')) x.remove();
    return e.textContent;
  }).join(' | '));
  const show = async name => { await page.evaluate(n => import('./dev/lab/strip-states.js').then(m => m[n]()), name); await sleep(120); return all(); };

  assert.doesNotMatch(await show('getting'), /in sync/i);
  let words = await show('untuned');
  assert.match(words, /All 3 keep time/);
  assert.match(words, /Keeps time, not tuned yet/);
  assert.doesNotMatch(words, /in sync/i);
  words = await show('tuned');
  assert.match(words, /All 3 in sync/);
  assert.match(words, /In sync, tuned here/);
  words = await show('apart');
  assert.match(words, /Heard 28 ms apart/);
  assert.doesNotMatch(words, /in sync/i, 'the ear is right, not the tuning');

  await page.evaluate(() => { window.unison.mockSet({ check: null }); return window.unison.chooseSource('tab', { surface: 'monitor' }); });
  await sleep(120);
  assert.equal(await text('.hv-count'), 'This computer is 350 ms ahead');
  assert.doesNotMatch(await all(), /in sync/i);
  await page.evaluate(() => window.unison.setDelay('manual', 420));
  await sleep(120);
  assert.equal(await text('.hv-count'), 'This computer is 420 ms ahead');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.hv-head .btn')].some(b => b.checkVisibility() && /in sync/.test(b.textContent))), false);
});

test('host: this computer ahead, and both ways out of it', async () => {

  await open('&devices=3');
  await page.evaluate(() => window.unison.chooseSource('tab', { surface: 'monitor' }));
  await sleep(120);
  assert.ok(await shown('.hv-ahead'));
  assert.equal(await page.$eval('.hv-ahead p a', a => a.href + a.target), 'https://open.spotify.com/_blank');
  // No second copy on top of the original: neither the button nor the volume may switch it on.
  assert.deepEqual(await page.$eval('.hv-list > li:first-child .c-vol', e => [...e.children].map(c => c.disabled)), [true, true]);
  await page.$eval('.hv-list > li:first-child .hv-round', e => e.click());
  assert.equal((await device('d0')).muted, true);

  // The volume of the computer is turned down, which only the person can know.
  await press('It is at zero');
  await sleep(120);
  assert.equal(await shown('.hv-ahead'), false);
  assert.equal(await text('.hv-count'), 'Both others in sync');
  assert.equal(await page.$eval('.hv-list > li:first-child', e => e.classList.contains('sounds')), false);
  await page.evaluate(() => [...document.querySelectorAll('.hv-link')].find(b => b.textContent === 'Not any more').click());
  await sleep(120);
  assert.ok(await shown('.hv-ahead'));

  // Or a tab, straight from there.
  await record();
  await press('Pick that tab');
  await sleep(120);
  assert.deepEqual(await asked(), [['tab', { surface: 'browser' }]]);
  assert.equal(await shown('.hv-ahead'), false);
  assert.equal((await device('d0')).original, false);

  // Shared again later: the volume is no longer known to be at zero.
  await page.evaluate(() => window.unison.chooseSource('tab', { surface: 'monitor' }));
  await sleep(120);
  assert.ok(await shown('.hv-ahead'));

  // A browser that cannot silence a tab must not send anybody there.
  await page.evaluate(() => window.unison.mockSet({ can: { tab: true, tabMute: false, mic: true } }));
  await sleep(120);
  assert.equal(await shown('.hv-ahead [data-pick=tab]'), false);
  assert.match(await text('.hv-ahead'), /Chrome and Edge can/);
});

test('host: asks for the tuning until it is done, then never again for the same devices', async () => {
  await open('&devices=3');
  const lead = () => page.evaluate(() => ({
    button: document.querySelector('.hv-tune .btn').classList.contains('primary'),
    link: [...document.querySelectorAll('.hv-link')].some(b => b.textContent === 'Tune now' && b.checkVisibility()),
  }));
  await page.evaluate(() => import('./dev/lab/strip-states.js').then(m => m.untuned()));
  await sleep(120);
  assert.deepEqual(await lead(), { button: true, link: true });
  // One of them stands in another room and is not heard. It stays untuned, and nobody is asked a second time.
  await page.evaluate(() => window.unison.mockSet({
    tuning: { step: 'done', id: null, done: 3, total: 3, message: '', results: { d0: { heard: true, offsetMs: 0 }, d1: { heard: true, offsetMs: 9 }, d2: { heard: false, offsetMs: null } } },
    devices: window.unison.state.devices.map(d => ({ ...d, tuned: d.id !== 'd2' })),
  }));
  await sleep(120);
  await page.evaluate(() => window.unison.dismissTuning());
  await sleep(120);
  assert.deepEqual(await lead(), { button: false, link: false });
  assert.match(await text('.hv-stage'), /Pixel 9 is not tuned yet/);
  // Somebody new is another matter.
  await page.evaluate(() => {
    const [, d] = window.unison.state.devices;
    window.unison.mockSet({ devices: [...window.unison.state.devices, { ...d, id: 'new', name: 'New one', tuned: false }] });
  });
  await sleep(120);
  assert.deepEqual(await lead(), { button: true, link: true });
});

test('host: checks by ear while the music plays', async () => {
  await open('&devices=3');
  await page.evaluate(() => import('./dev/lab/strip-states.js').then(m => m.tuned()));
  await sleep(120);
  await press('Check by ear');
  await sleep(120);
  assert.equal(await state('check.step'), 'listening');
  assert.match(await text('.hv-heard'), /Listening to the music/);
  await page.waitForFunction(() => window.unison.state.check?.step === 'done');
  await sleep(120);
  assert.match(await text('.hv-heard'), /one sound, 3 ms apart/);
  assert.equal((await page.$$('.hv-marks rect')).length, 3);
  await page.evaluate(() => window.unison.mockSet({ phase: 'paused', check: null }));
  await sleep(120);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.hv-tune .btn')].find(b => b.textContent === 'Check by ear').disabled), true, 'nothing to hear');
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
  await sleep(60);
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
  await sleep(60);
  assert.match(await text('.hv-trim'), /plays earlier|set by the microphone/);

  const remove = await page.$('.hv-details .hv-does .btn:last-child');
  await remove.click();
  assert.ok(await device('d1'), 'one click only asks');
  await remove.click();
  assert.equal(await device('d1'), undefined);
  await sleep(60);
  assert.equal((await page.$$('.hv-list > li')).length, 4);
});

test('host: every way of being connected and every delay has its words', async () => {
  await open('');
  await page.click('.hv-list > li:nth-child(2) .hv-more');
  for (const [path, words] of [['direct', 'Same network'], ['internet', 'Over the internet'], ['relay', 'Through the relay']]) {
    await page.evaluate(p => window.unison.setDevice('d1', { path: p }), path);
    await sleep(60);
    assert.match(await text('.hv-details dd'), new RegExp(words));
  }
  await page.evaluate(() => window.unison.setDelay('manual', 1000));
  await sleep(60);
  assert.match(await text('.hv-delay p'), /a second later, the music stays together/);
  await page.focus('.hv-delay input[type=range]');
  await page.keyboard.press('End');
  await sleep(60);
  assert.equal(await state('delay.ms'), 2000);
  assert.match(await text('.hv-delay p'), /two seconds later/);
});

test('host: choosing, changing, stopping', async () => {
  await open('&idle&devices=1');
  assert.ok(await shown('.hv-choice'));
  await page.focus('[data-pick=test]');
  await page.keyboard.press('Enter');
  await sleep(80);
  assert.equal(await state('source.kind'), 'test');
  assert.equal(await shown('.hv-choice'), false);
  assert.ok(await shown('.hv-room'));
  await page.evaluate(() => [...document.querySelectorAll('.hv-head .btn')].find(b => b.textContent === 'Change').click());
  await sleep(80);
  assert.ok(await shown('.hv-choice'));
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.hv-picks button')), true);
  await page.click('[data-pick=tab]');
  await sleep(80);
  assert.equal(await state('source.kind'), 'tab');
  assert.equal(await shown('.hv-choice'), false);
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
  await sleep(80);
  assert.equal(await state('source.title'), 'Song.flac');
  assert.equal(await shown('.hv-drop').catch(() => false), false);
});

test('host: an error says the way out, and trying again tries the same thing', async () => {
  await open('&idle');
  await page.click('[data-pick=tab]');
  await page.evaluate(() => {
    window.asked = [];
    window.unison.chooseSource = async (...a) => { window.asked.push(a); };
    window.unison.mockSet({ phase: 'idle', source: null, error: { code: 'no-audio', message: '' } });
  });
  await sleep(80);
  assert.match(await text('.hv-wrong'), /Also share tab audio/);
  await press('Share again');
  await sleep(80);
  assert.deepEqual(await page.evaluate(() => window.asked), [['tab', { surface: 'browser' }]]);
  assert.equal(await shown('.hv-wrong'), false);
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
