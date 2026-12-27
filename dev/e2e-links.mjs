// The way a link takes, for real: a computer's page, its real player window, a phone's page that puts the link on, one more
// device. Needs the internet for the services, no account; silent. Meets over our own relay on this computer.
//
//   node dev/e2e-links.mjs [soundcloud|youtube] [--closed]     --closed: nobody opened the player window beforehand
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { lab } from './lab.mjs';

const LINKS = { soundcloud: 'https://soundcloud.com/forss/flickermood', youtube: 'https://youtu.be/aqz-KE-bpKQ?t=20' };
const args = process.argv.slice(2);
const link = LINKS[args.find(a => !a.startsWith('--')) || 'soundcloud'], isClosed = args.includes('--closed');
const wait = ms => new Promise(r => setTimeout(r, ms));
const port = await new Promise(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => done(p)); }); });
const relay = spawn('python3', [fileURLToPath(new URL('../relay/relay.py', import.meta.url)), '--port', String(port)], { stdio: 'ignore' });
await wait(700);
const query = `lab&relay=${encodeURIComponent(`ws://127.0.0.1:${port}/mqtt`)}`;

// As people have it: autoplay only after a click, windows only from a click. Only the answer to Chrome's question is given.
const launch = puppeteer.launch;
puppeteer.launch = o => {
  if (!o.args.includes('--disable-audio-output')) throw new Error('This Chrome could be heard');
  return launch.call(puppeteer, { ...o, ignoreDefaultArgs: ['--mute-audio', '--disable-popup-blocking'] });
};
const l = await lab({ capture: true, quiet: true, args: ['--autoplay-policy=document-user-activation-required', '--auto-accept-this-tab-capture'] });
let failed = null;
const press = async (page, words) => {
  await page.bringToFront();
  await wait(700); // hidden pages have drawn nothing yet
  const b = await page.evaluateHandle(w => {
    const all = [...(document.querySelector('dialog[open]') || document).querySelectorAll('button')].filter(e => e.checkVisibility());
    return all.find(e => e.textContent.trim() === w) || all.find(e => e.textContent.includes(w));
  }, words);
  if (!b.asElement()) throw new Error(`No button "${words}". There are: ` + await page.evaluate(() => [...document.querySelectorAll('button')].filter(e => e.checkVisibility()).map(e => e.textContent.trim()).join(' | ')));
  await b.asElement().click();
};
try {
  const host = l.page;
  await host.goto(`${l.url}/index.html?host&${query}`);
  await host.waitForFunction('window.unison', { polling: 100 });
  const room = await host.evaluate('unison.state.room');
  if (!isClosed) {
    await press(host, 'Let everyone play links here');
    await host.waitForFunction("unison.state.stage === 'open'", { timeout: 15_000, polling: 100 });
    console.log('the player window is open');
  }
  const phones = [];
  for (const name of ['Mia', 'Jonas']) {
    const p = await l.newPage();
    // A phone's browser cannot share a tab, so it has no player window of its own.
    await p.setUserAgent({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1' });
    await p.evaluateOnNewDocument(() => { delete MediaDevices.prototype.getDisplayMedia; });
    await p.goto(`${l.url}/index.html?${query}#${room}`);
    await p.waitForFunction('window.unison', { polling: 100 });
    await p.click('body');
    await p.evaluate(n => unison.attach({ name: n }), name);
    phones.push(p);
  }
  for (const p of phones) await p.waitForFunction("['quiet', 'playing'].includes(unison.state.phase)", { timeout: 12_000, polling: 100 }).catch(async () => { throw new Error('a phone does not attach: ' + JSON.stringify(await p.evaluate('({ phase: unison.state.phase, error: unison.state.error, ctx: unison.engine?.ctx.state, here: document.visibilityState, active: navigator.userActivation.hasBeenActive })'))); });
  const t = Date.now();
  await phones[0].evaluate(u => unison.wish(u), link);
  if (isClosed) {
    await host.waitForFunction('unison.state.asked', { timeout: 6000, polling: 100 }).catch(async () => { throw new Error('the computer does not ask: ' + JSON.stringify(await host.evaluate('({ asked: unison.state.asked, wish: unison.state.wish, stage: unison.state.stage, can: unison.state.can, playing: unison.state.playing, error: unison.state.error, devices: unison.state.devices.map(d => [d.name, d.state, d.stage]) })'))); });
    console.log('the computer asks:', JSON.stringify(await host.evaluate('unison.state.asked')), '| Mia sees:', JSON.stringify(await phones[0].evaluate('unison.state.wish')));
    await press(host, 'Play');
  }
  const all = [host, ...phones];
  for (const p of all) await p.waitForFunction("unison.state.playing?.kind === 'stage' && unison.levels().peak > 0.01", { timeout: 40_000, polling: 100 });
  console.log(`heard on all three ${Date.now() - t} ms after Mia put it on:`, JSON.stringify(await phones[1].evaluate('unison.state.playing')));
  await wait(5000);
  const recs = await Promise.all(all.map(p => p.evaluate(async () => {
    const { record } = await import(new URL('./dev/lab/e2e-recorder.js', location.href).href);
    return record(unison.engine, 4);
  })));
  const tracks = recs.map(r => ({ ...r, x: new Int16Array(Uint8Array.from(atob(r.pcm), c => c.charCodeAt(0)).buffer) }));
  tracks.slice(1).forEach((b, i) => {
    const lags = compare(tracks[0], b), abs = lags.map(Math.abs).sort((x, y) => x - y), p95 = abs[Math.floor(abs.length * 0.95)];
    console.log(`${['Mia', 'Jonas'][i]} against the computer: p95 ${p95?.toFixed(3)} ms in ${lags.length} pieces`);
    if (!(p95 < 1)) failed = 'not in sync';
  });
  // From any device: pause and go on.
  await phones[1].evaluate("unison.transport('pause')");
  await host.waitForFunction('unison.state.source.controls.paused', { timeout: 8000, polling: 100 });
  await phones[1].evaluate("unison.transport('play')");
  await host.waitForFunction('!unison.state.source.controls.paused', { timeout: 8000, polling: 100 });
  console.log('Jonas can pause it and go on');
} catch (e) { failed = e.message; }
await l.close();
relay.kill();
console.log(failed ? 'FAILED: ' + failed : 'OK');
process.exit(failed ? 1 : 0);

// ms by which b plays the same sound later than a, for each quarter second with sound in it.
function compare(a, b) {
  const rate = a.rate, win = rate / 4, reach = Math.round(rate * 0.03), exact = (a.startMs - b.startMs) / 1000 * rate, shift = Math.round(exact), out = [];
  for (let s = reach; s + win + reach < a.x.length; s += win) {
    let loud = 0;
    for (let i = 0; i < win; i += 4) loud += a.x[s + i] ** 2;
    if (loud / (win / 4) < 100 ** 2) continue;
    const score = lag => {
      let sum = 0, eb = 1;
      for (let i = 0; i < win; i += 2) { const v = b.x[s + i + shift + lag] || 0; sum += a.x[s + i] * v; eb += v * v; }
      return sum / Math.sqrt(eb);
    };
    let best = 0, top = -Infinity;
    for (let lag = -reach; lag <= reach; lag++) { const v = score(lag); if (v > top) { top = v; best = lag; } }
    out.push((best - (exact - shift)) / rate * 1000);
  }
  return out;
}
