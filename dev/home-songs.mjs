// The one field of Home, as a person uses it, on the published page against the real room: type, tap, hear; pause and go on; the
// same song from the other services. Everybody in the room hears it, and it fetches Spotify there: what the account plays
// elsewhere ends. So ask before, and it asks the room first whether anything is on.
//   node dev/home-songs.mjs <code> ["words"]
import { mkdir } from 'node:fs/promises';
import { lab } from './lab.mjs';

const [code, words = 'golden brown'] = process.argv.slice(2);
const out = new URL('./out/home-songs/', import.meta.url).pathname;
await mkdir(out, { recursive: true });
const l = await lab({ quiet: true });
const p = l.page, sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = null;
const say = (is, what, more = '') => { if (!is) failed ||= what; console.log(is ? 'ok  ' : 'NOT ', what, more); };
const s = () => p.evaluate(() => { const u = unison.state; return { title: u.playing?.title, kind: u.playing?.kind, paused: u.playing?.controls?.paused, at: Math.round((u.playing?.controls?.position || 0) / 1000), phase: u.phase, peak: +unison.levels().peak.toFixed(3), wish: u.wish?.state, link: u.wish?.link || '', from: document.querySelector('.now-from').innerText.trim(), sheet: document.querySelector('.ps-sheet').open && document.querySelector('.ps').dataset.face }; });
const until = async (what, ms = 25_000) => { const t = Date.now(); let n; while (Date.now() - t < ms) { n = await s(); if (what(n)) return [Date.now() - t, n]; await sleep(60); } return [null, n]; };
const loud = n => n.phase === 'playing' && n.peak > .01;
try {
  await p.setViewport({ width: 1440, height: 800 });
  await p.goto(`https://exif88.github.io/unison/?lab#${code}`);
  await p.waitForFunction('window.unison', { polling: 50 });
  await p.evaluate("unison.attach({ name: 'Test' })");
  await p.waitForFunction("['quiet', 'playing'].includes(unison.state.phase) && unison.state.offers?.search", { polling: 50, timeout: 25_000 });
  if ((await s()).phase === 'playing') throw new Error('something plays in the room: not touched');
  console.log('    the bar:', await p.evaluate(() => document.querySelector('.now').innerText.replace(/\s+/g, ' ')));

  await p.click('.now-find');
  let t = Date.now();
  await p.keyboard.type(words);
  await p.waitForSelector('.ps-songs li', { timeout: 12_000 });
  await p.waitForFunction(() => !document.querySelector('.ps-search').classList.contains('loading'), { polling: 50 });
  const songs = await p.$$eval('.ps-songs li', all => all.map(e => `${e.querySelector('b').innerText}, ${e.querySelector('.ps-name span').innerText} [${[...e.querySelectorAll('.ps-from button, .ps-mark')].map(b => (b.ariaLabel || '').replace(/^.*from /, '')).join(' ')}]`));
  say(songs.length > 0 && /Spotify/.test(songs[0]), `"${words}": ${songs.length} songs after ${Date.now() - t} ms`);
  for (const x of songs.slice(0, 6)) console.log('     ', x);
  await sleep(600);
  await p.screenshot({ path: `${out}found.png` });

  await p.click('.ps-songs li button');
  let [ms, n] = await until(x => loud(x) && x.kind === 'tab' && !x.paused);
  say(ms, 'a tap: heard from Spotify', `after ${ms} ms: ${JSON.stringify(n)}`);
  await sleep(2500);
  n = await s();
  say(n.title?.toLowerCase().includes(words.split(' ')[0]) && n.paused === false && n.at < 30, 'its name and its position are there', JSON.stringify(n));
  await p.screenshot({ path: `${out}plays.png` });
  await p.click('.now .keys-play');
  [ms, n] = await until(x => x.paused && x.phase === 'quiet', 8000);
  say(ms, 'pause', `silent after ${ms} ms, ${n.from}`);
  await p.click('.now .keys-play');
  [ms, n] = await until(x => loud(x) && !x.paused, 8000);
  say(ms, 'and on', `after ${ms} ms at ${n?.at} s`);
  await p.evaluate("unison.transport('seek', 60000)");
  [ms, n] = await until(x => x.at >= 58 && x.at < 75, 6000);
  say(ms, 'to another place in the song', `after ${ms} ms at ${n?.at} s`);

  for (const service of ['YouTube', 'SoundCloud']) {
    await p.click('.now-find');
    await sleep(700);
    const there = await p.evaluate(name => { const b = [...document.querySelectorAll('.ps-songs li:first-child .ps-from button')].find(e => e.ariaLabel.endsWith(name)); b?.click(); return !!b; }, service);
    if (!there) { console.log(`    not on ${service}`); await p.keyboard.press('Escape'); continue; }
    [ms, n] = await until(x => loud(x) && x.kind === 'stage' && x.wish === 'playing' && x.link.includes(service.toLowerCase())); // YouTube may show an ad first
    say(ms, `the same from ${service}`, `heard after ${ms} ms: ${JSON.stringify(n)}`);
    await sleep(1500);
  }
  await p.evaluate("unison.transport('pause')");
  await sleep(800);
} catch (e) { failed ||= e.message; }
await l.close();
console.log(failed ? 'FAILED: ' + failed : 'OK');
process.exit(failed ? 1 : 0);
