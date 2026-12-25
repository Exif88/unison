// How many pictures of a captured tab may a page keep?   node dev/lab/cinema-pool.mjs
// Up to 10 the capture runs on; with 11 it stops for good. That is why js/video/ring.js copies.
import { tabLab } from './cinema-lab.mjs';
import { makeFilm } from './cinema-film.mjs';

await makeFilm();
const l = await tabLab({ title: 'Flash film', quiet: true });
try {
  await l.page.goto(`${l.url}/dev/lab/cinema-source.html`);
  await l.page.evaluate(() => window.start(0));
  for (const hold of [0, 6, 10, 11]) {
    const reader = await l.newPage();
    await reader.goto(`${l.url}/dev/lab/cinema-reader.html`);
    await reader.waitForFunction('window.ready', { polling: 100 });
    await reader.bringToFront();
    const rows = await reader.evaluate(o => window.read(o), { seconds: 5, hold });
    console.log(`keeping ${hold}: ${rows.length} pictures in 5 s`);
    await reader.close();
  }
} finally { await l.close(); }
process.exit();
