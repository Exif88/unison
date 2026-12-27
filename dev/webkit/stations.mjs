// Do the stations and searches of js/audio/radio.js really work? With the real module, over the real network, in the lab's
// Chrome and in WebKit. Goes to foreign servers, so it is no part of the tests: run it by hand now and then.
//
//   node dev/webkit/stations.mjs [search words …]
//
// Nothing can be heard: both pages are muted and every source ends in a gain of 0.
import { lab } from '../lab.mjs';
import { webkit } from './webkit.mjs';
import { site } from './site.mjs';
import { endBy } from './deadline.mjs';

endBy(8);
const words = process.argv.slice(2), s = await site(undefined, 0), l = await lab({ quiet: true }), w = await webkit({ quiet: true });
const pages = { Chrome: l.page, WebKit: await w.newPage({ name: 'radio' }) };
let bad = 0;
for (const page of Object.values(pages)) {
  await page.goto(s.url + '/dev/lab/smoke.html');
  await page.evaluate(async () => {
    window.radio = await import(new URL('/js/audio/radio.js', location.href).href);
    const { createLinkSource } = await import(new URL('/js/audio/link-source.js', location.href).href);
    const ctx = new AudioContext();
    await ctx.resume();
    // Plays one for some seconds and says how much of the time there was sound.
    window.listen = async ({ url, name }, seconds) => {
      const t = performance.now();
      let source;
      try { source = await createLinkSource({ ctx, link: url, title: name }); } catch (e) { return { failed: e.code || String(e) }; }
      const ready = performance.now() - t, ear = new AnalyserNode(ctx, { fftSize: 2048 }), off = new GainNode(ctx, { gain: 0 }), x = new Float32Array(2048);
      source.node.connect(ear).connect(off).connect(ctx.destination);
      await new Promise(r => setTimeout(r, 1200));
      let loud = 0, all = 0, peak = 0;
      for (const end = performance.now() + seconds * 1000; performance.now() < end; all++) {
        await new Promise(r => setTimeout(r, 50));
        ear.getFloatTimeDomainData(x);
        const m = x.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
        peak = Math.max(peak, m);
        if (m > 0) loud++;
      }
      const live = source.controls.live;
      source.stop(); ear.disconnect(); off.disconnect();
      return { ready: Math.round(ready), sound: Math.round(loud / all * 100), peak: +peak.toPrecision(2), live };
    };
  });
}
// A muted WebKit gives nothing from a media element after 4.5 s (see webkit.mjs): songs are judged before that.
const secondsFor = (who, item) => (who === 'WebKit' && item.licence !== undefined ? 0.8 : 3);
const say = (who, item, r) => {
  const ok = !r.failed && r.sound > 90;
  if (!ok) bad++;
  console.log(`${ok ? 'ok ' : 'BAD'} ${who.padEnd(6)} ${item.name.slice(0, 38).padEnd(38)} ${r.failed || `there after ${r.ready} ms, sound ${r.sound} % of the time, peak ${r.peak}, ${r.live ? 'live' : 'a song'}`} ${item.licence ? '| ' + item.licence + ' | ' + item.about : ''}`);
};
for (const [who, page] of Object.entries(pages)) {
  if (!words.length) for (const item of await page.evaluate('radio.STATIONS')) say(who, item, await page.evaluate((i, n) => listen(i, n), item, 5));
  for (const text of words) for (const kind of ['searchStations', 'searchMusic']) {
    const t = Date.now(), found = await page.evaluate((k, x) => radio[k](x, { limit: 5 }).catch(e => ({ failed: e.code || String(e) })), kind, text);
    if (found.failed) { bad++; console.log('BAD', who, kind, text, found.failed); continue; }
    console.log(`-- ${who}, ${kind}("${text}"): ${found.length} in ${Date.now() - t} ms`);
    for (const item of found) say(who, item, await page.evaluate((i, n) => listen(i, n), item, secondsFor(who, item)));
  }
}
await w.close(); await l.close(); s.close();
console.log(bad ? `${bad} do not work` : 'all work');
process.exit(bad ? 1 : 0);
