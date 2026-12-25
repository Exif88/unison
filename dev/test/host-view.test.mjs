// Home and host view in a real Chrome, used with keyboard and mouse, against the mock session.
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
  const states = {
    live: () => {},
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
          mid: [...document.querySelectorAll('.hv-mid > *')].filter(e => e.checkVisibility()).at(-1).getBoundingClientRect().bottom - innerHeight,
        };
      });
      for (const [side, by] of Object.entries(over)) assert.ok(by <= 0.5, `${w}x${h} ${name}: ${side} too big by ${by}`);
    }
  }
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
  // The mock moves the numbers of two devices once a second. Nothing else has a reason to change.
  assert.deepEqual(Object.keys(count.kinds).filter(k => !/c-ms/.test(k)), [], JSON.stringify(count.kinds));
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
  assert.equal(await page.evaluate(() => document.activeElement.dataset.pick), 'tab');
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
  await page.click('[data-pick=computer]');
  await page.evaluate(() => {
    window.asked = [];
    window.unison.chooseSource = async (...a) => { window.asked.push(a); };
    window.unison.mockSet({ phase: 'idle', source: null, error: { code: 'no-audio', message: '' } });
  });
  await sleep(80);
  assert.match(await text('.hv-wrong'), /Also share audio/);
  await page.click('.hv-wrong .btn');
  await sleep(80);
  assert.deepEqual(await page.evaluate(() => window.asked), [['tab', { surface: 'monitor' }]]);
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
