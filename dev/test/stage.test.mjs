// The player window in a real Chrome, without the internet: YouTube's script is replaced by a stand-in, everything else is
// the real thing (window, sharing itself, holding its sound back, autoplay rules, another origin inside).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';
import { lab } from '../lab.mjs';

const FAKE = await readFile(new URL('../lab/stage-fake-youtube.js', import.meta.url), 'utf8');
const wait = ms => new Promise(r => setTimeout(r, ms));
const video = id => `https://youtu.be/${id}`;

// puppeteer switches off the popup blocker and what Chrome does to pages out of sight. People have both.
const launch = puppeteer.launch;
puppeteer.launch = o => {
  assert.ok(o.args.includes('--disable-audio-output'), 'this Chrome could be heard');
  return launch.call(puppeteer, { ...o, ignoreDefaultArgs: ['--mute-audio', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-popup-blocking'] });
};

// puppeteer's evaluate() counts as a click, and that would prove nothing here. This does not.
async function read(page, expression) {
  const c = await page.createCDPSession();
  try {
    const { result, exceptionDetails } = await c.send('Runtime.evaluate', { expression, userGesture: false, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  } finally { await c.detach().catch(() => {}); }
}
async function until(page, what, seconds = 12) {
  let seen;
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(150)) {
    seen = await read(page, 'look()');
    if (what(seen)) return seen;
  }
  throw new Error(`waited in vain for ${what}\n${JSON.stringify(seen)}`);
}
const near = (hz, wanted) => Math.abs(hz - wanted) < 12;

async function room(t, flag) {
  const l = await lab({ capture: true, quiet: true, args: ['--autoplay-policy=document-user-activation-required', flag] });
  t.after(() => l.close());
  const main = l.page;
  await main.goto(`${l.url}/dev/lab/stage-main.html`);
  await main.waitForFunction('window.look');
  const fake = async page => {
    await page.setRequestInterception(true);
    page.on('request', r => {
      const u = new URL(r.url());
      if (u.hostname !== 'www.youtube.com') { r.continue(); return; }
      if (u.pathname === '/iframe_api') { r.respond({ contentType: 'text/javascript', body: FAKE }); return; }
      const id = u.searchParams.get('url')?.slice(-11);
      const headers = { 'access-control-allow-origin': '*' };
      if (id === 'gone_______') r.respond({ status: 404, headers, body: 'Not Found' });
      else r.respond({ headers, contentType: 'application/json', body: JSON.stringify({ title: `Song ${id}`, author_name: 'Lab' }) });
    });
    return page;
  };
  return {
    l, main,
    async opens(button) {
      const got = new Promise(done => main.once('popup', done));
      await main.click(button);
      return fake(await got);
    },
    put: async link => { await main.bringToFront(); await read(main, `window.link = ${JSON.stringify(link)}`); await main.click('#put'); },
  };
}

test('one question, then every link plays by itself', { timeout: 120_000 }, async t => {
  const { main, opens, put } = await room(t, '--auto-accept-this-tab-capture');

  // Opened in advance, without a link.
  const stage = await opens('#open');
  let s = await until(main, x => x.state === 'open');
  assert.deepEqual(s.states, ['opening', 'open']);
  assert.equal(await read(stage, 'document.querySelector("#title").textContent'), 'Ready');

  // From here on nobody touches the stage.
  await put(video('tone_000440'));
  s = await until(main, x => near(x.hz, 440));
  assert.equal(s.title, 'Song tone_000440');
  assert.equal(s.controls.artist, 'Lab');
  assert.equal(s.controls.paused, false);
  assert.equal(s.controls.duration, 20_000);
  assert.equal(await read(stage, 'navigator.userActivation.hasBeenActive'), true, 'Allow counts as the click that lets players start by themselves');
  assert.equal(await read(stage, 'unisonStage.audio.getSettings().suppressLocalAudioPlayback'), true);
  const player = await read(stage, '(() => { const b = document.querySelector("#player iframe").getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; })()');
  assert.ok(player[0] >= 800 && player[1] >= 400, `the player is ${player}`);

  // The buttons.
  await read(main, 'source.controls.pause()');
  await until(main, x => x.controls.paused && x.hz === 0);
  await read(main, 'source.controls.seek(15000)');
  await read(main, 'source.controls.play()');
  s = await until(main, x => !x.controls.paused && near(x.hz, 440));
  assert.ok(s.controls.position >= 14_900 && s.controls.position < 17_000, `at ${s.controls.position}`);

  // Another link, while the window is minimised: no question, and the first source stopping does not stop the second.
  const c = await stage.createCDPSession();
  const { windowId } = await c.send('Browser.getWindowForTarget');
  await c.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
  // Asked for by a phone: nobody clicks anything on this computer.
  await read(main, `void putOn(${JSON.stringify(video('tone_001000') + '?t=10')})`);
  s = await until(main, x => near(x.hz, 1000));
  assert.equal(await read(stage, 'document.visibilityState'), 'visible', 'a shared window never falls asleep');
  assert.ok(s.controls.position >= 9900, `starts at ${s.controls.position}`);
  assert.deepEqual(s.states, ['opening', 'open']);
  s = await until(main, x => x.controls.ended, 15);
  assert.equal(s.controls.paused, true);
  assert.equal(s.ended, 0, 'the end of a song is not the end of the source');
  await c.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });

  // Two at once: the later one counts.
  await read(main, `void putOn(${JSON.stringify(video('tone_000300'))}), void putOn(${JSON.stringify(video('tone_000500'))})`);
  s = await until(main, x => near(x.hz, 500));
  assert.equal(s.error, 'replaced');
  assert.equal(s.title, 'Song tone_000500');

  // Links that cannot be played: what was on goes on, and the reason has a name.
  await put(video('tone_000600'));
  await until(main, x => near(x.hz, 600));
  await put(video('gone_______'));
  s = await until(main, x => x.error);
  assert.equal(s.error, 'link-gone');
  assert.ok(near(s.hz, 600));
  await put(video('refused_101'));
  s = await until(main, x => x.error === 'link-refused');
  s = await until(main, x => near(x.hz, 600));
  assert.equal(s.title, 'Song tone_000600');
  await put('https://example.org/page');
  await until(main, x => x.error === 'not-for-stage');

  // The picture for the cinema is the player alone, without our words below it.
  const [w, h] = await read(main, 'frame()');
  const [rw, rh] = await read(stage, '[innerWidth, document.querySelector(".st-room").clientHeight]');
  assert.ok(Math.abs(w / h - rw / rh) < 0.03, `picture ${w}×${h}, player ${rw}×${rh}`);

  // The page reloads: the window is still there, still allowed, still playing.
  await main.reload();
  await main.waitForFunction('window.look');
  s = await until(main, x => x.state === 'open');
  assert.deepEqual(s.states, ['open']);
  await main.click('#here');
  s = await until(main, x => near(x.hz, 600));
  assert.equal(s.title, 'Song tone_000600');

  // Stopping leaves the window open and empty; closing it ends the source.
  await read(main, 'source.stop()');
  await until(main, x => x.hz === 0 && x.state === 'open');
  assert.equal(await read(stage, 'document.querySelector("#player").childElementCount'), 0);
  await put(video('tone_000440'));
  await until(main, x => near(x.hz, 440));
  await stage.close({ runBeforeUnload: true });
  s = await until(main, x => x.state === 'closed');
  assert.equal(s.ended, 1);

  // One click brings it back.
  await read(main, `window.link = ${JSON.stringify(video('tone_000800'))}`);
  const again = await opens('#put');
  s = await until(main, x => near(x.hz, 800), 15);
  // "Stop sharing" in Chrome's own bar.
  await read(again, 'unisonStage.audio.stop(), unisonStage.audio.dispatchEvent(new Event("ended"))');
  s = await until(main, x => x.problem === 'stopped');
  assert.equal(s.ended, 2);
  await again.click('#act');
  s = await until(main, x => x.state === 'open');

  // A click on the way out: this page is closed, and its window goes with it.
  const closed = new Promise(done => again.once('close', () => done(true)));
  await main.close();
  assert.equal(await Promise.race([closed, wait(5000)]), true, 'the stage closes with its page');
});

test('Cancel, no sound, closed: each has a name and one click back', { timeout: 60_000 }, async t => {
  const { main, opens, put } = await room(t, '--auto-reject-this-tab-capture');

  await read(main, `window.link = ${JSON.stringify(video('tone_000440'))}`);
  const stage = await opens('#put');
  let s = await until(main, x => x.problem);
  assert.deepEqual([s.state, s.problem, s.error], ['opening', 'denied', null], 'it still waits: the window has the button');
  assert.equal(await read(stage, 'document.querySelector("#act").textContent'), 'Ask again');

  // The next answers are played by us: allowed without the sound, then allowed.
  await read(stage, `(() => {
    const picture = () => document.createElement('canvas').captureStream();
    let turn = 0;
    navigator.mediaDevices.getDisplayMedia = async () => {
      const stream = picture();
      if (turn++) {
        const ctx = new AudioContext();
        const [track] = ctx.createMediaStreamDestination().stream.getAudioTracks();
        track.getSettings = () => ({ suppressLocalAudioPlayback: true });
        stream.addTrack(track);
      }
      return stream;
    };
  })()`);
  await stage.click('#act');
  s = await until(main, x => x.problem === 'no-audio');
  assert.equal(await read(stage, 'document.querySelector("#title").textContent'), 'The sound switch was off');
  // The other way back: the same button in the page beside it.
  await put(video('tone_000440'));
  s = await until(main, x => x.state === 'open' && x.title);
  assert.equal(s.title, 'Song tone_000440');
  assert.equal(s.error === null || s.error === 'replaced', true, s.error);

  // Closed without an answer.
  await stage.close({ runBeforeUnload: true });
  await until(main, x => x.state === 'closed');
  const other = await opens('#put');
  await until(main, x => x.problem === 'denied');
  await other.close({ runBeforeUnload: true });
  s = await until(main, x => x.error);
  assert.equal(s.error, 'stage-closed');

  // Not from a click: the browser opens nothing.
  assert.equal(await read(main, 'new Promise(r => setTimeout(r, 6000)).then(() => stage.open()).then(() => "open", e => e.code)'), 'stage-blocked');
});
