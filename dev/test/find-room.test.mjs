// The key, from the setup page to a guest's tap, in a real Chrome: a computer with the key, and a phone whose browser has none
// (its own storage). Google, YouTube and the song names are played by us; the room, the messages and the pages are real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { lab } from '../lab.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
const KEY = 'AIzaSy-only-in-this-browser';

test('a guest finds a song through the computer with the key', { timeout: 90_000 }, async t => {
  const port = await new Promise(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => done(p)); }); });
  const relay = spawn('python3', [fileURLToPath(new URL('../../relay/relay.py', import.meta.url)), '--port', String(port)], { stdio: 'ignore' });
  t.after(() => relay.kill());
  await wait(700);
  const l = await lab({ quiet: true });
  t.after(() => l.close());
  const query = `lab&relay=${encodeURIComponent(`ws://127.0.0.1:${port}/mqtt`)}`;

  const google = [];
  const outside = async (page, who) => {
    await page.setRequestInterception(true);
    page.on('request', r => {
      const u = new URL(r.url()), at = u.hostname;
      const json = (body, status = 200) => r.respond({ status, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(body) });
      if (['localhost', '127.0.0.1'].includes(at) || !/^http/.test(u.protocol)) { r.continue(); return; }
      if (r.method() === 'OPTIONS') { r.respond({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } }); return; }
      if (at === 'www.googleapis.com') {
        google.push([who, u.pathname.split('/').pop(), u.searchParams.get('key')]);
        if (u.searchParams.get('key') !== KEY) json({ error: { errors: [{ reason: 'badRequest' }], details: [{ reason: 'API_KEY_INVALID' }] } }, 400);
        else if (u.pathname.endsWith('/search')) json({ items: [{ id: { videoId: 'hearttopic1' }, snippet: { title: 'Heart of Gold', channelTitle: 'Neil Young - Topic' } }] });
        else json({ items: [] });
      } else if (at === 'labs.api.listenbrainz.org') json([{ recording_name: 'Heart of Gold', artist_credit_name: 'Neil Young', recording_mbid: 'm' }]);
      else if (at === 'www.wikidata.org') json({});
      else if (at === 'api.audius.co') json({ data: [] });
      else if (at === 'www.youtube.com') json({ title: 'Heart of Gold' });
      else json([]);
    });
    return page;
  };

  const host = await outside(l.page, 'computer');
  await host.goto(`${l.url}/index.html?host&${query}`);
  await host.waitForFunction('window.unison', { polling: 100 });
  assert.equal(await host.evaluate('unison.state.finds'), false);
  const room = await host.evaluate('unison.state.room');

  const phone = await outside(await (await l.browser.createBrowserContext()).newPage(), 'phone');
  await phone.goto(`${l.url}/index.html?${query}#${room}`);
  await phone.waitForFunction('window.unison', { polling: 100 });
  await phone.click('body');
  await phone.evaluate(() => unison.attach({ name: 'Mia' }));
  await phone.waitForFunction("['quiet', 'playing'].includes(unison.state.phase)", { timeout: 12_000, polling: 100 });
  await phone.evaluate(async () => { window.finder = (await import('./js/find/find.js')).createFinder({ session: unison }); });
  assert.deepEqual(await phone.evaluate("finder.search('heart of gold')"), [], 'without a key nothing is promised');

  // The owner enters the key, in another tab of the computer. First with a mistake.
  const setup = await outside(await l.newPage(), 'setup');
  await setup.goto(`${l.url}/setup.html`);
  await setup.type('#key', 'wrong');
  await setup.click('#save');
  await setup.waitForFunction("document.querySelector('#says').className === 'bad'", { polling: 100 });
  assert.match(await setup.$eval('#says', e => e.textContent), /does not know this key/);
  assert.equal(await setup.evaluate("localStorage.getItem('unison.youtube-key')"), null);
  await setup.$eval('#key', e => { e.value = ''; });
  await setup.type('#key', `  ${KEY} `);
  await setup.click('#save');
  await setup.waitForFunction("document.querySelector('#says').className === 'good'", { polling: 100 });
  assert.equal(await setup.$eval('#key', e => e.value), '');

  // Without a reload anywhere, the guest can find it now.
  await phone.waitForFunction('unison.state.finds', { timeout: 5000, polling: 100 });
  await phone.bringToFront();
  const [song] = await phone.evaluate("finder.search('heart of gold')");
  assert.deepEqual([song.title, song.artist, song.sources, song.links.youtube], ['Heart of Gold', 'Neil Young', ['youtube'], []]);
  assert.deepEqual(await phone.evaluate(s => unison.findVideo(s), song), ['hearttopic1']);
  assert.deepEqual(await phone.evaluate(s => unison.findVideo(s), song), ['hearttopic1']);
  assert.equal(google.filter(([, what]) => what === 'search').length, 1, 'the second time it is remembered');
  assert.ok(!google.some(([who]) => who === 'phone'), 'the phone never talks to Google');
  assert.ok(!JSON.stringify(await phone.evaluate('({ ...localStorage, ...sessionStorage, state: JSON.stringify(unison.state) })')).includes(KEY), 'the key is not on the phone');

  // Taken out again.
  await setup.bringToFront();
  await setup.click('#remove');
  await phone.waitForFunction('!unison.state.finds', { timeout: 5000, polling: 100 });
});
