// What do Chrome's time stamps on a captured tab mean, and how many pictures may a page hold on to?
//   node dev/lab/cinema-probe.mjs [seconds] [hold]
import { tabLab, quantile, line } from './cinema-lab.mjs';
import { makeFilm } from './cinema-film.mjs';

const seconds = +(process.argv[2] || 12), hold = +(process.argv[3] || 0);
await makeFilm();
const l = await tabLab({ title: 'Flash film' });
const show = (name, a) => console.log(line(name, a));
try {
  const film = l.page;
  await film.goto(`${l.url}/dev/lab/cinema-source.html`);
  const probe = await l.newPage();
  await probe.goto(`${l.url}/dev/lab/cinema-probe.html`);
  await probe.waitForFunction('window.ready', { polling: 100 });
  await probe.bringToFront();
  const run = probe.evaluate(o => window.probe(o), { seconds, hold });
  await new Promise(r => setTimeout(r, 1500));
  await probe.bringToFront();
  await film.evaluate(() => window.start(0));
  const r = await run;
  const shown = await film.evaluate(() => window.shown);
  console.log('film', JSON.stringify(await film.evaluate(() => { const v = document.getElementById('v'); return { t: v.currentTime, muted: v.muted, vol: v.volume, audio: v.webkitAudioDecodedByteCount, vis: document.visibilityState }; })));
  console.log('video settings', JSON.stringify(r.settings));
  console.log('audio settings', JSON.stringify(r.audioSettings));
  console.log('context', JSON.stringify(r.ctx), JSON.stringify(r.debug), JSON.stringify(r.rvfc[5]));
  console.log('first frame', JSON.stringify(r.video[0]), ' last', JSON.stringify(r.video.at(-1)));
  const sizes = {};
  for (const f of r.video) sizes[`${f.w}x${f.h} ${f.format}`] = (sizes[`${f.w}x${f.h} ${f.format}`] || 0) + 1;
  console.log('sizes', JSON.stringify(sizes));

  // Stamps of a MediaStreamTrackProcessor count from Chrome's own monotonic zero. Three ways to find that zero:
  console.log('own canvas picture: zero, call, arrival', r.own.map(o => o.map(x => x.toFixed(2)).join(' ')).join(' | '));
  const zero = quantile(r.own.map(o => o[0]), .5);
  show('worker arrival - stamp', r.video.map(f => f.at - f.ts - zero));
  show('rvfc captureTime - stamp of the picture before it', r.rvfc.filter(m => m.captureTime).map(m => {
    const f = r.video.filter(x => x.at <= m.at).at(-1);
    return f ? m.captureTime - f.ts - zero : NaN;
  }).filter(x => !Number.isNaN(x)));
  show('stamp to stamp', r.video.slice(1).map((f, i) => f.ts - r.video[i].ts));

  // The film page's own idea of when each picture is on the screen.
  const at = new Map(shown.map(([m, e]) => [Math.round(m * 30), e]));
  const first = new Map();
  for (const f of r.video) if (f.n && !first.has(f.n)) first.set(f.n, f);
  const d = [...first].filter(([n]) => at.has(n)).map(([n, f]) => f.ts + zero - at.get(n));
  show('captured stamp - film page expectedDisplayTime', d);
  const nums = [...first.keys()];
  console.log('film pictures seen', nums.length, 'of', nums.at(-1) - nums[0] + 1);

  // Flash and beep, second by second.
  const flashes = [];
  let was = true;
  for (const f of r.video) { if (f.flash && !was) flashes.push(f.ts + zero); was = f.flash; }
  const near = (t, list) => list.reduce((b, x) => Math.abs(x - t) < Math.abs(b - t) ? x : b, Infinity);
  const pick = list => flashes.map(f => near(f, list) - f).filter(x => Math.abs(x) < 400);
  // AudioData stamps count from the page's time origin.
  show('audio track stamp of beep - flash stamp', pick(r.audioData.map(a => a.ts + r.origin)));
  show('audio track arrival - its stamp', r.audioData.map(a => a.at - r.origin - a.base));
  show('worklet (arrival envelope) beep - flash stamp', pick(r.worklet.map(t => t + r.env)));
} finally { await l.close(); }
