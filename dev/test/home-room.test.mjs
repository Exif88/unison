// A room that is always there (?host&home), between real pages: its code and name survive a restart, what it offers and the title of
// what it plays reach everybody, and a device that was in there finds it again with one tap.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { lab } from '../lab.mjs';
import { startRelay } from './pipe-road.mjs';

let l, relay;
before(async () => { relay = await startRelay(); l = await lab({ quiet: true }); });
after(async () => { await l?.close(); await relay?.stop(); });

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1';
const q = () => `lab&relay=${encodeURIComponent(relay.url)}`;
const get = (p, what) => p.evaluate(`unison.state.${what}`);
const until = (p, what, timeout = 20_000) => p.waitForFunction(what, { timeout, polling: 50 });

async function openHome(context) {
  const p = l.watch(await context.newPage());
  await p.goto(`${l.url}/index.html?${q()}&host&home`);
  await until(p, 'window.unison');
  return p;
}

test('the room keeps its code, says what it offers and what plays, and is found again with one tap', { timeout: 150_000 }, async () => {
  const nas = await l.browser.createBrowserContext(), hand = await l.browser.createBrowserContext();
  const first = l.watch(await nas.newPage());
  await first.goto(`${l.url}/setup.html`);
  await first.evaluate(() => { localStorage['unison.room'] = '"K7MX2P"'; });
  let host = await openHome(nas);
  assert.equal(await get(host, 'room'), 'K7MX2P');
  assert.equal(await get(host, 'home'), true);
  await host.evaluate(async () => { unison.setName('Home'); unison.setOffers({ spotify: 'Web Player (Chrome)', nonsense: 7 }); await unison.chooseSource('test'); unison.setTitle('Golden Brown, The Stranglers'); });

  const phone = l.watch(await hand.newPage());
  await phone.setUserAgent(PHONE);
  await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await phone.goto(`${l.url}/index.html?${q()}#K7MX2P`);
  await until(phone, 'window.unison');
  await phone.evaluate(() => { unison.attach({ name: 'Mia' }); });
  await until(phone, "unison.state.phase === 'playing'");
  assert.equal(await get(phone, 'home'), true);
  assert.deepEqual(await get(phone, 'offers'), { spotify: 'Web Player (Chrome)' });
  assert.equal(await get(phone, 'playing.title'), 'Golden Brown, The Stranglers');
  await host.evaluate(() => { unison.setTitle('Peaches'); unison.setOffers(null); });
  await until(phone, "unison.state.playing.title === 'Peaches' && unison.state.offers === null");
  assert.equal(await get(host, 'source.title'), 'Peaches');
  await host.evaluate(() => unison.chooseSource('test'));
  await until(phone, "unison.state.playing.title !== 'Peaches'"); // a new source begins without it

  // Its keeper finds songs for everybody and starts them on Spotify's own page. Here a function stands for home/player.py.
  await host.evaluate(() => {
    window.told = [];
    unison.setOffers({ spotify: 'Web Player (Chrome)', search: 'Spotify, SoundCloud, YouTube' });
    unison.setDesk(m => {
      told.push(m);
      if (m.search) unison.deskSays({ n: m.n, found: { spotify: [{ id: '5GpfyJrKHJI36jDKtQiyGN', title: 'Golden Brown', artist: 'The Stranglers', ms: 206000 }], soundcloud: [], youtube: [{ id: 'bad', title: 'x' }] } });
      if (m.play) unison.deskSays(m.play.startsWith('track') ? { n: m.n, ok: true } : { n: m.n, code: 'link-failed' });
    });
  });
  await until(phone, 'unison.state.offers?.search');
  assert.deepEqual(await phone.evaluate(() => unison.askHome('golden brown')), { spotify: [{ id: '5GpfyJrKHJI36jDKtQiyGN', title: 'Golden Brown', artist: 'The Stranglers', ms: 206000, cover: '' }], soundcloud: [], youtube: [] });
  await phone.evaluate(() => unison.wish('https://open.spotify.com/album/5GpfyJrKHJI36jDKtQiyGN'));
  await until(phone, "unison.state.wish?.state === 'failed'");
  await phone.evaluate(() => unison.wish('https://open.spotify.com/track/5GpfyJrKHJI36jDKtQiyGN'));
  await until(phone, "unison.state.wish?.state === 'playing' && unison.state.wish.by === 'Mia'");
  assert.deepEqual(await host.evaluate(() => told.map(({ n, ...m }) => m)), [{ search: 'golden brown' }, { play: 'album/5GpfyJrKHJI36jDKtQiyGN' }, { play: 'track/5GpfyJrKHJI36jDKtQiyGN' }]);
  await host.evaluate(() => { unison.setOffers({ spotify: 'Web Player (Chrome)' }); unison.setDesk(null); });

  // The computer starts anew: same code, same name. The phone comes back by itself, and nobody is asked to carry on meanwhile.
  await host.close();
  await until(phone, 'unison.state.silent', 30_000);
  assert.equal(await get(phone, 'orphan'), false);
  host = await openHome(nas);
  assert.equal(await get(host, 'room'), 'K7MX2P');
  assert.equal(await get(host, 'devices[0].name'), 'Home');
  await until(phone, "unison.state.phase === 'quiet' && !unison.state.silent", 30_000);

  // Another day: the start page knows it.
  await phone.goto('about:blank');
  await phone.goto(`${l.url}/index.html?${q()}`);
  await phone.waitForSelector('.hm-invite');
  await phone.tap('.hm-home');
  await until(phone, "window.unison?.state.phase === 'quiet'", 30_000);
  assert.equal(await phone.evaluate(() => location.hash), '#K7MX2P');

  // A device that was never in there: Home is there as well, asks for the code once, and is in.
  const other = await l.browser.createBrowserContext(), guest = l.watch(await other.newPage());
  await guest.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await guest.goto(`${l.url}/index.html?${q()}`);
  await guest.waitForSelector('.hm-once');
  await guest.tap('.hm-home');
  await guest.keyboard.type('k7mx2p');
  await guest.waitForSelector('.sat-go');
  await guest.tap('.sat-go');
  await until(guest, "window.unison?.state.phase === 'quiet'", 30_000);
  await guest.goto('about:blank');
  await guest.goto(`${l.url}/index.html?${q()}`);
  await guest.waitForSelector('.hm-invite');
  await other.close();

  // And when nobody is there, it says so in one line.
  await host.close();
  await phone.goto('about:blank');
  await phone.goto(`${l.url}/index.html?${q()}`);
  await phone.waitForSelector('.hm-invite');
  await phone.tap('.hm-home');
  await until(phone, "document.querySelector('.sat-words h1')?.textContent === 'Home does not answer right now'", 30_000);
});
