// How long after its animation frame is a worker's WebGL picture on the screen?   node dev/lab/cinema-screen.mjs
// The capture stamps every picture with the time it is due on the captured tab's screen, in Chrome's own monotonic time.
// The film page translates that into the page's time: requestVideoFrameCallback tells it the same moment in page time.
import { tabLab, quantile, line } from './cinema-lab.mjs';
import { makeFilm } from './cinema-film.mjs';

await makeFilm();
const l = await tabLab({ title: 'PICK ME' });
const title = (page, t) => page.evaluate(t => { document.title = t; }, t);
try {
  const film = l.page;
  await film.goto(`${l.url}/dev/lab/cinema-source.html`);
  const screen = await l.newPage();
  await screen.goto(`${l.url}/dev/lab/cinema-screen.html`);
  const reader = await l.newPage();
  await reader.goto(`${l.url}/dev/lab/cinema-reader.html`);
  await reader.waitForFunction('window.ready', { polling: 100 });

  const capture = async (page, seconds, go = () => {}) => {
    await title(page, 'PICK ME');
    await reader.bringToFront(); // only the page in front may ask for a capture
    const run = reader.evaluate(o => window.read(o), { seconds });
    await reader.waitForFunction('window.reading', { polling: 100 });
    await title(page, 'x');
    await page.bringToFront();
    await go();
    const rows = await run;
    await reader.evaluate(() => { window.reading = false; });
    return rows;
  };

  const a = await capture(film, 6, () => film.evaluate(() => window.start(0)));
  const shown = new Map((await film.evaluate(() => window.shown)).map(([m, e]) => [Math.round(m * 30), e]));
  const zeros = a.filter(r => r.n && shown.has(r.n)).map(r => shown.get(r.n) - r.stamp);
  const zero = quantile(zeros, .5);
  console.log(line('film page: due on screen - stamp', zeros.map(z => z - zero)));
  console.log(line('arrival - due on screen (hidden film tab)', a.map(r => r.at - r.stamp - zero)));

  // Loaded anew several times: whether a worker's picture makes it into the same refresh is a matter of chance.
  for (const where of ['', '?page', '', '?page', '', '?page', '', '?page']) {
    await screen.goto(`${l.url}/dev/lab/cinema-screen.html${where}`);
    const b = await capture(screen, 2.5);
    const log = new Map((await screen.evaluate(() => window.log())).map(([n, ts, at]) => [n, [ts, at]]));
    const both = b.filter(r => log.has(r.n)).slice(20);
    console.log(line(`due on screen - animation frame, ${where ? 'page' : 'worker'}`, both.map(r => r.stamp + zero - log.get(r.n)[0])));
  }
} finally { await l.close(); }
process.exit(); // a socket that lingers must not keep this running
