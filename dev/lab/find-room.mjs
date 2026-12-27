// For real: a phone in the room searches a song and taps it, and the computer and the phone play it. Then a song that the phone
// plays by itself. Needs the internet for the services; no key, no account; silent. Meets over our own relay on this computer.
//   node dev/lab/find-room.mjs ["words for YouTube"] ["words for Audius"]
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { lab } from '../lab.mjs';

const [forComputer = 'beyonce halo', forPhone = 'deadmau5 unlucky'] = process.argv.slice(2);
const wait = ms => new Promise(r => setTimeout(r, ms));
const port = await new Promise(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => done(p)); }); });
const relay = spawn('python3', [fileURLToPath(new URL('../../relay/relay.py', import.meta.url)), '--port', String(port)], { stdio: 'ignore' });
await wait(700);
const query = `lab&relay=${encodeURIComponent(`ws://127.0.0.1:${port}/mqtt`)}`;
const launch = puppeteer.launch;
puppeteer.launch = o => {
  if (!o.args.includes('--disable-audio-output')) throw new Error('This Chrome could be heard');
  return launch.call(puppeteer, { ...o, ignoreDefaultArgs: ['--mute-audio', '--disable-popup-blocking'] });
};
const l = await lab({ capture: true, quiet: true, args: ['--autoplay-policy=document-user-activation-required', '--auto-accept-this-tab-capture'] });
let bad = 0;
const heard = (page, kind) => page.waitForFunction(k => unison.state.playing?.kind === k && unison.levels().peak > 0.01, { timeout: 40_000, polling: 100 }, kind);
try {
  const host = l.page;
  await host.goto(`${l.url}/index.html?host&${query}`);
  await host.waitForFunction('window.unison', { polling: 100 });
  await host.evaluate('unison.openStage()');
  await host.waitForFunction("unison.state.stage === 'open'", { timeout: 15_000, polling: 100 });
  const room = await host.evaluate('unison.state.room');

  const phone = await l.newPage();
  await phone.evaluateOnNewDocument(() => { delete MediaDevices.prototype.getDisplayMedia; }); // like every phone
  await phone.goto(`${l.url}/index.html?${query}#${room}`);
  await phone.waitForFunction('window.unison', { polling: 100 });
  await phone.click('body');
  await phone.evaluate(() => unison.attach({ name: 'Mia' }));
  await phone.waitForFunction("['quiet', 'playing'].includes(unison.state.phase)", { timeout: 12_000, polling: 100 });
  await phone.evaluate(async () => { window.finder = (await import('./js/find/find.js')).createFinder({ session: unison }); });

  for (const [text, kind, wanted] of [[forComputer, 'stage', 'youtube'], [forPhone, 'link', 'audius']]) {
    const found = await phone.evaluate(async t => {
      const from = performance.now(), list = await finder.search(t);
      window.found = list;
      return { ms: Math.round(performance.now() - from), list: list.map(s => `${s.title} – ${s.artist} [${s.sources}]`) };
    }, text);
    console.log(`"${text}" ${found.ms} ms:`, found.list.slice(0, 3));
    const i = found.list.findIndex(s => s.endsWith(`[${wanted}]`));
    if (i < 0) { bad++; console.log('  nothing from', wanted); continue; }
    const from = Date.now();
    const played = await phone.evaluate(n => finder.play(found[n]).catch(e => ({ code: e.code, message: e.message })), i);
    if (played.code) { bad++; console.log('  did not play:', played); continue; }
    await Promise.all([heard(host, kind), heard(phone, kind)]);
    console.log(`  tapped, heard on both after ${Date.now() - from} ms:`, played.link.slice(0, 80), JSON.stringify(await host.evaluate('({ title: unison.state.playing.title, by: unison.state.playing.name, self: unison.state.playing.self })')));
    await wait(2500);
  }
} catch (e) { bad++; console.log('ERROR', e.message); }
await l.close();
relay.kill();
process.exit(bad ? 1 : 0);
