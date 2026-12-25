// The real thing: one tab plays, another captures it.    node dev/lab/capture-tab.mjs [seconds]
import puppeteer from 'puppeteer-core';
import { lab } from '../lab.mjs';

const seconds = +(process.argv[2] || 20);

// puppeteer adds --mute-audio to every hidden Chrome, and a muted tab is captured as silence. It may only go when every
// sound ends in an artificial device anyway.
const launch = puppeteer.launch;
puppeteer.launch = o => {
  if (!o.args.includes('--disable-audio-output')) throw new Error('This Chrome could be heard');
  return launch.call(puppeteer, { ...o, ignoreDefaultArgs: ['--mute-audio'] });
};
const l = await lab({ capture: true, args: ['--auto-select-tab-capture-source-by-title=Unison lab player'] });
const wait = ms => new Promise(r => setTimeout(r, ms));
const cpu = async () => {
  const cdp = await l.browser.target().createCDPSession();
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  return Object.fromEntries(processInfo.map(p => [`${p.type}:${p.id}`, p.cpuTime]));
};
let result = { ok: false };
try {
  const player = l.page;
  await player.goto(`${l.url}/dev/lab/capture-player.html`);
  await player.waitForFunction('window.report', { polling: 200 });
  const host = await l.newPage();
  await host.goto(`${l.url}/dev/lab/capture-tab.html`);
  await wait(1500);
  await host.click('button');
  await host.waitForFunction('window.info', { timeout: 15000, polling: 200 });
  const info = await host.evaluate('window.info');
  await wait(1000);
  const before = await cpu();
  // The artificial sound device slips against real time now and then. When the playing tab was where is therefore noted
  // all along, not only at the end.
  const reports = [];
  for (let i = 0; i < seconds; i++) { await wait(1000); reports.push(await player.evaluate('window.report()')); }
  const after = await cpu();
  const other = reports.at(-1);
  const sound = await host.evaluate((o, r) => window.measure(o, r), other, reports);
  // Everything goes on when the host sits in the background.
  await player.bringToFront();
  await host.evaluate('window.reset()');
  await wait(3000);
  const hidden = await host.evaluate(() => ({ visibility: document.visibilityState, packets: window.count() }));
  // The person closes the tab.
  await host.bringToFront();
  await player.close();
  const ended = await host.waitForFunction('window.endedAt', { timeout: 5000, polling: 200 }).then(() => true, () => false);
  const cost = {};
  for (const k in after) if (after[k] - (before[k] || 0) > 0.02) cost[k] = +((after[k] - (before[k] || 0)) / seconds * 100).toFixed(1);
  result = {
    ok: info.surface === 'browser' && info.localMuted && info.hasVideo && sound.tone > 0.25 && sound.breaks < 3 && hidden.packets > 280 && ended,
    info, playerLead: other.lead, playerSlipMs: +(other.made0 - reports[0].made0).toFixed(2), sound, hidden, ended, cpuPercentOfOneCore: cost,
  };
} catch (e) { result.error = e.message; }
await l.close();
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
