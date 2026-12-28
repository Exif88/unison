// In Safari's own engine, with sound locked until a real tap: does ONE tap on "Home" on the published start page start the
// sound? Against the real room on the NAS, which plays the test beat meanwhile (everybody in the room hears it).
// Needs the player in --login mode and the line to its control port.
//   node dev/webkit/home-tap.mjs [times=3]
import puppeteer from 'puppeteer-core';
import { endBy } from './deadline.mjs';
import { webkit } from './webkit.mjs';

endBy(3);
const times = +(process.argv[2] || 3), sleep = ms => new Promise(r => setTimeout(r, ms));
const nas = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9339', defaultViewport: null });
const room = (await nas.pages()).find(p => /[?&]host/.test(p.url()));
const code = await room.evaluate('unison.state.room');
await room.evaluate("unison.chooseSource('test')");
const w = await webkit({ quiet: true });
let bad = 0;
for (let i = 1; i <= times; i++) {
  const p = await w.newPage({ width: 390, height: 844, gesture: true, agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1' });
  // This phone has been in the room before. Set before the page starts, because every evaluate() counts as a tap.
  await p.before((c, at) => localStorage.setItem('unison.rooms', JSON.stringify([{ code: c, name: 'Home', home: true, at }])), code, Date.now());
  await p.goto('https://exif88.github.io/unison/?lab');
  await sleep(3500);
  await p.tapAt(120, 640); // the middle of "Home"
  await sleep(6000);       // nothing is asked meanwhile: it would count as a tap, too
  const s = await p.evaluate(() => (window.unison?.engine ? { phase: unison.state.phase, ctx: unison.engine.ctx.state, peak: +unison.levels().peak.toFixed(3), from: unison.state.playing?.name } : { screen: document.body.innerText.replace(/\s+/g, ' ').slice(0, 200) }));
  const ok = s.phase === 'playing' && s.ctx === 'running' && s.peak > 0.001;
  if (!ok) { bad++; await p.shot(new URL(`../out/home-tap-${i}.png`, import.meta.url).pathname); }
  console.log(ok ? 'ok ' : 'NOT', i, JSON.stringify(s), p.log.map(e => e.text).join(' | ').slice(0, 200));
  await p.close();
}
await w.close();
await room.evaluate('unison.stopSource()');
await nas.disconnect();
console.log(bad ? 'FAILED' : 'OK');
process.exit(bad ? 1 : 0);
