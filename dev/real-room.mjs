// A real room: a visible Chrome of its own on this Mac, with the real speaker and the real microphone, and real phones that
// attach to it. AUDIBLE. Only when the person in the room knows about it.
//
//   node dev/real-room.mjs open <profile folder> [site]     opens the host page, prints the room and its link
//   node dev/real-room.mjs state                            what every device reports
//   node dev/real-room.mjs run '<expression>'               anything in the page; `unison` is the host's session
//   node dev/real-room.mjs tune                             the microphone tuning, with its raw numbers
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const PORT = 9337;
const [what, ...rest] = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (what === 'open') {
  const [profile, site = 'https://exif88.github.io/unison/'] = rest;
  // Through `open`, so macOS sees Chrome itself (and its permission for the microphone), not the terminal.
  execFileSync('/usr/bin/open', ['-na', 'Google Chrome', '--args', `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`,
    '--no-first-run', '--no-default-browser-check', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--window-size=1440,900', '--new-window', `${site}?lab&host`]);
}

let browser;
for (let i = 0; !browser; i++) {
  try { browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null }); } catch (e) { if (i > 30) throw e; await sleep(500); }
}
let page;
for (let i = 0; !page && i < 40; i++) {
  for (const p of await browser.pages()) if (await p.evaluate('!!window.unison').catch(() => false)) page = p;
  if (!page) await sleep(300);
}
if (!page) throw new Error('No host page is open in that Chrome');

const state = () => page.evaluate(() => {
  const { room, link, phase, delay, source, signal, devices } = unison.state;
  return { room, link, phase, delay, source: source && { kind: source.kind, title: source.title, surface: source.surface }, signal, devices };
});

if (what === 'open' || what === 'state') console.log(JSON.stringify(await state(), null, 1));
if (what === 'run') console.log(JSON.stringify(await page.evaluate(rest.join(' ')), null, 1));
if (what === 'tune') {
  const before = (await state()).devices.map(d => ({ name: d.name, trim: d.trim, outLatencyMs: d.outLatencyMs }));
  await page.evaluate('unison.tune()');
  const { tuning, devices } = await page.evaluate('({ tuning: unison.state.tuning, devices: unison.state.devices })');
  console.log(JSON.stringify({ before, step: tuning.step, message: tuning.message, results: devices.map(d => ({ name: d.name, ...tuning.results[d.id], trimNow: d.trim, path: d.path, rtt: d.rtt, jitter: d.jitter })) }, null, 1));
}
await browser.disconnect();
