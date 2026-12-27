// The room map in a real Chrome, moved with a real mouse, finger and keyboard. Page: dev/lab/room.html.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lab.mjs';

let l, page;
before(async () => {
  l = await lab({ quiet: true });
  page = l.page;
  await page.evaluateOnNewDocument(() => {
    window.frames60 = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = fn => raf(t => { window.frames60++; fn(t); });
  });
}, { timeout: 200_000 });
after(() => l?.close());

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function open(query, { width = 1000, height = 700, scale = 1, touch = false } = {}) {
  await page.setViewport({ width, height, deviceScaleFactor: scale, hasTouch: touch });
  await page.goto(`${l.url}/dev/lab/room.html?bare&size=${width}x${height}&${query}`);
  await page.waitForSelector('.room-device');
  await sleep(700); // arrived, fonts there
}
const discs = () => page.$$eval('.room-device', all => all.filter(e => e.dataset.gone == null).map(e => {
  const r = e.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, size: r.width, what: e.querySelector('.room-what').textContent, label: e.getAttribute('aria-label') };
}));
const log = () => page.evaluate(() => window.log.splice(0));
const nearest = all => Math.min(...all.flatMap((a, i) => all.slice(i + 1).map(b => Math.hypot(a.x - b.x, a.y - b.y))));

test('dragging tells the role on the way and the place once', async () => {
  await open('n=6&states=ok&layout=surround');
  const [, mia] = await discs();
  await page.mouse.move(mia.x, mia.y);
  await page.mouse.down();
  await page.mouse.move(180, 400, { steps: 6 });
  await page.mouse.move(120, 640, { steps: 6 });
  await sleep(350);
  assert.equal(await page.$eval('.room-zone.on', e => e.dataset.role), 'rear-left', 'its area is lit');
  let seen = await log();
  assert.deepEqual(seen, [['role', 'd1', 'rear-left']], 'heard while dragging, no place yet');
  await page.mouse.up();
  seen = await log();
  assert.equal(seen.length, 1);
  const [kind, id, pos] = seen[0];
  assert.equal(kind + id, 'moved1');
  assert.ok(pos.x < -0.7 && pos.y > 0.8, JSON.stringify(pos));
  await sleep(350);
  assert.equal(await page.$('.room-zone.on'), null, 'dark again');
});

test('a tap selects, the floor deselects, a drag does neither', async () => {
  await open('n=3&states=ok');
  const [, , pixel] = await discs();
  await page.mouse.click(pixel.x, pixel.y);
  assert.deepEqual(await log(), [['select', 'd2']]);
  assert.equal(await page.$('.room-device:focus-visible'), null, 'the keyboard ring is only for the keyboard');
  await page.mouse.click(500, 560);
  assert.deepEqual(await log(), [['select', null]]);
  await page.mouse.move(pixel.x, pixel.y);
  await page.mouse.down();
  await page.mouse.move(pixel.x - 60, pixel.y + 90, { steps: 4 });
  await page.mouse.up();
  await sleep(50);
  assert.deepEqual((await log()).map(e => e[0]), ['move']);
  await page.mouse.click(pixel.x - 60, pixel.y + 90);
  assert.deepEqual(await log(), [['select', 'd2']], 'the next tap counts again');
});

test('dropped on another device or on you, it finds the free place next to it', async () => {
  await open('n=3&states=ok');
  for (const target of ['device', 'you']) {
    const [host, mia] = await discs();
    const to = target === 'device' ? host : { x: 500, y: 350 };
    await page.mouse.move(mia.x, mia.y);
    await page.mouse.down();
    await page.mouse.move(to.x + 5, to.y + 3, { steps: 5 });
    await page.mouse.up();
    await sleep(600);
    const now = await discs();
    assert.ok(nearest(now) >= now[0].size + 8, `${target}: ${nearest(now)} apart`);
    assert.ok(Math.hypot(now[1].x - to.x, now[1].y - to.y) < 110, `${target}: stays close`);
    if (target === 'you') assert.ok(Math.hypot(now[1].x - 500, now[1].y - 350) > 60);
  }
});

