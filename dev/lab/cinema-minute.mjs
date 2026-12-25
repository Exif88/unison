// A minute of a captured 1080p30 tab in the cinema: pictures lost, memory.   node dev/lab/cinema-minute.mjs [delay] [seconds]
import { execFileSync } from 'node:child_process';
import { tabLab } from './cinema-lab.mjs';
import { makeFilm } from './cinema-film.mjs';

const delay = +(process.argv[2] || 350), seconds = +(process.argv[3] || 60);
const sleep = ms => new Promise(r => setTimeout(r, ms));
await makeFilm();
const l = await tabLab({ title: 'Flash film', quiet: true });
try {
  const film = l.page;
  await film.goto(`${l.url}/dev/lab/cinema-source.html`);
  const host = await l.newPage();
  await host.goto(`${l.url}/dev/lab/cinema-host.html`);
  await host.waitForFunction('window.ready', { polling: 100 });
  await host.bringToFront();
  await host.evaluate(() => window.start('tab'));
  await host.evaluate(ms => window.host.setDelay('manual', ms), delay);
  await film.evaluate(() => window.start(0));
  const cdp = await l.browser.target().createCDPSession();
  // What macOS counts for every process of this Chrome (graphics memory included), in MB.
  const memory = async () => {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    const sum = {};
    for (const { id, type } of processInfo) {
      const mem = execFileSync('top', ['-l', '1', '-pid', String(id), '-stats', 'mem'], { encoding: 'utf8' }).trim().split('\n').at(-1).trim();
      sum[type] = (sum[type] || 0) + parseFloat(mem) * (mem.includes('G') ? 1024 : mem.includes('K') ? 1 / 1024 : 1);
    }
    return Object.entries(sum).filter(([k]) => /GPU|renderer/.test(k)).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', ');
  };
  await sleep(4000);
  console.log('before the cinema opens:', await memory());
  await host.evaluate(() => window.show());
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    await sleep(Math.min(12_000, seconds * 1000 / 4));
    const s = await host.evaluate(() => window.cinema.state);
    console.log(`${((Date.now() - t0) / 1000).toFixed(0)} s: shown ${s.shown}, skipped ${s.skipped}, copies ${(s.bytes / 1e6).toFixed(0)} MB;`, await memory());
  }
  await host.evaluate(() => window.cinema.close());
  await sleep(3000);
  console.log('after it is closed:', await memory());
} finally { await l.close(); }
process.exit();
