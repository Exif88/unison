// The permanent room on the NAS, from outside: a hidden, silent phone joins, puts on a link, then Spotify is started there.
// Everybody who is in the room hears it. Needs the player in --login mode and the line to its control port.
//   node dev/nas-home.mjs [link]
import puppeteer from 'puppeteer-core';
import { lab } from './lab.mjs';

const link = process.argv[2] || 'https://soundcloud.com/forss/flickermood';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const nas = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9339', defaultViewport: null });
const pages = await nas.pages();
const spotify = pages.find(p => p.url().includes('open.spotify.com'));
const room = pages.find(p => /[?&]host/.test(p.url()));
const site = new URL('.', room.url()).href;
const state = () => room.evaluate('({ playing: unison.state.playing && [unison.state.playing.name, unison.state.playing.kind, unison.state.playing.title].join(" / "), phase: unison.state.phase, stage: unison.state.stage, error: unison.state.error, delay: unison.state.delay.ms, devices: unison.state.devices.map(d => `${d.name} ${d.state} ${d.path}`) })');
console.log('at the start:', JSON.stringify(await state()));
const button = () => spotify.$eval('[data-testid="control-button-playpause"]', b => b.ariaLabel);

const l = await lab({ quiet: true });
let failed = null;
try {
  const p = l.page;
  await p.setUserAgent({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1' });
  await p.evaluateOnNewDocument(() => { delete MediaDevices.prototype.getDisplayMedia; });
  await p.goto(`${site}?lab#${await room.evaluate('unison.state.room')}`);
  await p.waitForFunction('window.unison', { polling: 100 });
  await p.evaluate("unison.attach({ name: 'Test phone' })");
  await p.waitForFunction("['quiet', 'playing'].includes(unison.state.phase)", { polling: 100, timeout: 20_000 });
  const heard = kind => p.waitForFunction(k => unison.state.playing?.kind === k && unison.levels().peak > 0.01, { polling: 100, timeout: 30_000 }, kind);

  let t = Date.now();
  await p.evaluate(u => unison.wish(u), link);
  await heard('stage');
  console.log(`the link is heard ${Date.now() - t} ms after it was put on:`, JSON.stringify(await state()), '| Spotify shows', await button());

  t = Date.now();
  await spotify.bringToFront(); // Spotify starts only from a real click, and Chrome takes one only in the front tab
  await spotify.click('[data-testid="control-button-playpause"]');
  await heard('tab');
  console.log(`Spotify takes over ${Date.now() - t} ms after play:`, JSON.stringify(await state()));
  await sleep(2500);

  t = Date.now();
  await p.evaluate(u => unison.wish(u), link);
  await heard('stage');
  await sleep(2500);
  console.log(`the link again after ${Date.now() - t - 2500} ms, Spotify now shows:`, await button());
  if (/paus/i.test(await button())) failed = 'Spotify plays on unheard';
  await p.evaluate("unison.transport('pause')");
} catch (e) { failed = e.message; console.log(JSON.stringify(await state())); }
await l.close();
await nas.disconnect();
console.log(failed ? 'FAILED: ' + failed : 'OK');
process.exit(failed ? 1 : 0);
