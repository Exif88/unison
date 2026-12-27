// What radio.js makes of the answers of its two services. Whether the stations really play: dev/webkit/stations.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STATIONS, candidates, licenceName, searchMusic, searchStations, songsOf } from '../../js/audio/radio.js';

const row = more => ({ name: 'Jazz One', url_resolved: 'https://a.example/jazz', codec: 'MP3', hls: 0, tags: 'jazz,soul,blues', country: 'Switzerland', ...more });

test('stations: only what we can play and may play, each once', () => {
  const list = candidates([
    row(), row({ name: '  JAZZ   one ' }), row({ name: 'Same address', url_resolved: 'https://a.example/jazz?ref=2' }),
    row({ name: 'HLS', hls: 1, url_resolved: 'https://b.example/1' }), row({ name: 'Ogg', codec: 'OGG', url_resolved: 'https://b.example/2' }),
    row({ name: 'Not safe', url_resolved: 'http://b.example/3' }), row({ name: 'Groove Salad', url_resolved: 'https://ice6.somafm.com/groovesalad' }),
    row({ name: '# __Top 100__', codec: 'AAC+', url_resolved: 'https://c.example/x', tags: '', country: 'The Netherlands' }), row({ name: '', url_resolved: 'https://d.example/x' }),
  ]);
  assert.deepEqual(list, [
    { name: 'Jazz One', about: 'jazz, soul · Switzerland', url: 'https://a.example/jazz' },
    { name: 'Top 100__', about: 'Netherlands', url: 'https://c.example/x' },
  ]);
});

test('music: the songs of an album, with maker and licence', () => {
  const album = { identifier: 'x_1', title: ['Night'], creator: 'Somebody', licenseurl: 'http://creativecommons.org/licenses/by-nc-sa/4.0/' };
  assert.deepEqual(songsOf(album, { files: [{ name: '01 One & Two.mp3', title: 'One' }, { name: '01 One & Two_64kb.mp3' }, { name: 'cover.jpg' }, { name: 'b/03.mp3', artist: 'Guest' }] }), [
    { name: 'One', about: 'Somebody · Night', url: 'https://archive.org/download/x_1/01%20One%20%26%20Two.mp3', licence: 'CC BY-NC-SA', page: 'https://archive.org/details/x_1' },
    { name: '03', about: 'Guest · Night', url: 'https://archive.org/download/x_1/b/03.mp3', licence: 'CC BY-NC-SA', page: 'https://archive.org/details/x_1' },
  ]);
  assert.equal(licenceName('https://creativecommons.org/publicdomain/zero/1.0/'), 'CC0');
  assert.equal(licenceName('https://example.com/mine'), '');
});

test('the first stations: safe addresses, no name twice', () => {
  assert.ok(STATIONS.length >= 8);
  assert.equal(new Set(STATIONS.map(s => s.name)).size, STATIONS.length);
  for (const s of STATIONS) assert.match(s.url, /^https:/);
});

test('a service that is down says so, another mirror helps out', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('offline'); });
  await assert.rejects(searchStations('jazz'), { code: 'search-failed' });
  await assert.rejects(searchMusic('jazz'), { code: 'search-failed' });
  assert.deepEqual(await searchMusic('  !! '), []);
  const asked = [];
  globalThis.fetch.mock.mockImplementation(async url => {
    asked.push(new URL(url).hostname);
    if (url.startsWith('https://de1.')) throw new TypeError('down');
    if (url.includes('/json/')) return Response.json([row(), row({ name: 'Closed', url_resolved: 'https://closed.example/x' })]);
    if (url.includes('closed')) throw new TypeError('CORS');
    return new Response(new Uint8Array(10), { headers: { 'content-type': 'audio/mpeg' } });
  });
  assert.deepEqual((await searchStations('jazz')).map(s => s.name), ['Jazz One']);
  assert.ok(asked.includes('de2.api.radio-browser.info'));
});
