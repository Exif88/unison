// node dev/lab/lineup-many.mjs [presses=10] [seed=1] [line] [same] [keep]: lineup-many.html, and the recordings of every wrong
// move ("keep": of all) in dev/out/check/press-<seed>-<n>.json, to be looked at again without a browser. About 12 s a press.
// (A place in the lab is kept for four minutes, so rather several runs of 18 than one of 60.)
import { mkdirSync, writeFileSync } from 'node:fs';
import { lab } from '../lab.mjs';

const [presses = '10', seed = '1', ...more] = process.argv.slice(2);
const l = await lab();
let result, count = 0;
try {
  mkdirSync('dev/out/check', { recursive: true });
  await l.page.exposeFunction('keep', press => writeFileSync(`dev/out/check/press-${seed}-${count++}.json`, JSON.stringify(press)));
  await l.page.goto(`${l.url}/dev/lab/lineup-many.html?presses=${presses}&seed=${seed}${more.map(m => '&' + m).join('')}`);
  // Asked again and again: one long question is given up by Puppeteer after three minutes.
  for (const end = Date.now() + 45_000 * presses; !await l.page.evaluate('!!window.done');) {
    if (Date.now() > end) throw new Error('took too long');
    await new Promise(r => setTimeout(r, 1000));
  }
  result = await l.page.evaluate('window.done');
} catch (e) { result = { ok: false, error: e.message }; }
await l.close();
console.log(JSON.stringify(result));
process.exit(result.ok ? 0 : 1);
