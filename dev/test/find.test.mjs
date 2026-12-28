// The search without the internet: the services are played by a small table.
import test from 'node:test';
import assert from 'node:assert/strict';
import { combine, fits, isSame, merge, pickVideos, plain } from '../../js/find/match.js';
import { clean, createAsking, createBudget, spotifyPath } from '../../js/session/asking.js';

// ---- the world outside -------------------------------------------------------------------------------------------

const wd = (id, name, by, yt, { type = 'Q134556', s, known = 5 } = {}) => ({ title: id, cirrusdoc: [{ source: {
  labels: { en: [name, 'Another Name'] }, sitelink_count: known,
  statement_keywords: [`P31=${type}`, `P175=${by}`, `P1651=${yt}`, `P1651=${yt}[P1810=x]`, ...(s ? [`P1651=${yt}[P2047=${s}]`] : [])],
} }] });
let world, asked;
const reset = () => {
  asked = { wikidata: [], audius: [], names: [], search: [], oembed: [] };
  world = { wikidata: () => [], audius: () => [], names: () => [], search: () => [], refused: new Set(), fail: {} };
};
const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
globalThis.fetch = async (url, { signal } = {}) => {
  const u = new URL(url), at = u.hostname, q = u.searchParams;
  await new Promise((ok, no) => { setTimeout(ok, world.slow?.[at] || 1); signal?.addEventListener('abort', () => no(new DOMException('', 'AbortError'))); });
  if (world.fail[at]) return answer(world.fail[at].body || {}, world.fail[at].status || 500);
  // In this small world the number of an artist is the name itself.
  if (at === 'www.wikidata.org' && q.get('action') === 'wbgetentities') return answer({ entities: Object.fromEntries(q.get('ids').split('|').map(n => [n, { labels: { en: { value: n } } }])) });
  if (at === 'www.wikidata.org') { const text = q.get('gsrsearch').split(' haswb')[0]; asked.wikidata.push(text); return answer({ query: { pages: world.wikidata(text) } }); }
  if (at === 'api.audius.co') { asked.audius.push(q.get('query')); return answer({ data: world.audius(q.get('query')) }); }
  if (at === 'labs.api.listenbrainz.org') { asked.names.push(q.get('query')); return answer(world.names(q.get('query'))); }
  if (at === 'api.listenbrainz.org') return answer([]);
  if (at === 'www.youtube.com') { const id = q.get('url').slice(-11); asked.oembed.push(id); return answer({ title: id }, world.refused.has(id) ? 401 : 200); }
  if (at === 'www.googleapis.com' && u.pathname.endsWith('/search')) { asked.search.push(q.get('q')); return answer({ items: world.search(q.get('q')).map(([id, title, channelTitle]) => ({ id: { videoId: id }, snippet: { title, channelTitle } })) }); }
  if (at === 'www.googleapis.com') return answer({ items: [] });
  throw new Error('nobody knows ' + url);
};
const saved = new Map();
globalThis.localStorage = { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
const { createFinder } = await import('../../js/find/find.js');
const { createDesk, key: theKey } = await import('../../js/find/desk.js');
const { createFinding } = await import('../../js/session/finding.js');

// A room: a phone (stage false) or a computer. `plays` says of every link what becomes of it.
function room({ stage = false, open = true, plays = () => 'playing' } = {}) {
  const subs = new Set(), log = [];
  const session = {
    log, state: { can: { stage }, devices: [{ self: true, state: 'ok', stage: stage ? 'closed' : 'none' }, ...(open ? [{ state: 'ok', stage: 'open' }] : [])], wish: null, error: null, source: null },
    subscribe(fn) { subs.add(fn); fn(session.state); return () => subs.delete(fn); },
    set(p) { session.state = { ...session.state, ...p }; for (const fn of [...subs]) fn(session.state); },
    dismissError() { log.push('dismiss'); session.set({ error: null }); },
    async chooseSource(kind, { link }) {
      log.push(`${kind} ${link}`);
      const is = plays(link);
      session.set(is === 'playing' ? { source: { kind }, error: null } : { error: { code: is, message: is } });
      return is === 'playing';
    },
    async wish(link, title) {
      if (stage && !open) { await session.chooseSource('stage', { link }); return; }
      log.push(`wish ${link} ${title}`);
      const is = plays(link);
      setTimeout(() => session.set({ wish: { link, state: 'sent' } }), 2);
      setTimeout(() => session.set({ wish: { link, state: is === 'playing' ? 'playing' : is === 'nobody' ? 'nobody' : 'failed' } }), 6);
    },
  };
  return session;
}
const yt = id => 'https://www.youtube.com/watch?v=' + id;
// With a key this device is the one that may ask YouTube.
function start(options, key = '') {
  saved.clear();
  theKey.set(key);
  const session = room(options), desk = createDesk({ onchange: () => session.set({ finds: desk.can }) });
  Object.assign(session, { findVideo: desk.videos });
  session.state.finds = desk.can;
  return { session, desk, finder: createFinder({ session }) };
}

// ---- matching ----------------------------------------------------------------------------------------------------

test('the same song under different names', () => {
  const same = (a, b) => isSame({ title: a[0], artist: a[1] }, { title: b[0], artist: b[1] });
  assert.ok(same(['Golden Brown', 'The Stranglers'], ['Golden Brown (Remastered 2001)', 'Stranglers']));
  assert.ok(same(['Get Lucky (feat. Pharrell Williams)', 'Daft Punk'], ['Get Lucky', 'Daft Punk feat. Pharrell Williams']));
  assert.ok(same(['Für Elise', 'Beyoncé'], ['Fur Elise', 'Beyonce']));
  assert.ok(!same(['Hurt', 'Johnny Cash'], ['Hurt', 'Nine Inch Nails']));
  assert.ok(!same(['Strobe', 'deadmau5'], ['Strobe (Live)', 'deadmau5']));
  assert.ok(!same(['Strobe', 'deadmau5'], ['Strobe (Dimension Remix)', 'deadmau5']));
  assert.equal(plain('  AC/DC – Ça ira! '), 'ac dc ca ira');
});

test('what somebody types', () => {
  const song = { title: 'Dancing Queen', artist: 'ABBA' };
  for (const t of ['dancing queen', 'dancing qu', 'abba danc', 'QUEEN dancing', 'd']) assert.ok(fits(song, t), t);
  for (const t of ['dan queen', 'dancing king', '']) assert.ok(!fits(song, t), t);
});

test('one list: every song once, the wanted one first', () => {
  const videos = [{ title: 'City of Blinding Lights', artist: 'U2', links: { youtube: ['a'] } }, { title: 'Blinding Lights', artist: 'The Weeknd', links: { youtube: ['b'] }, ms: 200_000 }];
  const free = [{ title: 'Blinding Lights', artist: 'The Weeknd', cover: 'c', links: { audius: 'x' } }];
  const list = merge('blinding lights', videos, free);
  assert.deepEqual(list.map(s => s.title), ['Blinding Lights', 'City of Blinding Lights']);
  assert.deepEqual(list[0], { title: 'Blinding Lights', artist: 'The Weeknd', links: { youtube: ['b'], audius: 'x' }, ms: 200_000, cover: 'c', sources: ['audius', 'youtube'] });
});

test('the well-known one first', async () => {
  reset();
  const { finder } = start();
  world.wikidata = () => [wd('Q1', 'Nothing Else Matters', 'Little Mix', 'littlemix01', { known: 1 }), wd('Q2', 'Nothing Else Matters', 'Metallica', 'metallica01', { known: 36 })];
  assert.deepEqual((await finder.search('nothing else matters')).map(s => s.artist), ['Metallica', 'Little Mix']);
});

test('the song itself, not its karaoke version', () => {
  const song = { title: 'Heart of Gold', artist: 'Neil Young', ms: 187_000 };
  const v = (id, title, channel, s, embeddable) => ({ id, title, channel, ms: s * 1000, embeddable });
  assert.deepEqual(pickVideos(song, [
    v('karaoke', 'Heart of Gold (Karaoke Version) Neil Young', 'Sing King', 190), v('live', 'Neil Young - Heart of Gold (Live 1971)', 'Neil Young', 220),
    v('hour', 'Neil Young - Heart of Gold 1 HOUR', 'Loops', 3600), v('topic', 'Heart of Gold', 'Neil Young - Topic', 187), v('no', 'Neil Young - Heart of Gold', 'Neil Young', 187, false),
    v('other', 'Old Man', 'Neil Young', 200), v('cover', 'Heart of Gold cover', 'Somebody', 190),
  ])[0], 'topic');
  assert.deepEqual(pickVideos(song, [v('other', 'Old Man', 'Neil Young', 200)]), []);
  // The live version, when that is what was wanted.
  assert.equal(pickVideos({ title: 'Heart of Gold (Live)', artist: 'Neil Young' }, [v('studio', 'Heart of Gold', 'Neil Young - Topic', 187), v('live', 'Neil Young - Heart of Gold (Live)', 'Neil Young', 220)]).length, 2);
});

// ---- searching ---------------------------------------------------------------------------------------------------

test('without a key: only songs that are known to play', async () => {
  reset();
  const { finder } = start();
  world.wikidata = () => [wd('Q1', 'Golden Brown', 'The Stranglers', 'stranglers1', { s: 208, known: 30 }), wd('Q2', 'Golden Brown Two', 'Somebody', 'refusedvid1'), wd('Q3', 'Golden Brown', 'Film', 'filmtrailer', { type: 'Q11424' })];
  world.audius = () => [
    { id: 'A1', title: 'Golden Browning', duration: 200, user: { name: 'Checked', is_verified: true }, access: { stream: true } },
    { id: 'A2', title: 'The Stranglers - Golden Brown', duration: 206, user: { name: 'Thief', is_verified: false }, access: { stream: true } },
    { id: 'A3', title: 'Golden Brown Gated', duration: 200, user: { name: 'Checked', is_verified: true }, is_stream_gated: true },
  ];
  world.refused.add('refusedvid1');
  const list = await finder.search('  Golden  brown ');
  assert.deepEqual(list.map(s => [s.title, s.artist, s.sources, s.alone]), [['Golden Brown', 'The Stranglers', ['youtube'], false], ['Golden Browning', 'Checked', ['audius'], true]]);
  assert.equal(list[0].ms, 208_000);
  assert.deepEqual(finder.state, { all: false });
  assert.deepEqual([asked.names, asked.search], [[], []]);
  // The second time nobody is asked.
  assert.equal(await finder.search('golden brown'), list);
  assert.equal(asked.wikidata.length, 1);
});

test('while typing: one question, half words, and what was there stays', async () => {
  reset();
  const { finder } = start();
  world.wikidata = text => (/\b(dancing|queen)\b/.test(text) && !/qu$/.test(text) ? [wd('Q1', 'Dancing Queen', 'ABBA', 'dancingquee'), wd('Q2', 'Dancing in the Dark', 'Bruce Springsteen', 'dancingdark')] : []);
  const early = ['d', 'da', 'dan'].map(t => finder.search(t).then(() => 'answered', e => e.name));
  const list = await finder.search('dancing');
  assert.deepEqual(await Promise.all(early), ['AbortError', 'AbortError', 'AbortError']);
  assert.equal(list.length, 2);
  assert.deepEqual(asked.wikidata, ['dancing']);
  assert.deepEqual((await finder.search('dancing qu')).map(s => s.title), ['Dancing Queen']);
  assert.deepEqual(await finder.search('   '), []);
});

test('nobody answers: an error, and it is asked again the next time', async () => {
  reset();
  const { finder } = start();
  world.fail = { 'www.wikidata.org': {} };
  await assert.rejects(finder.search('wonderwall'), { code: 'search-failed' }, '"nothing found" would be a lie');
  world.fail = { 'api.audius.co': {} };
  world.wikidata = () => [wd('Q1', 'Wonderwall', 'Oasis', 'wonderwall1')];
  assert.equal((await finder.search('wonderwall')).length, 1, 'one of them is enough');
});

// ---- playing -----------------------------------------------------------------------------------------------------

const song = (more = {}) => ({ id: 'neil young|heart of gold', title: 'Heart of Gold', artist: 'Neil Young', ms: 0, links: { youtube: [] }, sources: ['youtube'], ...more });

test('YouTube is asked for a song that is wanted, once', async () => {
  reset();
  const { session, desk, finder } = start({}, 'KEY');
  world.names = () => [{ recording_name: 'Heart of Gold', artist_credit_name: 'Neil Young', recording_mbid: 'm', release_mbid: 'r' }];
  world.search = () => [['karaoke0001', 'Heart of Gold Karaoke', 'Sing'], ['hearttopic1', 'Heart of Gold', 'Neil Young - Topic'], ['heartvideo1', 'Neil Young - Heart of Gold', 'Neil Young']];
  const [found] = await finder.search('heart of gold');
  assert.deepEqual([found.sources, asked.search], [['youtube'], []], 'shown, but not searched for');
  assert.deepEqual(await finder.play(found), { source: 'youtube', link: yt('hearttopic1') });
  assert.deepEqual(asked.search, ['Neil Young Heart of Gold']);
  assert.deepEqual(session.log, [`wish ${yt('hearttopic1')} Heart of Gold, Neil Young`]);
  await finder.play(found);
  Object.assign(session, { findVideo: createDesk().videos }); // also after a reload
  await createFinder({ session }).play(found);
  assert.equal(asked.search.length, 1);
  assert.ok(desk.can);
});

test('one refuses, the next one plays', async () => {
  reset();
  const { session, finder } = start({ plays: link => (/audius|firstvideo1/.test(link) ? 'link-failed' : 'playing') });
  world.refused.add('refusedvid1');
  const result = await finder.play(song({ links: { audius: 'https://api.audius.co/x', youtube: ['refusedvid1', 'firstvideo1', 'secondvid01'] } }));
  assert.equal(result.link, yt('secondvid01'));
  assert.deepEqual(session.log, ['link https://api.audius.co/x', 'dismiss', `wish ${yt('firstvideo1')} Heart of Gold, Neil Young`, `wish ${yt('secondvid01')} Heart of Gold, Neil Young`]);
});

test('on the computer itself, and what is not the fault of the link', async () => {
  reset();
  const one = start({ stage: true, open: false });
  assert.equal((await one.finder.play(song({ links: { youtube: ['firstvideo1'] } }))).link, yt('firstvideo1'));
  const two = start({ stage: true, open: false, plays: () => 'stage-closed' });
  await assert.rejects(two.finder.play(song({ links: { youtube: ['firstvideo1', 'secondvid01'] } })), { code: 'stage-closed' });
  assert.equal(two.session.log.length, 1, 'no second try behind the back of somebody who closed the window');
  const three = start({ plays: () => 'nobody' });
  await assert.rejects(three.finder.play(song({ links: { youtube: ['firstvideo1'] } })), { code: 'nobody' });
  const four = start({ plays: () => 'needs-tap' });
  await assert.rejects(four.finder.play(song({ links: { audius: 'x', youtube: ['firstvideo1'] } })), { code: 'needs-tap' });
});

test('another song tapped meanwhile', async () => {
  reset();
  const { finder } = start();
  const first = finder.play(song({ links: { youtube: ['firstvideo1'] } })).then(() => 'played', e => e.code);
  await finder.play(song({ id: 'b', links: { youtube: ['secondvid01'] } }));
  assert.equal(await first, 'replaced');
});

test('nothing found, no more searches, a key that does not work', async () => {
  reset();
  const none = start({}, 'KEY');
  world.names = () => [{ recording_name: 'Heart of Gold', artist_credit_name: 'Neil Young' }];
  const [found] = await none.finder.search('heart of gold');
  await assert.rejects(none.finder.play(found), { code: 'song-nowhere' });
  assert.deepEqual((await none.finder.search('heart of gold')).map(s => s.artist), [''], 'never shown again; only the words themselves');

  const spent = start({}, 'KEY');
  world.fail['www.googleapis.com'] = { status: 403, body: { error: { errors: [{ reason: 'quotaExceeded' }] } } };
  await assert.rejects(spent.finder.play(song()), { code: 'youtube-spent' });
  assert.deepEqual(spent.finder.state, { all: false });
  assert.deepEqual(await spent.finder.search('heart of gold'), [], 'a song that could not be played now is not shown');
  assert.equal(createDesk().can, false, 'also not after a reload');

  const bad = start({}, 'KEY');
  world.fail['www.googleapis.com'] = { status: 400, body: { error: { errors: [{ reason: 'badRequest' }] } } };
  await assert.rejects(bad.finder.play(song()), { code: 'youtube-key' });
  assert.deepEqual(bad.finder.state, { all: false });
});

// ---- the key stays where it is -----------------------------------------------------------------------------------

// A hub with two guests, wired like host.js and sat.js do it. The key is in one of the three browsers.
function wire(where) {
  const wires = [], nodes = {}, key = 'AIza-the-secret';
  const make = (name, send, onchange) => { saved.clear(); theKey.set(name === where ? key : ''); const f = createFinding({ send: (id, m) => { wires.push(JSON.stringify(m)); setTimeout(() => send(id, JSON.parse(JSON.stringify(m)))); }, onchange }); f.here; return f; };
  nodes.hub = make('hub', (id, m) => (m.t === 'find' ? nodes[id].asked('hub', m) : nodes[id].answered('hub', m)), () => {});
  for (const g of ['anna', 'ben']) nodes[g] = make(g, (_, m) => (m.t === 'find' ? nodes.hub.asked(g, m, true) : nodes.hub.answered(g, m)), () => {});
  theKey.set(key); // whoever has it reads it when it is needed
  for (const g of ['anna', 'ben']) if (g === where) nodes.hub.holds(g, true);
  for (const g of ['anna', 'ben']) nodes[g].holds('hub', nodes.hub.can);
  return { ...nodes, wires, key };
}

test('a guest asks, the browser with the key answers, the key does not travel', async () => {
  reset();
  world.search = () => [['hearttopic1', 'Heart of Gold', 'Neil Young - Topic']];
  const { anna, hub, wires, key } = wire('hub');
  assert.ok(hub.can);
  const asks = { title: 'Heart of Gold', artist: 'Neil Young', ms: 187_000 };
  // In this test all share one storage, so the guest is made to ask by the message itself.
  await hub.asked('anna', { t: 'find', n: 7, ...asks }, true);
  assert.deepEqual(JSON.parse(wires.at(-1)), { t: 'found', n: 7, ids: ['hearttopic1'] });
  assert.ok(!wires.some(w => w.includes(key)));
  anna.close(); hub.close();
});

test('nobody can use up the searches, and nonsense is not answered', async () => {
  reset();
  world.search = q => [['hearttopic1', q, 'Neil Young - Topic']];
  const { hub, anna, ben, wires } = wire('hub');
  for (let n = 1; n <= 10; n++) await hub.asked('anna', { t: 'find', n, title: 'Song ' + n, artist: 'Neil Young' }, true);
  assert.equal(asked.search.length, 6);
  assert.equal(JSON.parse(wires.at(-1)).code, 'too-many');
  await hub.asked('ben', { t: 'find', n: 1, title: 'Song 99', artist: 'Neil Young' }, true);
  assert.equal(asked.search.length, 7, 'the others are not punished for it');
  const before = wires.length;
  for (const m of [{ n: 'x', title: 'a' }, { n: 1 }, { n: 1, title: {} }, { n: 1, title: '   ' }]) await hub.asked('ben', { t: 'find', ...m }, true);
  assert.equal(wires.length, before);
  for (const f of [hub, anna, ben]) f.close();
});

test('the key is on another computer; it leaves in the middle of a question', async () => {
  reset();
  saved.clear();
  const sent = [];
  const hub = createFinding({ send: (id, m) => sent.push([id, m]), onchange() {} });
  await assert.rejects(hub.find({ title: 'a', artist: 'b' }), { code: 'no-key' });
  hub.holds('ben', true);
  hub.asked('anna', { t: 'find', n: 3, title: 'Heart of Gold', artist: 'Neil Young' }, true);
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(sent, [['ben', { t: 'find', n: 1, title: 'Heart of Gold', artist: 'Neil Young', ms: 0 }]]);
  hub.answered('anna', { n: 1, ids: ['notyoursay0'] }); // only whoever was asked may answer
  hub.answered('ben', { n: 1, ids: ['hearttopic1', 'too long to be one', 5] });
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(sent.at(-1), ['anna', { t: 'found', n: 3, ids: ['hearttopic1'] }]);
  hub.asked('ben', { t: 'find', n: 1, title: 'x' }, true); // never back to the one who asks
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(sent.at(-1), ['ben', { t: 'found', n: 1, code: 'no-key' }]);
  const open = hub.find({ title: 'a', artist: 'b' });
  hub.holds('ben', false);
  await assert.rejects(open, { code: 'not-heard' });
  hub.close();
});

// ---- a room whose keeper searches Spotify, SoundCloud and YouTube -------------------------------------------------------

const S = (id, title, artist, s = 0) => ({ id, title, artist, ms: s * 1000, cover: '' });
const [A, B] = ['5GpfyJrKHJI36jDKtQiyGN', '612bl0KHzyyxEhPzuMqM6e'], SC = 'https://soundcloud.com/the-stranglers/golden-brown';
const FOUND = {
  spotify: [S(A, 'Golden Brown', 'The Stranglers', 206), S(B, 'Golden Brown - Slowed Down Version', 'The Stranglers', 248), S('2AX5E86cn9n2dgioZEjirI', 'Golden Brown', 'The Stranglers', 206)],
  soundcloud: [S('https://soundcloud.com/x/golden-brown-edit', 'Golden Brown (Somebody Edit)', 'The Stranglers'), S(SC, 'Golden Brown', 'The Stranglers')],
  youtube: [S('7KIHvuMl4Kk', 'The Stranglers - Golden Brown', 'stranglersofficial', 207), S('GmxkNB-QihI', 'Golden Brown - The Stranglers (slowed + reverb)', 'etherealnightcore', 259), S('ji1TIBybjp4', 'The Stranglers - Golden Brown (Official Lyric Video)', 'Classic Rockers', 211)],
};

test('three lists become one: a song once, with every place it is to be had', () => {
  const all = combine(FOUND, 'golden brown');
  assert.equal(all[0].title, 'Golden Brown');
  assert.deepEqual(all[0].links, { spotify: A, soundcloud: SC, youtube: ['7KIHvuMl4Kk', 'ji1TIBybjp4'] });
  assert.deepEqual(all[0].sources, ['spotify', 'soundcloud', 'youtube']);
  assert.equal(all.filter(s => s.title === 'Golden Brown').length, 1);
  assert.ok(all.some(s => /Edit/.test(s.title) && s.sources.join() === 'soundcloud'), 'another version is another song');
  // Spotify has nothing with these words: what the others have comes first.
  const only = combine({ spotify: [S(A, 'Golden Brown', 'The Stranglers', 206)], soundcloud: [S('https://soundcloud.com/forss/flickermood', 'Flickermood', 'Forss')], youtube: [S('1idKkQnE_rY', 'Flickermood', 'Forss - Topic', 214)] }, 'flickermood');
  assert.deepEqual([only[0].title, only[0].artist, only[0].sources.join()], ['Flickermood', 'Forss', 'soundcloud,youtube']);
  // A slip of the pen: Spotify understands it, so it is shown.
  assert.equal(combine({ spotify: [S(A, 'Blinding Lights', 'The Weeknd', 200)] }, 'blindig lihgts')[0].title, 'Blinding Lights');
});

test('Home finds it, and it plays from the first place that has it, or from the one that was pressed', async () => {
  reset();
  const { finder, session } = (() => { const session = room({ plays: link => (/spotify/.test(link) && session.busy ? 'link-failed' : 'playing') }); return { session, finder: createFinder({ session }) }; })();
  session.set({ offers: { search: 'Spotify, SoundCloud, YouTube' } });
  const words = [];
  session.askHome = async text => { words.push(text); return FOUND; };
  const [song] = await finder.search('golden brown');
  assert.deepEqual([song.title, song.sources.join(), song.alone], ['Golden Brown', 'spotify,soundcloud,youtube', false]);
  await finder.search('golden brown');
  assert.deepEqual(words, ['golden brown'], 'asked once');
  assert.equal(asked.wikidata.length, 0, 'nobody else is asked');
  assert.deepEqual(await finder.play(song), { source: 'spotify', link: `https://open.spotify.com/track/${A}` });
  assert.deepEqual(await finder.play(song, 'soundcloud'), { source: 'soundcloud', link: SC });
  assert.equal((await finder.play(song, 'youtube')).link, 'https://www.youtube.com/watch?v=7KIHvuMl4Kk');
  session.busy = true;
  assert.equal((await finder.play(song)).source, 'soundcloud', 'Spotify does not start: the next one');
  // Only a piece of it on SoundCloud: YouTube has all of it. Unless somebody wants it from there.
  session.set({ playing: { controls: { preview: true } } });
  assert.equal((await finder.play(song)).source, 'youtube');
  assert.equal((await finder.play(song, 'soundcloud')).source, 'soundcloud');
  session.set({ playing: null });
  // It does not answer: the search every room has.
  session.askHome = async () => { throw Object.assign(new Error('no'), { code: 'not-heard' }); };
  world.wikidata = () => [wd('Q1', 'Queen of Hearts', 'Somebody', 'aaaaaaaaaaa')];
  assert.equal((await finder.search('queen of hearts'))[0].title, 'Queen of Hearts');
});

test('what comes from another device is looked at before it is shown', async () => {
  const found = clean({ spotify: [S('no', 'x', 'y'), { ...S(A, ' Golden\n Brown ', 'The Stranglers', 206), cover: 'javascript:alert(1)' }], soundcloud: [S('https://evil.example/a/b', 'x', 'y'), S(SC, 'Golden Brown', 7)], youtube: 'nonsense' });
  assert.deepEqual(found, { spotify: [S(A, 'Golden Brown', 'The Stranglers', 206)], soundcloud: [S(SC, 'Golden Brown', '')], youtube: [] });
  const sent = [], asking = createAsking(m => sent.push(m));
  const one = asking.ask({ search: 'a' }), two = asking.ask({ play: 'track/x' }), late = asking.ask({ search: 'b' }, 20), closed = asking.ask({ search: 'c' });
  asking.answered({ n: 2, code: 'link-failed' });
  asking.answered({ n: 1, found: FOUND });
  asking.answered({ n: 77, found: FOUND });
  assert.equal((await one).spotify.length, 3);
  await assert.rejects(two, { code: 'link-failed' });
  await assert.rejects(late, { code: 'not-heard' });
  asking.close();
  await assert.rejects(closed, { code: 'not-heard' });
  const may = createBudget({ burst: 3, everyMs: 1e6 });
  assert.deepEqual([1, 2, 3, 4].map(() => may('mia')), [true, true, true, false]);
  assert.equal(may('jonas'), true, 'only the one that asks without end');
  assert.equal(spotifyPath(`https://open.spotify.com/intl-de/track/${A}?si=1`), `track/${A}`);
  assert.equal(spotifyPath(`spotify:playlist:${A}`), `playlist/${A}`);
  assert.equal(spotifyPath(`https://open.spotify.com.evil.example/track/${A}`), '');
});