test('Escape puts it back', async () => {
  await open('n=6&states=ok&layout=surround');
  const before = (await discs())[2];
  await page.mouse.move(before.x, before.y);
  await page.mouse.down();
  await page.mouse.move(200, 600, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await sleep(600);
  const now = (await discs())[2];
  assert.ok(Math.hypot(now.x - before.x, now.y - before.y) < 1.5);
  assert.deepEqual((await log()).filter(e => e[0] !== 'role'), [], 'no move, no selection');
  assert.ok(now.label.includes('plays right'), now.label);
});

test('arrow keys move, and pass over what is in the way', async () => {
  await open('n=3&states=ok&layout=surround');
  await page.focus('.room-device:nth-child(2)');
  const places = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('ArrowRight');
    const e = (await log()).filter(x => x[0] === 'move');
    if (!e.length) break;
    places.push(e[0][2].x);
  }
  assert.ok(places.every((x, i) => !i || x > places[i - 1]), 'always further right');
  assert.ok(places.at(-1) > 0.95, 'reaches the wall: ' + places.at(-1));
  await sleep(600);
  assert.ok(nearest(await discs()) > 60);
  assert.ok((await page.$eval('.room [aria-live]', e => e.textContent)).includes('Mia'));
});

test('a finger drags it too', async () => {
  await open('n=3&states=ok&layout=surround', { width: 360, height: 420, touch: true });
  const [, mia] = await discs();
  await page.touchscreen.touchStart(mia.x, mia.y);
  for (let i = 1; i <= 8; i++) await page.touchscreen.touchMove(mia.x + i * 2, mia.y + i * 22);
  await page.touchscreen.touchEnd();
  const seen = await log();
  assert.deepEqual(seen.map(e => e[0]), ['role', 'move']);
  assert.equal(seen[0][2], 'rear-left');
});

test('never a pile, whatever the size', async () => {
  for (const [w, h] of [[320, 320], [360, 640], [700, 400], [1000, 700]]) {
    for (const query of ['n=9&states=ok&stack', 'n=9&layout=surround']) {
      await open(query, { width: w, height: h });
      const all = await discs();
      assert.equal(all.length, 9);
      assert.ok(nearest(all) >= all[0].size, `${w}x${h} ${query}: ${nearest(all).toFixed(1)} for ${all[0].size}`);
      for (const d of all) {
        assert.ok(d.x > d.size / 2 && d.x < w - d.size / 2 && d.y > d.size / 2 && d.y < h - d.size / 2, 'inside the room');
      }
      const overlaps = await page.evaluate(() => {
        const box = e => e.getBoundingClientRect();
        const tags = [...document.querySelectorAll('.room-device:not([data-crowded]) .room-tag')].map(box);
        const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
        const room = box(document.querySelector('.room'));
        return tags.filter((a, i) => tags.slice(i + 1).some(b => hit(a, b)) || a.left < room.left || a.right > room.right
          || a.bottom > room.bottom).length;
      });
      assert.equal(overlaps, 0, `${w}x${h} ${query}: names on top of each other`);
    }
  }
});

test('new devices get a place, leaving ones go', async () => {
  await open('n=3&states=ok');
  await page.evaluate(() => {
    const d = session.state.devices;
    session.mockSet({ devices: [...d, { ...d[1], id: 'new', name: 'New one', x: undefined, y: undefined }] });
  });
  await sleep(400);
  const [move] = await log();
  assert.deepEqual(move, ['move', 'new', { x: -0.7, y: 0.62 }]);
  assert.equal((await discs()).length, 4);
  // gone in the middle of being dragged
  const last = (await discs())[3];
  await page.mouse.move(last.x, last.y);
  await page.mouse.down();
  await page.mouse.move(last.x + 80, last.y, { steps: 3 });
  await page.evaluate(() => session.kick('new'));
  await page.mouse.move(last.x + 120, last.y, { steps: 3 });
  await page.mouse.up();
  await sleep(500);
  assert.equal((await page.$$('.room-device')).length, 3);
});

test('free places keep their distance for a whole crowd', async () => {
  const closest = await page.evaluate(() => {
    const all = [];
    for (let i = 0; i < 20; i++) all.push(freeSpot(all));
    return Math.min(...all.flatMap((a, i) => all.slice(i + 1).map(b => Math.hypot(a.x - b.x, a.y - b.y))));
  });
  assert.ok(closest > 0.25, closest);
});

test('a device getting into step stands out, and stops doing so', async () => {
  await open('n=3&states=ok,syncing,ok');
  const apart = () => page.$eval('.room-device:nth-child(2) .room-ghost', e => +e.style.opacity || 0);
  assert.ok(await apart() > 0.9);
  assert.equal((await discs())[1].what, 'Getting in time');
  await page.evaluate(() => session.setDevice('d1', { state: 'ok' }));
  await sleep(1900);
  assert.equal(await apart(), 0);
});

