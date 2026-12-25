// Where SOUND_BEHIND_MS in js/video/tab-picture.js (and film-picture.js) comes from.
//   node dev/lab/cinema-stamps.mjs [plays] [tab|file]
//
// One play says little: on a 60 Hz screen a 30 Hz film shows its pictures up to 8 ms early or late against its own sound,
// and where exactly is a matter of chance at every start. So the film's own clock is asked when each moment is heard
// (currentTime), and sound and picture are each held against that:
//   sound    capture's time stamp of a beep - the moment the film page says it is heard
//   picture  when a picture arrives here - the moment it is due on the film page's screen, by the quickest arrival
// The picture has to wait for the difference.
import { tabLab, quantile, line } from './cinema-lab.mjs';
import { makeFilm, FPS } from './cinema-film.mjs';

const plays = +(process.argv[2] || 8), kind = process.argv[3] || 'tab';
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
  if (kind === 'file') { await file(host); process.exitCode = 0; } else await tab(host, film);
} finally { await l.close(); }

async function file(host) {
  await host.evaluate(() => window.start('file'));
  await host.evaluate(() => window.show());
  await host.evaluate(() => window.host.setDelay('manual', 200));
  const sound = [], own = [], follow = [];
  for (let i = 0; i < plays; i++) {
    const r = await host.evaluate(async wait => {
      const place = v => performance.timeOrigin + performance.now() - v.currentTime * 1000;
      const mid = a => a.sort((x, y) => x - y)[a.length >> 1];
      window.source.controls.seek(1000);
      window.source.controls.play();
      await new Promise(r => setTimeout(r, wait));
      window.beeps.length = 0;
      const el = document.querySelector('video.cinema-screen'), a = [], b = [], seen = [];
      let on = true;
      const watch = () => el.requestVideoFrameCallback((t, m) => { seen.push(performance.timeOrigin + m.expectedDisplayTime - m.mediaTime * 1000); if (on) watch(); });
      watch();
      for (let i = 0; i < 60; i++) { await new Promise(r => setTimeout(r, 40)); a.push(place(window.source.media)); b.push(place(el)); }
      on = false;
      const first = mid(a), second = mid(b);
      return { late: window.beeps.map(x => { const d = (x - first) % 1000; return d > 500 ? d - 1000 : d; }), follow: second - first - 200, own: mid(seen) - second };
    }, 1500 + Math.random() * 100);
    sound.push(quantile(r.late, .5)); own.push(r.own); follow.push(r.follow);
  }
  console.log(line('sound stamped - first player is there', sound));
  console.log(line('second player behind the first - 200', follow));
  console.log(line('picture due - second player is there', own));
}

async function tab(host, film) {
  await host.evaluate(() => window.start('tab', { watch: true }));
  const sound = [], own = [];
  let lead = Infinity;
  for (let i = 0; i < plays; i++) {
    await film.evaluate(() => { window.shown.length = 0; return window.start(1); });
    await host.evaluate(() => { window.beeps.length = window.rows.length = 0; });
    await sleep(600 + Math.random() * 100);
    const clock = await film.evaluate(async () => {
      const v = document.getElementById('v'), list = [];
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 40));
        list.push(performance.timeOrigin + performance.now() - v.currentTime * 1000);
      }
      return list.sort((a, b) => a - b)[30];
    });
    const beeps = await host.evaluate(() => window.beeps);
    const rows = await host.evaluate(() => window.rows);
    const shown = new Map((await film.evaluate(() => window.shown)).map(([m, e]) => [Math.round(m * FPS), e]));
    const late = beeps.slice(1).map(b => { const x = (b - clock) % 1000; return x > 500 ? x - 1000 : x; });
    const pictures = [...shown].filter(([n]) => n > 45).map(([n, e]) => e - clock - n * 1000 / FPS);
    // rows carry Chrome's own zero; the arrival is in page time, so the lead can be read directly
    const leads = rows.filter(r => shown.has(r.n)).map(r => r.at - shown.get(r.n));
    lead = Math.min(lead, quantile(leads, .02));
    sound.push(quantile(late, .5));
    own.push(quantile(pictures, .5));
    console.log(`play ${i + 1}: sound stamped ${quantile(late, .5).toFixed(1)} ms after it is heard (${late.length}), `
      + `picture due ${quantile(pictures, .5).toFixed(1)} against it, arrives ${quantile(leads, .02).toFixed(1)} .. ${quantile(leads, .5).toFixed(1)}`);
  }
  console.log(line('sound', sound));
  console.log(line('picture in its own tab', own));
  console.log('quickest arrival', lead.toFixed(1), ' → SOUND_BEHIND_MS', (quantile(sound, .5) - lead).toFixed(1));
}
