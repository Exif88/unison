// How far apart do two pages on this Mac think "now" is? Both ask the same small server for the time, many times. Each
// answer proves something: the question left before the server saw it, the answer came after. All proofs together leave a
// gap of a tenth of a millisecond, even though WebKit rounds its clock down to whole milliseconds.
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';

let server = null;
const serverNow = () => performance.timeOrigin + performance.now();

async function url() {
  server ??= new Promise(done => {
    const s = createServer((q, r) => {
      const at = serverNow();
      r.writeHead(200, { 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'content-type': 'text/plain' }).end(String(at));
    });
    s.keepAliveTimeout = 60_000;
    s.listen(0, '127.0.0.1', () => { s.unref(); done(`http://localhost:${s.address().port}/`); });
  });
  return server;
}

// The server's clock minus the page's, as [at least, at most].
async function bounds(page) {
  const rows = await page.evaluate(async u => {
    const { now } = await import(new URL('./js/time.js', location.href).href);
    const out = [];
    for (let i = 0; i < 400; i++) {
      const a = now();
      const t = +await (await fetch(u)).text();
      out.push([a, t, now()]);
      // Not in step with the millisecond.
      await new Promise(r => setTimeout(r, Math.random() * 3)); // never a busy loop: a stalled page plays differently
    }
    return { rows: out, grain: crossOriginIsolated || navigator.userAgentData ? 0.1 : 1 };
  }, await url());
  let low = -Infinity, high = Infinity;
  for (const [a, t, b] of rows.rows) {
    high = Math.min(high, t - a);
    low = Math.max(low, t - b - rows.grain); // the page's clock was rounded down
  }
  return [low, high];
}

export async function clockOffset(a, b) {
  const [al, ah] = await bounds(a), [bl, bh] = await bounds(b);
  // b's clock minus a's
  return { ms: (al + ah) / 2 - (bl + bh) / 2, within: (ah - al + bh - bl) / 2 };
}
