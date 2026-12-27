// The real services in the real player window. Needs the internet, no account; silent.
//   node dev/lab/stage-live.mjs [youtube,soundcloud,…]       pictures land in dev/out/stage/
import { mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';
import { lab } from '../lab.mjs';

const LINKS = [
  ['youtube', 'Hör mal: https://youtu.be/aqz-KE-bpKQ?si=Abc123 !'],
  ['youtube-at', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30s'],
  ['youtube-list', 'https://www.youtube.com/playlist?list=PLFs4vir_WsTwEd-nJgVJCZPNL3HALHHpF'],
  ['youtube-gone', 'https://youtu.be/aaaaaaaaaaa'],
  ['soundcloud', 'https://soundcloud.com/forss/flickermood?si=1&utm_source=clipboard'],
  ['soundcloud-list', 'https://soundcloud.com/forss/sets/soulhack'],
  ['soundcloud-short', 'https://on.soundcloud.com/wLZre'],
  ['spotify', 'https://open.spotify.com/intl-de/track/4cOdK2wGLETKBW3PvgPWqT?si=1'],
  ['spotify-short', 'https://spotify.link/hRkBrwub9xb'],
  ['vimeo', 'https://vimeo.com/76979871'],
  ['mixcloud', 'https://www.mixcloud.com/spartacus/party-time/'],
];
const wanted = (process.argv[2] || '').split(',').filter(Boolean);
const out = new URL('../out/stage/', import.meta.url).pathname;
await mkdir(out, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));

const launch = puppeteer.launch;
puppeteer.launch = o => {
  if (!o.args.includes('--disable-audio-output')) throw new Error('This Chrome could be heard');
  return launch.call(puppeteer, { ...o, defaultViewport: null, ignoreDefaultArgs: ['--mute-audio', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-popup-blocking'] });
};
const l = await lab({ capture: true, quiet: true, args: ['--autoplay-policy=document-user-activation-required', '--auto-accept-this-tab-capture'] });
let bad = 0;
try {
  const main = l.page;
  const read = async expression => {
    const c = await main.createCDPSession();
    const { result } = await c.send('Runtime.evaluate', { expression, userGesture: false, awaitPromise: true, returnByValue: true });
    await c.detach();
    return result.value;
  };
  await main.goto(`${l.url}/dev/lab/stage-main.html`);
  await main.waitForFunction('window.look');
  const got = new Promise(done => main.once('popup', done));
  await main.click('#open');
  const stage = await got;
  // Hidden windows ignore the size they are opened with.
  const cdp = await stage.createCDPSession();
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  const frame = await stage.evaluate('[outerWidth - innerWidth, outerHeight - innerHeight]');
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: 900 + frame[0], height: 620 + frame[1] } });
  await wait(1500);
  console.log('window', await stage.evaluate('innerWidth + " × " + innerHeight'));
  for (const [name, link] of LINKS) {
    if (wanted.length && !wanted.some(w => name.startsWith(w))) continue;
    await main.bringToFront();
    await read(`window.link = ${JSON.stringify(link)}, window.error = null, window.source_ = window.source`);
    const from = Date.now();
    await main.click('#put');
    let s, heard = 0, loudest = 0, plays = 0;
    while (Date.now() - from < 22_000) {
      await wait(250);
      s = await read('({ ...look(), isNew: window.source !== window.source_ })');
      if (s.error) break;
      if (!s.isNew) continue;
      plays ||= Date.now() - from;
      loudest = Math.max(loudest, s.peak);
      if (s.peak > 0.01) heard ||= Date.now() - from;
      if (heard && Date.now() - from > heard + 3000) break;
    }
    if (!s.error && !heard) bad++;
    console.log(name.padEnd(17), JSON.stringify({ error: s.error, playsAfterMs: plays, heardAfterMs: heard, peak: loudest, title: s.title, ...s.controls, video: s.video }));
    await stage.screenshot({ path: `${out}live-${name}.png` });
    if (s.controls?.count > 1 && !s.error) {
      await read('source.controls.next()');
      await wait(4000);
      s = await read('look()');
      console.log('  next'.padEnd(17), JSON.stringify({ title: s.title, artist: s.controls.artist, index: s.controls.index, count: s.controls.count, paused: s.controls.paused, peak: s.peak }));
    }
    if (!s.error) {
      await read('source.controls.seek(12000)');
      await wait(1500);
      const a = await read('look()');
      await read('source.controls.pause()');
      await wait(1200);
      const b = await read('look()');
      console.log('  seek 12 s, pause'.padEnd(17), JSON.stringify([a.controls.position, a.peak, b.controls.paused, b.peak]));
      if (!b.controls.paused || b.peak > 0.001) bad++;
    }
  }
} catch (e) { bad++; console.log('ERROR', e.message); }
await l.close();
process.exit(bad ? 1 : 0);