test('says who is not tuned yet, and how far ahead the original is', async () => {
  await open('n=3&states=ok');
  const what = async () => (await discs()).map(d => d.what);
  assert.deepEqual(await what(), ['Not tuned yet', '', ''], 'the tuned ones need no words');
  await page.evaluate(() => {
    session.setDevice('d0', { original: true, muted: true });
    map.update(session.state.devices, { layout: 'party', ahead: 350 });
  });
  assert.deepEqual(await what(), ['350 ms ahead', '', '']);
  await page.evaluate(() => map.update(session.state.devices, { layout: 'surround', ahead: 0 }));
  assert.deepEqual(await what(), ['Volume at zero', 'Left', 'Right']);
  await page.evaluate(() => session.setDevice('d0', { original: false, muted: false }));
  await page.evaluate(() => map.update(session.state.devices, { layout: 'surround' }));
  assert.deepEqual(await what(), ['Middle', 'Left', 'Right'], 'in surround the place matters more');
});

test('a device made the bass by hand stays it, wherever it stands', async () => {
  await open('n=3&states=ok&layout=surround');
  await page.evaluate(() => session.setDevice('d1', { role: 'sub' }));
  const mia = (await discs())[1];
  assert.equal(mia.what, 'Bass');
  await page.mouse.move(mia.x, mia.y);
  await page.mouse.down();
  await page.mouse.move(mia.x, mia.y + 250, { steps: 4 });
  await page.mouse.up();
  assert.deepEqual((await log()).map(e => e[0]), ['move'], 'no new role');
});

test('a role chosen by hand is shown, until the device is moved', async () => {
  await open('n=6&states=ok&layout=surround');
  await page.evaluate(() => session.setDevice('d1', { role: 'rear-left' }));
  assert.equal((await discs())[1].what, 'Back left');
  await page.focus('.room-device:nth-child(2)');
  await page.keyboard.press('ArrowRight');
  assert.equal((await discs())[1].what, 'Left');
  assert.deepEqual((await log()).map(e => e[0] + e[2]).slice(0, 1), ['roleleft']);
});

test('sharp on Retina and after a change of size', async () => {
  await open('n=3', { width: 600, height: 500, scale: 2 });
  const canvas = () => page.$eval('.room-light', c => [c.width, c.height]);
  assert.deepEqual(await canvas(), [1196, 996]); // without the border
  await page.$eval('#box', e => { e.style.width = '400px'; });
  await sleep(200);
  assert.deepEqual(await canvas(), [796, 996]);
  for (const d of await discs()) assert.ok(d.x < 400);
});

test('rests when nothing sounds or nobody sees it', async () => {
  const perSecond = async () => { await page.evaluate(() => { frames60 = 0; }); await sleep(2000); return page.evaluate(() => frames60 / 2); };
  await open('n=9&states=ok&quiet');
  await sleep(1000);
  const quiet = await perSecond();
  assert.ok(quiet < 5, `${quiet} frames a second in silence`);
  await open('n=9&states=ok');
  const music = await perSecond();
  assert.ok(music > 20, `${music} frames a second with music`);
  await page.$eval('#box', e => { e.style.marginTop = '3000px'; });
  await sleep(300);
  const away = await perSecond();
  assert.ok(away < 3, `${away} frames a second out of sight`);
  await page.$eval('#box', e => { e.style.marginTop = '0'; });
  await sleep(300);
  assert.ok(await perSecond() > 20, 'back again');
});

test('calm with reduced motion', async () => {
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await open('n=6&layout=surround');
  await page.evaluate(() => { frames60 = 0; });
  await sleep(2000);
  assert.ok(await page.evaluate(() => frames60) < 8);
  const [, mia] = await discs();
  await page.mouse.move(mia.x, mia.y);
  await page.mouse.down();
  await page.mouse.move(mia.x + 40, mia.y + 200, { steps: 4 });
  await page.mouse.up();
  await sleep(100);
  const [, now] = await discs();
  assert.ok(Math.abs(now.y - mia.y - 200) < 3, 'still can be moved');
  await page.emulateMediaFeatures([]);
});

test('cheap', async t => {
  await open('n=9&states=ok&layout=surround', { scale: 2 });
  const a = await page.metrics();
  await sleep(4000);
  const b = await page.metrics();
  const busy = k => +((b[k] - a[k]) / (b.Timestamp - a.Timestamp) * 100).toFixed(2);
  const cost = { task: busy('TaskDuration'), script: busy('ScriptDuration'), style: busy('RecalcStyleDuration'), layout: busy('LayoutDuration') };
  t.diagnostic('percent of the main thread, 9 devices, 1000x700 at 2x: ' + JSON.stringify(cost));
  assert.ok(cost.script < 8, JSON.stringify(cost));
});

test('destroy leaves nothing behind', async () => {
  await open('n=3');
  await page.evaluate(() => { map.destroy(); frames60 = 0; });
  await sleep(500);
  assert.equal(await page.$eval('#box', e => e.childElementCount), 0);
  assert.equal(await page.evaluate(() => frames60), 0);
});
