// Lips and voice: how far apart are flash and beep in the cinema?
//   node dev/lab/cinema-sync.mjs file|tab [delay,delay,...] [seconds per start]
//   REAL=1 in the real app (index.html?lab&host) instead of the small stand-in cinema-host.html
//   ONPAGE=1 without the worker, NOGPU=1 without a graphics card, TALK=1 every single error, PICTURE=x.png the host page
//
// Three tabs: the film (for `tab`), the host page with the cinema, and a reader that captures the host page. The capture
// stamps a picture with the moment it is due on the screen; that is when the flash is seen. The beep is heard at the
// time stamp the capture module gave it, plus the delay: that is what every player promises. Error = seen - heard.
import { tabLab, quantile, line } from './cinema-lab.mjs';
import { makeFilm, FPS } from './cinema-film.mjs';

const kind = process.argv[2] || 'file';
const delays = (process.argv[3] || '90,200,350').split(',').map(Number);
const seconds = +(process.argv[4] || 6); // per start
const PLAYS = 4;
const sleep = ms => new Promise(r => setTimeout(r, ms));
await makeFilm();
// Gives the real app the handles that cinema-host.html has.
async function dressUp() {
  const { decodePacket } = await import('/js/net/packet.js');
  const { watchTrack } = await import('/dev/lab/cinema-watch.js');
  const { unison } = window;
  window.beeps = [];
  window.host = unison;
  window.start = async (kind, { watch } = {}) => {
    const options = kind === 'file'
      ? { files: [new File([await (await fetch('/dev/out/cinema-film.mp4')).blob()], 'Flash film.mp4', { type: 'video/mp4' })] } : {};
    await unison.chooseSource(kind, options);
    if (unison.state.error) throw new Error(JSON.stringify(unison.state.error));
    const { encoder } = unison.engine, send = encoder.onpacket;
    let last = -1e9;
    encoder.onpacket = packet => {
      send(packet);
      const p = decodePacket(packet.pcm), v = new DataView(p.data.buffer, p.data.byteOffset, p.data.byteLength);
      for (let i = 0; i < p.frames; i++) {
        if (Math.abs(v.getInt16(i * p.channels * 2, true)) < 1638) continue;
        const t = p.pts + i / 48;
        if (t - last > 200) window.beeps.push(t);
        last = t;
      }
    };
    window.source = unison.engine.source;
    if (watch) window.rows = watchTrack(window.source.videoTrack);
  };
  window.show = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Watch here in sync').click();
  window.cinema = { state: { skipped: 0, bytes: 0 } }; // the app keeps its own to itself
  window.ready = true;
}

