// Is "Home" there, from outside, with nothing but its code? A hidden, silent phone joins and puts on a link. Everybody who is
// in the room hears it for a few seconds.
//   node dev/home-outside.mjs <code> [link]
import { lab } from './lab.mjs';

const [code, link = 'https://soundcloud.com/forss/flickermood'] = process.argv.slice(2);
const l = await lab({ quiet: true });
let failed = null;
try {
  const p = l.page;
  await p.evaluateOnNewDocument(() => { if (window.MediaDevices) delete MediaDevices.prototype.getDisplayMedia; });
  await p.goto(`https://exif88.github.io/unison/?lab#${code}`);
  await p.waitForFunction('window.unison', { polling: 100 });
  let t = Date.now();
  await p.evaluate("unison.attach({ name: 'Test phone' })");
  await p.waitForFunction("['quiet', 'playing'].includes(unison.state.phase)", { polling: 100, timeout: 25_000 });
  console.log(`in after ${Date.now() - t} ms:`, JSON.stringify(await p.evaluate('({ holder: unison.state.hostName, home: unison.state.home, offers: unison.state.offers, way: unison.state.path })')));
  t = Date.now();
  await p.evaluate(u => unison.wish(u), link);
  await p.waitForFunction("unison.state.playing?.kind === 'stage' && unison.levels().peak > 0.01", { polling: 100, timeout: 30_000 });
  console.log(`the link is heard after ${Date.now() - t} ms`);
  await new Promise(r => setTimeout(r, 1500));
  await p.evaluate("unison.transport('pause')");
  await new Promise(r => setTimeout(r, 800));
} catch (e) { failed = e.message; }
await l.close();
console.log(failed ? 'FAILED: ' + failed : 'OK');
process.exit(failed ? 1 : 0);
