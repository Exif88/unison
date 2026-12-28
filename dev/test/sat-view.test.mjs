// The page of a phone that joined, against the mock session, in a real Chrome of that size.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lab.mjs';
import { readQr } from './read-qr.mjs';

let l, page;
const open = async (phase = 'ready') => {
  await page.goto('about:blank');
  await page.goto(`${l.url}/index.html?mock&phase=${phase}#K7MX2P`);
  await page.waitForFunction(() => window.unison && document.querySelector('.sat-play'));
  await page.waitForFunction(() => document.querySelector('.sat').style.getPropertyValue('--device'));
};
const set = patch => page.evaluate(p => window.unison.mockSet(p), patch);
const visible = sel => page.$eval(sel, e => e.checkVisibility());
const text = sel => page.$eval(sel, e => e.textContent);
const press = words => page.evaluate(w => [...document.querySelectorAll('.sat-sheet button')].find(b => b.textContent === w).click(), words);
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  l = await lab({ quiet: true });
  page = l.page;
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
});
after(() => l.close());

test('Join works straight from the tap and takes the name along', async () => {
  await open();
  await page.evaluate(() => {
    const real = window.unison.attach;
    window.unison.attach = o => { window.called = { ...o, inTap: navigator.userActivation.isActive }; return real(o); };
  });
  await page.$eval('.sat-called input', e => { e.value = 'Kitchen'; e.dispatchEvent(new Event('input')); });
  await page.tap('.sat-go');
  assert.deepEqual(await page.evaluate(() => window.called), { name: 'Kitchen', inTap: true });
  assert.equal(await text('.sat-words h1'), 'Looking for the room');
  await page.waitForFunction(() => document.querySelector('.sat-play').checkVisibility(), { timeout: 6000 });
  assert.equal(await text('.sat-big'), 'Kitchen');
});

test('breathes without a single layout, also on a slow phone', async () => {
  await open('playing');
  await sleep(1500);
  const cdp = await page.createCDPSession();
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  const from = await page.metrics();
  const seen = await page.evaluate(() => new Promise(done => {
    const head = document.querySelector('.sat-head');
    const sizes = new Set(), gaps = [];
    let last = performance.now();
    const start = last;
    requestAnimationFrame(function look(t) {
      sizes.add(head.style.transform);
      gaps.push(t - last); last = t;
      if (t - start < 3000) requestAnimationFrame(look); else done({ sizes: sizes.size, frames: gaps.length, worst: Math.max(...gaps.slice(2)) });
    });
  }));
  const to = await page.metrics();
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const script = (to.ScriptDuration - from.ScriptDuration) * 1000 / seen.frames;
  console.log(`  ${seen.frames} frames in 3 s, worst gap ${seen.worst.toFixed(0)} ms, ${script.toFixed(2)} ms of script a frame at 6x slowdown, ${to.LayoutCount - from.LayoutCount} layouts`);
  assert.ok(seen.sizes > 60, `only ${seen.sizes} different sizes`);
  assert.equal(to.LayoutCount - from.LayoutCount, 0);
  assert.ok(script < 4);
});

test('a short hiccup keeps the picture, a real loss is told', async () => {
  await open('playing');
  await set({ phase: 'syncing' });
  await sleep(700);
  assert.equal(await visible('.sat-play'), true);
  await set({ phase: 'playing' });
  await sleep(1700);
  assert.equal(await visible('.sat-play'), true, 'the timer of the first hiccup must be gone');
  await set({ phase: 'lost' });
  await sleep(500);
  assert.equal(await page.$eval('.sat', e => e.dataset.note), 'full');
  await sleep(1800);
  // Between two radio cells: same place, same name, only silent. And the way back is no new beginning.
  for (const phase of ['lost', 'connecting', 'syncing']) {
    await set({ phase });
    assert.equal(await visible('.sat-play'), true);
    assert.equal(await page.$eval('.sat', e => e.dataset.note), 'hollow');
    assert.equal(await text('.sat-small'), 'Coming back');
  }
  await set({ phase: 'playing' });
  assert.equal(await page.$eval('.sat', e => e.dataset.note), 'full', 'back at once');
  assert.equal(await text('.sat-state'), '');
  await set({ phase: 'blocked' });
  await sleep(2200);
  assert.equal(await text('.sat-words h1'), 'No way through');
});

test('says "in sync" only when a microphone has measured it', async () => {
  await open('playing');
  const now = () => text('.sat-state');
  assert.doesNotMatch(await now(), /in sync/i);
  await set({ tuned: true });
  assert.equal(await now(), 'In sync');
  await set({ inSync: false });
  assert.equal(await now(), 'Getting in time');
});

test('identify lights up the whole screen, also a dimmed and dark one', async () => {
  await open('playing');
  await page.tap('.sat-tap');
  await page.evaluate(() => [...document.querySelectorAll('.sat-foot button')].find(b => b.textContent === 'Dark').click());
  await page.$eval('.sat', e => { e.dataset.dim = ''; });
  await set({ identify: 1 });
  await sleep(120);
  assert.equal(await page.$eval('.sat-flash', e => getComputedStyle(e).opacity), '1');
  assert.equal(await page.$eval('.sat', e => e.hasAttribute('data-dim')), false);
  const changes = await page.$eval('.sat-flash', async e => {
    let up = 0, was = true;
    const end = performance.now() + 2900;
    while (performance.now() < end) {
      await new Promise(requestAnimationFrame);
      const on = getComputedStyle(e).opacity > .5;
      if (on && !was) up++;
      was = on;
    }
    return { up, left: getComputedStyle(e).opacity };
  });
  assert.deepEqual(changes, { up: 2, left: '0' }, 'three flashes, then nothing stays');
  await page.evaluate(() => localStorage.clear());
});