const l = await tabLab({ title: 'PICK ME', quiet: !process.env.TALK, args: process.env.NOGPU ? ['--disable-gpu'] : [] });
const steady = { polling: 100, timeout: 20_000 };
const title = (page, t) => page.evaluate(t => { document.title = t; }, t);
const near = (t, list) => list.reduce((b, x) => Math.abs(x - t) < Math.abs(b - t) ? x : b, Infinity);
const flashesOf = rows => rows.filter((r, i) => i && r.flash && !rows[i - 1].flash);
try {
  const film = l.page;
  await film.goto(`${l.url}/dev/lab/cinema-source.html`);
  const reader = await l.newPage();
  await reader.goto(`${l.url}/dev/lab/cinema-reader.html`);
  await reader.waitForFunction('window.ready', steady);
  const read = async (page, secs, go = () => {}) => {
    await title(page, 'PICK ME');
    await reader.bringToFront();
    const run = reader.evaluate(o => window.read(o), { seconds: secs });
    run.catch(() => {});
    await reader.waitForFunction('window.reading', steady);
    await title(page, 'x');
    await page.bringToFront();
    return { run: run.then(async rows => { await reader.evaluate(() => { window.reading = false; }); return rows; }), went: await go() };
  };

  // Chrome's stamps → page time, from the film page, which knows the same moment in both.
  const a = await (await read(film, 4, () => film.evaluate(() => window.start(0)))).run;
  const shown = new Map((await film.evaluate(() => window.shown)).map(([m, e]) => [Math.round(m * FPS), e]));
  const zero = quantile(a.filter(r => r.n && shown.has(r.n)).map(r => shown.get(r.n) - r.stamp), .5);

  const host = await l.newPage();
  host.on('pageerror', e => console.log('[host]', e.message));
  if (process.env.REAL) {
    await host.goto(`${l.url}/index.html?lab&host`);
    await host.waitForFunction('window.unison', steady);
    await host.evaluate(dressUp);
  } else await host.goto(`${l.url}/dev/lab/cinema-host.html${process.env.ONPAGE ? '?onpage' : ''}`);
  await host.waitForFunction('window.ready', steady);
  await host.bringToFront();
  if (kind === 'tab') {
    await film.evaluate(() => document.getElementById('v').pause());
    await title(film, 'PICK ME');
    await host.evaluate(() => window.start('tab', { watch: typeof MediaStreamTrackProcessor === 'function' }));
    await title(film, 'x');
    await film.evaluate(() => window.start(0));
  } else {
    await film.goto('about:blank');
    await host.evaluate(() => window.start('file'));
  }
  await host.evaluate(() => window.show());

  for (const delay of delays) {
    await host.evaluate(ms => window.host.setDelay('manual', ms), delay);
    // Started anew every few seconds: how a film's pictures fall between the refreshes of the screen is different every
    // time, and one start alone would tell only one case.
    const starts = [];
    const start = async i => {
      const at = 1 + i * 7 + Math.random();
      starts.push(kind === 'tab' ? await film.evaluate(async at => { await window.start(at); return performance.timeOrigin + performance.now(); }, at)
        : await host.evaluate(at => { window.source.controls.seek(at * 1000); window.source.controls.play(); return performance.timeOrigin + performance.now(); }, at));
    };
    await start(0);
    const before = await host.evaluate(() => window.cinema.state);
    const { run } = await read(host, PLAYS * seconds);
    for (let i = 1; i < PLAYS; i++) { await sleep(seconds * 1000 - 300); await start(i); }
    const settled = t => t > firstRow + 1500 && starts.every(s => t < s || t > s + delay + 1500);
    const all = (await run).map(r => ({ ...r, t: r.stamp + zero }));
    const firstRow = all[0].t;
    const { beeps, state } = await host.evaluate(() => ({ beeps: window.beeps, state: window.cinema.state }));
    const heard = beeps.map(b => b + delay);
    const errors = flashesOf(all).filter(f => settled(f.t)).map(f => f.t - near(f.t, heard)).filter(e => Math.abs(e) < 450);
    if (process.env.TALK) console.log(errors.map((e, i) => { const f = flashesOf(all).filter(f => settled(f.t))[i]; const s = starts.filter(s => s < f.t).at(-1); return `${((f.t - s) / 1000).toFixed(1)}s:${e.toFixed(0)}`; }).join(" "));
    const first = all.filter((r, i) => i && r.n && r.n !== all[i - 1].n && settled(r.t));
    const steps = first.slice(1).map((r, i) => [r.n - first[i].n, r.t - first[i].t]).filter(([n]) => n > 0 && n < 15);
    const missing = steps.reduce((sum, [n]) => sum + n - 1, 0);
    console.log(line(`${kind} ${delay} ms: flash seen - beep heard`, errors), ` p95 of |error| ${quantile(errors.map(Math.abs), .95).toFixed(1)}`);
    console.log(line('   picture to picture', steps.map(s => s[1])),
      ` pictures ${steps.length}, never seen ${missing}, skipped by the canvas ${state.skipped - before.skipped}, held ${(state.bytes / 1e6).toFixed(0)} MB`);
    if (kind === 'tab' && !process.env.ONPAGE) {
      const base = flashesOf(await host.evaluate(() => window.rows)).map(r => r.stamp + zero);
      console.log(line('   the same two in the film\'s own tab', base.map(f => f - near(f, beeps)).filter(e => Math.abs(e) < 450)));
    }
    if (process.env.PICTURE) await host.screenshot({ path: process.env.PICTURE });
  }
} finally { await l.close(); }
process.exit(); // a socket that lingers must not keep this running
