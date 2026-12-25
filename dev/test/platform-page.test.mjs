// The parts of platform.js that need a real browser. The phones' own misbehaviour (a call, the lock button) cannot be
// had here; what is played instead are the events and states they cause.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lab.mjs';

let l, page;
before(async () => {
  l = await lab({ quiet: true });
  page = l.page;
  // An Android phone, as far as the page can tell.
  await page.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true });
  await page.evaluateOnNewDocument(() => {
    window.elements = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { if (!elements.includes(this)) elements.push(this); return play.call(this); };
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
    let hidden = false;
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    window.hide = v => { hidden = v; document.dispatchEvent(new Event('visibilitychange')); };
  });
  await page.goto(`${l.url}/index.html?mock&home`);
  await page.evaluate(async () => { window.p = await import('/js/ui/platform.js'); });
});
after(() => l.close());

test('Android: silence beside the sound, which follows the sound and is followed by it', async () => {
  const seen = await page.evaluate(async () => {
    const out = {};
    const until = async f => { for (let i = 0; i < 60; i++) { if (f()) return true; await new Promise(r => setTimeout(r, 50)); } return false; };
    const ctx = new AudioContext();
    p.playThroughSilentSwitch(ctx);
    out.unlocked = await p.unlockAudio(ctx);
    const [el] = elements;
    out.playing = await until(() => !el.paused && el.currentTime > 0);
    out.long = el.duration > 5; // shorter ones get no notification from Chrome
    out.title = navigator.mediaSession.metadata.title;
    // The notification's pause button, a phone call: Android stops the element, nobody tells the context.
    el.pause();
    out.stopped = await until(() => ctx.state === 'suspended');
    out.back = await p.unlockAudio(ctx);
    out.again = await until(() => !el.paused);
    await ctx.close();
    out.gone = await until(() => el.paused && !el.getAttribute('src'));
    out.count = elements.length;
    return out;
  });
  assert.deepEqual(seen, { unlocked: true, playing: true, long: true, title: 'Unison', stopped: true, back: true, again: true, gone: true, count: 1 });
});

test('iPhone: only the kind of sound is set, no element', async () => {
  const seen = await page.evaluate(async () => {
    elements.length = 0;
    Object.defineProperty(navigator, 'audioSession', { value: { type: 'auto' }, configurable: true });
    const ctx = new AudioContext();
    p.playThroughSilentSwitch(ctx);
    await p.unlockAudio(ctx);
    const out = { type: navigator.audioSession.type, elements: elements.length };
    await ctx.close();
    delete navigator.audioSession;
    return out;
  });
  assert.deepEqual(seen, { type: 'playback', elements: 0 });
});

test('onReturn: one call per return, with the time that was missed', async () => {
  const calls = await page.evaluate(async () => {
    const calls = [];
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const stop = p.onReturn(c => calls.push(c));
    hide(true);
    await wait(300);
    hide(false);
    document.dispatchEvent(new Event('resume')); // a frozen page announces its return twice
    await wait(700);
    // Asleep for a minute with the screen still "visible": the clock on the wall went on, performance.now() did not.
    const real = Date.now;
    Date.now = () => real() + 60_000;
    await wait(2300);
    stop();
    Date.now = real;
    hide(true); hide(false);
    return calls;
  });
  assert.equal(calls.length, 2, JSON.stringify(calls));
  assert.ok(calls[0].awayMs >= 290 && calls[0].awayMs < 600 && calls[0].stoodMs === 0);
  assert.ok(Math.abs(calls[1].stoodMs - 60_000) < 50 && calls[1].awayMs >= calls[1].stoodMs);
});

test('keepAwake: asks again after every return, stops asking when released', async () => {
  const seen = await page.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const locks = [];
    let refuse = true;
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { async request() {
      if (refuse) throw new DOMException('no', 'NotAllowedError');
      const s = new EventTarget();
      s.release = async () => { s.dispatchEvent(new Event('release')); };
      locks.push(s);
      return s;
    } } });
    const awake = p.keepAwake();
    await wait(20);
    const out = [awake.held];
    refuse = false;
    dispatchEvent(new Event('click'));
    await wait(20);
    out.push(awake.held);
    hide(true);
    locks[0].release(); // what the browser does to a hidden page
    out.push(awake.held);
    hide(false);
    await wait(20);
    out.push(awake.held, locks.length);
    awake.release();
    hide(true); hide(false);
    await wait(20);
    out.push(awake.held, locks.length);
    return out;
  });
  assert.deepEqual(seen, [false, true, false, true, 2, false, 2]);
});
