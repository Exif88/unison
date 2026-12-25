// How quickly does the second player of a film file fall into step after a start, a jump, a pause?
//   node dev/lab/cinema-follow.mjs
import { lab } from '../lab.mjs';
import { makeFilm } from './cinema-film.mjs';

await makeFilm();
const l = await lab({ quiet: true, args: ['--window-size=1920,1167'] });
try {
  const host = l.page;
  host.on('pageerror', e => console.log(e.message));
  await host.goto(`${l.url}/dev/lab/cinema-host.html`);
  await host.waitForFunction('window.ready', { polling: 100 });
  await host.evaluate(() => window.start('file'));
  await host.evaluate(() => window.show());
  await host.evaluate(() => window.host.setDelay('manual', 200));
  const trace = await host.evaluate(async () => {
    const c = window.source.controls, first = window.source.media, el = document.querySelector('video.cinema-screen');
    const out = {}, wait = ms => new Promise(r => setTimeout(r, ms));
    // The first player's place, 200 ms ago, against the second one's, every animation frame.
    let past = [], rows = null;
    (function look() {
      requestAnimationFrame(look);
      const t = performance.now();
      past.push([t, first.currentTime]);
      while (past[1]?.[0] < t - 200) past.shift();
      const [[t0, m0], [t1, m1]] = past.length > 1 ? past : [past[0], past[0]];
      const place = t1 === t0 ? m0 : m0 + (m1 - m0) * (t - 200 - t0) / (t1 - t0);
      rows?.push([t, (el.currentTime - place) * 1000, el.playbackRate, el.paused || el.seeking]);
    })();
    const run = async (name, act, ms = 3500) => {
      rows = [];
      const t0 = performance.now();
      act();
      await wait(ms);
      out[name] = rows.filter((r, i) => i % 9 === 0).map(([t, off, rate, stands]) => `${Math.round(t - t0)}:${Math.round(off)}${stands ? 's' : rate !== 1 ? '*' : ''}`).join(' ');
    };
    await wait(1500);
    await run('jump while playing', () => c.seek(20000));
    await run('jump while playing 2', () => c.seek(43210));
    await run('pause', () => c.pause(), 1200);
    await run('play', () => c.play());
    await run('pause 2', () => c.pause(), 1200);
    await run('jump while paused', () => c.seek(5000), 1200);
    await run('play 2', () => c.play());
    return out;
  });
  for (const [name, text] of Object.entries(trace)) console.log(name.padEnd(22), text, '\n');
} finally { await l.close(); }
process.exit(); // a socket that lingers must not keep this running
