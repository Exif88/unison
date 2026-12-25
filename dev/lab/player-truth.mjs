// node dev/lab/player-truth.mjs [rateA] [rateB]   see player-truth.html (capturing the tab needs a click)
import puppeteer from 'puppeteer-core';
import { lab } from '../lab.mjs';

// A muted tab is captured as silence, and puppeteer mutes every hidden Chrome. That may only go because lab({ capture })
// sends all sound to a device that does not exist.
const launch = puppeteer.launch;
puppeteer.launch = o => {
  if (!o.args.includes('--disable-audio-output')) throw new Error('This Chrome could be heard');
  return launch.call(puppeteer, { ...o, ignoreDefaultArgs: ['--mute-audio'] });
};

const [a = 48000, b = 48000] = process.argv.slice(2);
const l = await lab({ capture: true, args: ['--auto-select-tab-capture-source-by-title=Two players'] });
let result;
try {
  await l.page.goto(`${l.url}/dev/lab/player-truth.html?a=${a}&b=${b}`);
  await l.page.click('#go');
  await l.page.waitForFunction('window.done', { timeout: 60_000, polling: 200 });
  result = await l.page.evaluate('window.done');
} catch (e) { result = { ok: false, error: e.message }; }
await l.close();
console.log(JSON.stringify(result));
process.exit(result.ok ? 0 : 1);
