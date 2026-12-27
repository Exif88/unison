// The cinema in a real Chrome: what a person sees and does. How exact it is, is measured with dev/lab/cinema-sync.mjs.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lab.mjs';
import { makeFilm } from '../lab/cinema-film.mjs';

let l, page;
const errors = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = (what, timeout = 8000) => page.waitForFunction(what, { polling: 100, timeout });
const open = async show => {
  await page.goto(`${l.url}/dev/lab/cinema-view.html?show=${show}&film=cinema-film`);
  await until('window.ready');
};
const text = css => page.$eval(css, el => el.textContent.trim());
const quiet = () => page.$eval('.cinema-stage', el => el.classList.contains('is-quiet'));

before(async () => {
  await makeFilm();
  l = await lab({ quiet: true });
  page = l.page;
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({ width: 1440, height: 900 });
});
after(async () => { await l?.close(); });

test('a captured tab: the picture runs, in the right colours, and the capture outlives the view', async () => {
  await open('tab');
  await until('cinema.state.picture === "playing" && cinema.state.shown > 60');
  const { kind, bytes } = await page.evaluate(() => cinema.state);
  assert.equal(kind, 'tab');
  assert.ok(bytes > 0 && bytes < 60e6, `${bytes} bytes`);
  const colours = await page.evaluate(() => {
    const g = new OffscreenCanvas(1920, 1080).getContext('2d');
    g.drawImage(document.querySelector('canvas.cinema-screen'), 0, 0);
    return [[1310, 505], [200, 620]].map(([x, y]) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3));
  });
  for (const [got, want] of [[colours[0], [255, 243, 214]], [colours[1], [59, 53, 80]]]) {
    assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= 5), `${got} instead of ${want}`);
  }
  await page.evaluate(() => cinema.close());
  assert.equal(await page.evaluate(() => source.videoTrack.readyState), 'live');
  assert.equal(await page.evaluate(() => document.querySelector('.cinema')), null);
  assert.equal(await page.evaluate(() => cinema.state.open), false);
});

test('controls go after two seconds and come back; [ and ] move the picture and are remembered', async () => {
  await open('tab');
  await page.mouse.move(300, 300);
  await page.mouse.move(320, 310);
  assert.equal(await quiet(), false);
  assert.equal(await text('.cinema-speakers'), '4 speakers play along');
  await sleep(2400);
  assert.equal(await quiet(), true);
  await page.keyboard.press('BracketRight');
  await page.keyboard.press('BracketRight');
  assert.equal(await text('.cinema-note'), 'Picture 20 ms later');
  assert.equal(await quiet(), true, 'the keys do not bring the bars back');
  await open('tab');
  assert.equal(await text('.cinema-adjust-ms'), '20 ms later');
  await page.keyboard.press('BracketLeft');
  await page.keyboard.press('BracketLeft');
  await page.keyboard.press('BracketLeft');
  assert.equal(await page.evaluate(() => cinema.state.adjustMs), -10);
  await page.keyboard.press('BracketRight');
});

test('F asks for full screen, Escape leaves', async () => {
  await open('tab');
  // The hidden Chrome refuses full screen to every page ("not granted"), so only the question can be checked.
  await page.evaluate(() => { const s = document.querySelector('.cinema-stage'); s.requestFullscreen = async () => { window.asked = s.className; }; });
  await page.keyboard.press('f');
  await until('/cinema-stage/.test(window.asked)');
  await page.keyboard.press('Escape');
  await until('!cinema.state.open && !document.querySelector(".cinema")');
});

test('a picture that stays black while there is sound says so and offers the Film delay', async () => {
  await open('black');
  await until('cinema.state.picture === "black"', 12_000);
  assert.equal(await text('.cinema-message h2'), 'The picture stays black');
  await page.evaluate(() => [...document.querySelectorAll('.cinema-answers button')].find(b => /Film delay/.test(b.textContent)).click());
  assert.equal(await page.evaluate(() => host.state.delay.mode), 'film');
  assert.equal(await page.evaluate(() => cinema.state.open), false);
});

test('a film file: keys, subtitles dropped on it, and nothing of the drop reaches the page behind', async () => {
  await open('file');
  await until('cinema.state.picture === "playing"');
  await until('document.querySelector("video.cinema-screen").currentTime > 0.5');
  await page.evaluate(() => {
    window.leaked = 0;
    for (const type of ['dragenter', 'dragover', 'drop']) window.addEventListener(type, () => { window.leaked++; });
    dropWords('1\n00:00:20,000 --> 00:00:40,000\nHello <i>there</i>\n', 'a.srt');
  });
  await sleep(300);
  assert.equal(await page.evaluate(() => window.leaked), 0);
  assert.equal(await text('.cinema-subtitles'), '');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await until('document.querySelector(".cinema-subtitles").textContent === "Hello there"');
  await page.keyboard.press('Space');
  await until('source.controls.paused');
  await sleep(700);
  const [first, second] = await page.evaluate(() => [source.media.currentTime, document.querySelector('video.cinema-screen').currentTime]);
  assert.ok(Math.abs(first - second) < 0.04, `paused at ${first} and ${second}`);
  await page.evaluate(() => dropWords('nothing in here', 'b.srt'));
  await until('/No subtitles/.test(document.querySelector(".cinema-note").textContent)');
  await page.evaluate(() => { source.controls.seek(5000); });
  await until('document.querySelector(".cinema-subtitles").textContent === ""');
  await page.keyboard.press('Space');
  await until('!source.controls.paused');
});

test('when there is nothing to see it says so', async () => {
  await open('sound');
  await until('/no picture/.test(document.querySelector(".cinema-message").textContent)');
  await open('over');
  await until('/Nothing is playing/.test(document.querySelector(".cinema-message").textContent)');
  assert.deepEqual(errors, []);
});
