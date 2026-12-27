// The one button that lines everybody up, on a phone and on the page of a room. The session's part is a stand-in here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lab.mjs';

let l, page;
before(async () => { l = await lab({ quiet: true }); page = l.page; }, { timeout: 200_000 });
after(() => l?.close());

const frames = () => page.evaluate(() => new Promise(done => { let n = 4; const next = () => (n-- ? requestAnimationFrame(next) : setTimeout(done, 60)); next(); }));
const set = async patch => { await page.evaluate(p => window.unison.mockSet(p), patch); await frames(); };
const words = () => page.$eval('.lineup > p', e => e.textContent);
const button = () => page.$eval('.lineup-go', e => ({ text: e.textContent, off: e.disabled }));
const called = () => page.evaluate(() => window.called.splice(0));

async function open(path, width, height) {
  await page.setViewport({ width, height, hasTouch: width < 700, isMobile: width < 700 });
  await page.goto('about:blank');
  await page.goto(`${l.url}/index.html${path}`);
  await page.waitForFunction(() => window.unison && document.querySelector('.lineup'));
  await page.evaluate(() => {
    window.called = [];
    const { unison } = window, all = ['lineUp', 'cancelLineUp', 'dismissLineUp', ...(unison.tune ? ['tune'] : [])];
    for (const name of all) unison[name] = async () => { window.called.push(name); if (/^(cancel|dismiss)/.test(name)) unison.mockSet({ lineup: null }); };
  });
  if (width < 700) { await page.tap('.sat-tap'); await new Promise(r => setTimeout(r, 500)); }
  await frames();
}

const run = { step: 'listening', done: 5000, total: 15_000, spreadMs: null, beforeMs: null, why: '' };

test('with music it listens to that, in silence the devices click', async () => {
  await open('?mock&devices=3', 1440, 900);
  assert.match(await words(), /Each one goes silent for a moment/, 'said beforehand');
  await page.click('.lineup-go');
  assert.deepEqual(await called(), ['lineUp']);
  await set({ phase: 'paused' });
  assert.match(await words(), /clicks/);
  await page.click('.lineup-go');
  assert.deepEqual(await called(), ['tune']);
  await set({ devices: await page.evaluate(() => window.unison.state.devices.slice(0, 1)) });
  assert.equal((await button()).off, true);

  await open('?mock&phase=playing#K7MX2P', 390, 844);
  await page.tap('.lineup-go');
  assert.deepEqual(await called(), ['lineUp']);
  await set({ phase: 'quiet' });
  assert.equal((await button()).off, true);
  assert.match(await words(), /Play something first/);
});

test('says the measured number, also when nobody had to move, and what was in the way', async () => {
  await open('?mock&phase=playing#K7MX2P', 390, 844);
  await set({ lineup: run });
  assert.equal((await button()).text, 'Listening');
  assert.equal(await page.$eval('.lineup-go > i', e => e.style.transform), 'scaleX(0.333)');
  await page.evaluate(() => [...document.querySelectorAll('.lineup button')].find(b => b.textContent === 'Cancel').click());
  assert.deepEqual(await called(), ['cancelLineUp']);
  const over = { ...run, step: 'done' };
  for (const [lineup, sentence] of [
    [{ ...over, spreadMs: .4, beforeMs: 38.2 }, 'All together, 0.4 ms apart. Before, it was 38 ms.'],
    [{ ...over, spreadMs: .4, beforeMs: .4 }, 'All together, 0.4 ms apart. Nobody had to move.'],
    [{ ...over, spreadMs: 62, beforeMs: 62 }, '62 ms apart: that is the echo you hear.'],
    [{ ...over, spreadMs: 2.1, beforeMs: 9, why: 'unheard' }, 'All together, 2.1 ms apart. Not all were heard: turn them up.'],
    [{ ...over, step: 'failed', why: 'mic-denied' }, 'The microphone is blocked. Allow it in the browser, next to the address.'],
  ]) {
    await set({ lineup });
    assert.equal(await words(), sentence);
    const cut = await page.$eval('.lineup > p', e => e.scrollHeight - e.clientHeight);
    assert.ok(cut <= 2, `"${sentence}" is ${cut} px too long`);
  }
});

test('the controls stay open while it listens', async () => {
  await open('?mock&phase=playing#K7MX2P', 390, 844);
  await set({ lineup: run });
  await new Promise(r => setTimeout(r, 11_500));
  assert.equal(await page.$eval('.sat-sheet', e => e.classList.contains('open')), true);
});
