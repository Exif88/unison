// Is "Home" there, from outside, with nothing but its code? A hidden, silent phone that was never in there goes the way of a guest
// on the published page: "Home", the code, Join; then the start page again: one tap, and "Invite" shows the way in. Nobody in the
// room notices, unless a link is given: that one is played, and everybody hears it for a few seconds.
//   node dev/home-outside.mjs <code> [link]
import { lab } from './lab.mjs';
import { readQr } from './test/read-qr.mjs';

const [code, link] = process.argv.slice(2);
const SITE = 'https://exif88.github.io/unison/';
const l = await lab({ quiet: true });
let failed = null;
const need = (is, what) => { if (!is) throw new Error(what); console.log('ok ', what); };
try {
  const p = l.page;
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await p.evaluateOnNewDocument(() => { if (window.MediaDevices) delete MediaDevices.prototype.getDisplayMedia; });
  const isIn = () => p.waitForFunction("window.unison && ['quiet', 'playing'].includes(unison.state.phase)", { polling: 50, timeout: 25_000 });
  await p.goto(`${SITE}?lab`);
  await p.waitForSelector('.hm-once');
  await p.tap('.hm-home');
  await p.keyboard.type(code);
  await p.waitForSelector('.sat-go');
  let t = Date.now();
  await p.tap('.sat-go');
  await isIn();
  need(true, `a new device: Home, its code, Join, and in after ${Date.now() - t} ms`);
  console.log('   ', JSON.stringify(await p.evaluate('({ holder: unison.state.hostName, home: unison.state.home, offers: unison.state.offers, way: unison.state.path })')));
  await p.tap('.now-inv');
  await p.waitForSelector('.inv-qr svg');
  await new Promise(r => setTimeout(r, 500));
  need(readQr(await p.screenshot({ type: 'png' })) === `${SITE}#${code}`, 'in the room: a camera reads the way in from "Invite"');

  await p.goto('about:blank');
  await p.goto(`${SITE}?lab`);
  await p.waitForSelector('.hm-invite');
  await p.tap('.hm-invite');
  await p.waitForSelector('.inv-qr svg');
  await new Promise(r => setTimeout(r, 500));
  need(readQr(await p.screenshot({ type: 'png' })) === `${SITE}#${code}`, 'on the start page as well, without being in the room');
  await p.tap('.inv-shut');
  t = Date.now();
  await p.tap('.hm-home');
  await isIn();
  need(true, `the next time: one tap, and in after ${Date.now() - t} ms`);
  if (link) {
    t = Date.now();
    await p.evaluate(u => unison.wish(u), link);
    await p.waitForFunction("unison.state.playing?.kind === 'stage' && unison.levels().peak > 0.01", { polling: 100, timeout: 30_000 });
    need(true, `the link is heard after ${Date.now() - t} ms`);
    await new Promise(r => setTimeout(r, 1500));
    await p.evaluate("unison.transport('pause')");
    await new Promise(r => setTimeout(r, 800));
  }
} catch (e) { failed = e.message; }
await l.close();
console.log(failed ? 'FAILED: ' + failed : 'OK');
process.exit(failed ? 1 : 0);
