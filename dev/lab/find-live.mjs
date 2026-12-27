// The search with the real services, without a key: what does it find, and how fast?    Needs the internet.
//   node dev/lab/find-live.mjs ["words" "words" …]
import { lab } from '../lab.mjs';

const wanted = process.argv.slice(2);
const TEXTS = wanted.length ? wanted : ['golden brown', 'blinding lights', 'dancing qu', 'queen', 'atemlos', '99 red balloons', 'heart of gold neil young', 'nothing else matters',
  'deadmau5', 'beyonce halo', 'ac/dc thunderstruck', 'espresso "sabrina"', 'qwertzuiop asdf'];
const l = await lab({ quiet: true });
let bad = 0;
try {
  const page = l.page;
  await page.goto(`${l.url}/dev/lab/capture-player.html`); // any page of ours will do
  await page.evaluate(async () => {
    const { createFinder } = await import('/js/find/find.js');
    const session = { state: { can: {}, devices: [] }, subscribe: () => () => {} };
    window.finder = createFinder({ session, key: null });
  });
  for (const text of TEXTS) {
    const r = await page.evaluate(async t => {
      const from = performance.now();
      const list = await finder.search(t).catch(e => e.code || e.name);
      return { ms: Math.round(performance.now() - from), list };
    }, text);
    if (typeof r.list === 'string') { bad++; console.log(text.padEnd(26), r.ms, 'ms', r.list); continue; }
    console.log(text.padEnd(26), r.ms, 'ms', r.list.length, 'songs');
    for (const s of r.list.slice(0, 5)) console.log('   ', `${s.title} – ${s.artist}`.slice(0, 70).padEnd(72), s.sources.join('+'), s.ms ? Math.round(s.ms / 1000) + ' s' : '', s.cover ? '' : 'no cover');
  }
} catch (e) { bad++; console.log('ERROR', e.message); }
await l.close();
process.exit(bad ? 1 : 0);
