// A person with a phone, tap by tap, on the published page, against the real room on the NAS: the link once, the start page
// with "Home", one tap to be in, SoundCloud and YouTube by "Paste", Spotify by its own app. Hidden and silent here, but
// everybody who is in the room hears it. Needs the player in --login mode and the line to its control port.
//   node dev/nas-phone.mjs
import { mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';
import { lab } from './lab.mjs';

const SITE = 'https://exif88.github.io/unison/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const out = new URL('./out/nas-phone/', import.meta.url).pathname;
await mkdir(out, { recursive: true });
const nas = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9339', defaultViewport: null });
const pages = await nas.pages();
const spotify = pages.find(p => p.url().includes('open.spotify.com')), room = pages.find(p => /[?&]host/.test(p.url()));
const code = await room.evaluate('unison.state.room');
const l = await lab({ quiet: true });
const results = [];
const ok = (name, is, more = '') => { results.push(is); console.log(is ? 'ok  ' : 'NOT ', name, more); };
try {
  const context = l.page.browserContext();
  await context.overridePermissions(new URL(SITE).origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  const p = l.page;
  await p.emulate({
    viewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1',
  });
  await p.evaluateOnNewDocument(() => { if (window.MediaDevices) delete MediaDevices.prototype.getDisplayMedia; window.open = u => { window.wentTo = u; return null; }; });
  const words = () => p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 400));
  const find = text => p.evaluateHandle(w => [...document.querySelectorAll('button, a')].find(e => e.checkVisibility() && (e.innerText.trim() === w || e.innerText.trim().startsWith(w))), text);
  const tap = async text => {
    const b = (await find(text)).asElement();
    if (!b) throw new Error(`nothing to tap called "${text}". On the screen: ${await words()}`);
    await b.tap();
  };
  const heard = async (kind, seconds = 25) => {
    const t = Date.now();
    while (Date.now() - t < seconds * 1000) {
      const s = await p.evaluate('window.unison ? ({ kind: unison.state.playing?.kind, title: unison.state.playing?.title, peak: unison.levels().peak, phase: unison.state.phase }) : {}');
      if (s.kind === kind && s.peak > 0.01) return { ms: Date.now() - t, ...s };
      await sleep(100);
    }
    return null;
  };
  const picture = async name => { await sleep(500); await p.screenshot({ path: `${out}${name}.png` }); };

  await p.goto(`${SITE}?lab#${code}`);
  await p.waitForFunction('window.unison', { polling: 100 });
  await sleep(600);
  await tap('Join');
  await p.waitForFunction("['quiet', 'playing'].includes(unison.state.phase)", { polling: 100, timeout: 20_000 });
  ok('the link: Join, and in', true);

  await p.goto('about:blank');
  await p.goto(`${SITE}?lab`);
  await sleep(1500);
  await picture('1-start');
  ok('the start page knows "Home"', !!(await find('Home')).asElement());
  let t = Date.now();
  await tap('Home');
  await p.waitForFunction("window.unison && ['quiet', 'playing'].includes(unison.state.phase)", { polling: 50, timeout: 20_000 });
  ok('one tap on "Home" and in', true, `after ${Date.now() - t} ms`);
  await sleep(1200);
  await picture('2-in');

  for (const [service, link] of [['SoundCloud', 'https://soundcloud.com/forss/flickermood'], ['YouTube', 'https://youtu.be/aqz-KE-bpKQ']]) {
    await p.evaluate(() => { window.wentTo = null; navigator.clipboard.writeText('something else'); });
    const button = (await find(service)).asElement();
    ok(`${service}: the button is there`, !!button);
    if (!button) { console.log('    on the screen:', await words()); continue; }
    const href = await button.evaluate(b => b.closest('a')?.href || null);
    // Going to the app and coming back, as the page sees it.
    if (href) await button.evaluate(b => b.addEventListener('click', e => e.preventDefault(), { once: true }));
    await button.tap();
    console.log('    it opens', href || await p.evaluate('window.wentTo'));
    await p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await sleep(400);
    await p.evaluate(u => navigator.clipboard.writeText(u), link);
    await p.evaluate(() => { delete document.visibilityState; delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
    await sleep(900);
    await picture(`3-back-from-${service.toLowerCase()}`);
    const paste = (await find('Paste')).asElement();
    if (paste && !(await p.evaluate("unison.state.wish || (unison.state.playing?.kind === 'stage' && unison.state.phase === 'playing')"))) await paste.tap().catch(() => {});
    const h = await heard('stage');
    ok(`${service}: heard on the phone`, !!h, h ? `${h.ms} ms after coming back: ${h.title}` : await words());
    await sleep(2000);
  }

  // Spotify: what the app does with "Web Player (Chrome)" is to press play there.
  const offer = await p.evaluate('unison.state.offers?.spotify');
  ok('Spotify: the phone names the device', offer === 'Web Player (Chrome)', String(offer));
  await spotify.bringToFront();
  await spotify.click('[data-testid="control-button-playpause"]');
  const s = await heard('tab');
  await sleep(2500);
  ok('Spotify: takes over and is heard', !!s, s ? `after ${s.ms} ms: ${await p.evaluate('unison.state.playing?.title')}` : '');
  await picture('4-spotify');
  await p.evaluate("unison.detach?.()");
  await spotify.evaluate(() => { const b = document.querySelector('[data-testid="control-button-playpause"]'); if (/paus/i.test(b.ariaLabel)) b.click(); });
} catch (e) { ok('all the way through', false, e.message); }
await l.close();
await nas.disconnect();
console.log(results.every(Boolean) ? 'OK' : 'FAILED');
process.exit(results.every(Boolean) ? 0 : 1);
