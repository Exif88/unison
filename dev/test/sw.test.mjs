// The real sw.js in a real Chrome, in front of a tiny site under a sub-path whose server can be updated, slowed and
// switched off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { lab } from '../lab.mjs';

const worker = await readFile(new URL('../../sw.js', import.meta.url), 'utf8');

function site() {
  const s = { version: 1, delay: 0, sockets: new Set() };
  const files = () => ({
    '/unison/': ['text/html', `<!doctype html><link rel="stylesheet" href="./css/a.css"><p id="v">page ${s.version}</p>
      <script type="module" src="./js/app.js"></script>`],
    '/unison/css/a.css': ['text/css', `@font-face { font-family: x; src: url('../fonts/x.woff2') } p { color: red }`],
    '/unison/fonts/x.woff2': ['font/woff2', 'x'],
    '/unison/js/app.js': ['text/javascript', `import { part } from './part.js'; window.part = part;
      window.more = async () => (await import('./later.js')).later;
      navigator.serviceWorker.register('./sw.js');`],
    '/unison/js/part.js': ['text/javascript', `export const part = 'part ${s.version}';`],
    '/unison/js/later.js': ['text/javascript', `export const worklet = new URL('./tick.js', import.meta.url); export const later = 'later ${s.version}';`],
    '/unison/js/tick.js': ['text/javascript', `// ${s.version}`],
    '/unison/sw.js': ['text/javascript', worker],
  });
  const server = createServer((req, res) => {
    const file = files()[req.url.split('?')[0]];
    setTimeout(() => {
      // Like GitHub Pages: the browser may keep it for ten minutes without asking.
      if (file) res.writeHead(200, { 'content-type': file[0], 'cache-control': 'max-age=600' }).end(file[1]);
      else res.writeHead(404).end();
    }, s.delay);
  });
  server.on('connection', c => { s.sockets.add(c); c.on('close', () => s.sockets.delete(c)); });
  s.on = port => new Promise(done => server.listen(port || 0, '127.0.0.1', () => { s.port = server.address().port; done(); }));
  s.off = () => new Promise(done => { server.close(done); for (const c of s.sockets) c.destroy(); });
  return s;
}

test('fresh when the network answers, still there when it does not, never half and half', { timeout: 90_000 }, async () => {
  const s = site();
  await s.on();
  const l = await lab({ quiet: true });
  const read = async () => ({ page: await l.page.$eval('#v', e => e.textContent), part: await l.page.evaluate(() => window.part) });
  const url = `http://localhost:${s.port}/unison/`;
  try {
    await l.page.goto(url + '#K7MX2P');
    await l.page.waitForFunction(async () => navigator.serviceWorker.controller && (await (await caches.open('unison')).keys()).length >= 7, { timeout: 10_000, polling: 100 });
    const kept = await l.page.evaluate(async () => (await (await caches.open('unison')).keys()).map(r => new URL(r.url).pathname).sort());
    assert.deepEqual(kept, ['/unison/', '/unison/css/a.css', '/unison/fonts/x.woff2', '/unison/js/app.js', '/unison/js/later.js', '/unison/js/part.js', '/unison/js/tick.js']);

    s.version = 2;
    await l.page.goto(url + '?again');
    assert.deepEqual(await read(), { page: 'page 2', part: 'part 2' }, 'an update shows on the very next visit');

    // Nobody has loaded later.js in version 2 yet, so the copy still holds version 1 of it: this is the network's turn.
    assert.equal(await l.page.evaluate(() => window.more()), 'later 2');

    const { port } = s;
    await s.off();
    await l.page.goto(url + '?nobody-home');
    assert.deepEqual(await read(), { page: 'page 2', part: 'part 2' }, 'opens without a network');
    assert.equal(await l.page.evaluate(() => window.more()), 'later 2');

    s.version = 3;
    s.delay = 9000;
    await s.on(port);
    const from = Date.now();
    await l.page.goto(url + '?slow', { waitUntil: 'load' });
    assert.ok(Date.now() - from < 7000, `took ${Date.now() - from} ms`);
    assert.deepEqual(await read(), { page: 'page 2', part: 'part 2' }, 'all of it from the copy');
  } finally {
    await l.close();
    await s.off().catch(() => {});
  }
});