test('controls: volume, timing in both steps, and they leave by themselves', async () => {
  await open('playing');
  const at = () => page.evaluate(() => ({ trim: window.unison.state.trim, gain: window.unison.state.gain, muted: window.unison.state.muted }));
  await page.tap('.sat-tap');
  await sleep(500);
  await press('Timing');
  for (const label of ['10 milliseconds earlier', '1 milliseconds later', '1 milliseconds later']) await page.tap(`[aria-label="${label}"]`);
  assert.equal((await at()).trim, -8);
  assert.equal(await text('.sat-time output'), '8 ms earlier');
  await page.tap('.sat-zero');
  assert.equal((await at()).trim, 0);
  await page.tap('.sat-mute');
  assert.equal((await at()).muted, true);
  assert.equal(await page.$eval('.sat', e => e.dataset.note), 'hollow');
  await page.$eval('.sat-slide input', e => { e.value = 35; e.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.deepEqual(await at(), { trim: 0, gain: .35, muted: false }, 'moving the volume ends the mute');
  await sleep(8000);
  assert.equal(await page.$eval('.sat-sheet', e => e.classList.contains('open')), true);
  await sleep(2600);
  assert.equal(await page.$eval('.sat-sheet', e => e.classList.contains('open')), false);
  assert.equal(await page.$eval('.sat-sheet', e => e.inert), true);
});

test('the slab stays in reach: with the controls open, after a long time, and in the dark only behind one tap', async () => {
  await open('playing');
  const go = () => page.$eval('.now-find', e => {
    const r = e.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return e.contains(top) && r.bottom <= innerHeight;
  });
  assert.equal(await go(), true);
  await page.tap('.sat-tap');
  await sleep(500);
  assert.equal(await go(), true, 'the controls stand on it, not over it');
  const over = await page.evaluate(() => document.querySelector('.sat-foot').getBoundingClientRect().bottom - document.querySelector('.now').getBoundingClientRect().top);
  assert.ok(over <= 0, `the last buttons are ${over} px under the slab`);
  await press('Dark');
  await page.touchscreen.tap(195, 40);
  await sleep(800);
  assert.equal(await page.$eval('.now', e => getComputedStyle(e).opacity), '0');
  await page.tap('.sat-tap');
  await sleep(800);
  assert.equal(await go(), true);
  await page.evaluate(() => localStorage.clear());
  await page.$eval('.sat', e => { e.dataset.dim = ''; });
  assert.equal(await go(), true, 'dimmed is not gone');
});

test('every device in the room can invite: the code to scan, the letters, the link', async () => {
  const { identifier } = await page.evaluateOnNewDocument(() => { navigator.share = async what => { window.sent = what; }; Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 }); }); // as an iPhone has it
  await open('playing');
  await page.removeScriptToEvaluateOnNewDocument(identifier);
  await page.tap('.now-inv');
  await page.waitForSelector('.inv-qr svg');
  await sleep(500);
  assert.equal(await text('.inv h2'), 'Invite');
  assert.equal(await page.$eval('.inv-code', e => [...e.querySelectorAll('[aria-hidden]')].map(s => s.textContent).join('')), 'K7MX2P');
  assert.equal(readQr(await page.screenshot({ type: 'png' })), `${l.url}/#K7MX2P`);
  assert.equal(await text('.inv-give'), 'Send the link');
  await page.tap('.inv-give');
  assert.deepEqual(await page.evaluate(() => window.sent), { title: 'Unison', url: `${l.url}/#K7MX2P` });
  await page.touchscreen.tap(30, 30);
  await sleep(400);
  assert.equal(await visible('.inv'), false, 'a tap beside it closes it');
  assert.equal(await page.$eval('.sat-sheet', e => e.classList.contains('open')), false, 'and opens nothing else');
  // In the room that is always there it says which one it is.
  await page.evaluate(() => window.unison.mockHome());
  await sleep(200);
  await page.tap('.now-inv');
  assert.match(await text('.inv h2'), /^Invite to /);
  await page.tap('.inv-shut');
  await open('playing'); // nobody holds the room any more: nothing to invite to until somebody carries on
  await page.evaluate(() => window.unison.mockOrphan());
  await sleep(200);
  assert.equal(await visible('.now-inv'), false);
});

test('leaves the page as it was', async () => {
  await open('kicked');
  await set({ phase: 'playing' });
  await sleep(200);
  assert.notEqual(await page.$eval('meta[name=theme-color]', e => e.content), '#0E0F11');
  await set({ phase: 'kicked' });
  await page.evaluate(() => [...document.querySelectorAll('.sat-acts button')].find(b => b.textContent === 'Start page').click());
  await page.waitForFunction(() => !document.querySelector('.sat'));
  assert.equal(await page.$eval('meta[name=theme-color]', e => e.content), '#0E0F11');
  assert.equal(await page.evaluate(() => document.body.style.backgroundColor), '');
});
