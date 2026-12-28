// Search a song, tap it, it plays, on any device and without anybody logging in.
//
//   const finder = createFinder({ session })
//   await finder.search(text) → [{ id, title, artist, cover, ms, sources, alone }]     best first, the same song only once
//        sources   where it would come from, best first: 'audius' | 'youtube'
//        alone     true: any device plays it by itself. Else a computer with its player window has to be in the room
//        Call it while somebody types: it waits for a moment of rest, and remembers. A search that was overtaken by a newer
//        one rejects with an AbortError. 'search-failed' = nobody answered.
//        In a room whose keeper can search (state.offers.search, session/asking.js) it finds everything on Spotify, SoundCloud and
//        YouTube, and sources are 'spotify' | 'soundcloud' | 'youtube'
//   await finder.play(result, source?) → { source, link }     call it straight from the tap. source = only from there. Goes on to the next video or source by
//        itself when one does not play. Rejects with a code: 'replaced' (another song was tapped), 'song-nowhere', or what
//        the session says ('nobody', 'stage-closed', 'needs-tap', …)
//   finder.state → { all }     true: nearly every song can be found, because a device in the room can search YouTube
//
// Needs of the session: state.finds and findVideo(song), see js/session/finding.js. Without them only songs are shown that are
// known to play: well-known ones, whose video is in Wikidata, and Audius. With them nearly every song is shown, and YouTube is
// asked for the video at the moment it is tapped, once per song and month.
//
// Spotify is not in here, only behind a room whose keeper stands in front of its own page: its rules forbid an app that plays to several listeners or beside other services
// (developer.spotify.com/policy, section III).
import { about } from '../stage/about.js';
import { songKey } from './desk.js';
import { combine, fits, merge, plain } from './match.js';
import { audius, fail, listenbrainz, wikidata } from './sources.js';

const REST_MS = 220;             // no new letter for so long, and it is worth asking
const HOME_REST_MS = 380;        // Home opens three pages for each question
const LATE_MS = 900;             // how long the slower sources may take once the first one has found something
const MOST = 12;                 // results
const TRIES = 3;                 // videos of one song
const ANSWER_MS = 8000;          // the room says at once where a link went
const PIECE_MS = 900;            // after so long a player has said whether it has the whole song
const PLAYS_MS = 130_000;        // somebody may have to walk to the computer and press Play

// It is about this link, so another one may do. Everything else is about the device or the room.
const LINKS_FAULT = /^link-/;

const wait = ms => new Promise(done => setTimeout(done, ms));

export function createFinder({ session }) {
  const answers = new Map();     // text → results, for as long as the page is open
  const seen = new Map();        // songs shown before: while a word is typed only half, they are still right
  const checked = new Map();     // video → does it play outside of YouTube?
  const nowhere = new Set();     // songs nobody has: not shown again
  let searches = null;           // of the search that runs: AbortController
  let turn = 0;                  // of play()

  const mayAsk = () => !!session.state.finds;
  const hasHome = () => !!session.state.offers?.search && !!session.askHome;

  // ---- search --------------------------------------------------------------------------------------------------

  async function search(text) {
    text = String(text || '').replace(/\s+/g, ' ').trim();
    searches?.abort();
    const mine = searches = new AbortController(), { signal } = mine;
    const isHome = hasHome(), id = `${isHome ? 'home' : mayAsk()}|${plain(text)}`;
    if (!plain(text)) return [];
    if (answers.has(id)) return answers.get(id);
    await wait(isHome ? HOME_REST_MS : REST_MS);
    signal.throwIfAborted();
    if (isHome && plain(text).length > 1) {
      const found = await session.askHome(text).catch(() => null);
      signal.throwIfAborted();
      const songs = found ? combine(found, text).slice(0, MOST).map(s => ({ id: songKey(s), alone: false, ...s })) : [];
      if (songs.length) { answers.set(id, songs); return songs; }
    } // it does not answer or knows nothing: then as everywhere else

    const asked = [known(text, signal), audius(text, { signal }), ...(mayAsk() ? [listenbrainz(text, { signal })] : [])];
    const lists = await gather(asked, signal);
    signal.throwIfAborted();

    const [videos, free, others] = lists.map(l => l || []);
    const before = [...seen.values()].filter(s => fits(s, text));
    const all = merge(text, videos, before, free.filter(s => fits(s, text)), (others || []).filter(s => fits(s, text)).slice(0, MOST));
    const right = all.filter(s => fits(s, text)); // a song may be known under another name, too: "99 Red Balloons"
    let list = (right.length ? right : all).filter(s => !nowhere.has(songKey(s))).slice(0, MOST);
    list = (await Promise.all(list.map(s => playable(s, signal)))).filter(Boolean);
    signal.throwIfAborted();
    // "Nothing found" is only true when the one that knows most has answered.
    if (!list.length && lists[0] === null) throw fail('search-failed', 'The search does not answer right now.');
    // Nobody knows the name. YouTube may still know the song.
    if (!list.length && mayAsk()) list = [{ title: text, artist: '', cover: '', ms: 0, links: { youtube: [] }, sources: ['youtube'] }];

    const results = list.map(s => ({ id: songKey(s), alone: !!s.links.audius, ...s }));
    for (const s of results) if (s.artist) seen.set(s.id, s);
    if (!lists.includes(null)) answers.set(id, results); // somebody who did not answer may do so next time
    return results;
  }

  // "dancing qu": Wikidata knows only whole words, so it is asked without the last one, and that is compared here.
  async function known(text, signal) {
    const found = await wikidata(text, { signal });
    const cut = text.replace(/\s*\S+$/, '');
    if (found.some(s => fits(s, text)) || plain(cut).length < 3) return found;
    return [...found, ...(await wikidata(cut, { signal })).filter(s => fits(s, text))];
  }

  // Waits for all of them, but not long for the last ones once there is something to show. null = no answer.
  async function gather(asked, signal) {
    const lists = asked.map(() => null);
    let hurry;
    const some = new Promise(done => { hurry = done; });
    const each = asked.map((p, i) => p.then(list => {
      lists[i] = list;
      if (i === 0 && list.length) setTimeout(hurry, LATE_MS);
    }, () => {}));
    signal.addEventListener('abort', () => hurry(), { once: true });
    await Promise.race([Promise.all(each), some]);
    return [...lists];
  }

  // Takes out videos that YouTube does not let anybody else show, and songs that have no other way.
  async function playable(song, signal) {
    if (!song.links.youtube?.length) return song.links.audius || (song.links.youtube && mayAsk()) ? song : null;
    const fine = await Promise.all(song.links.youtube.slice(0, TRIES).map(id => isOpen(id, signal)));
    const videos = song.links.youtube.filter((_, i) => fine[i]);
    if (videos.length) return { ...song, links: { ...song.links, youtube: videos } };
    if (!song.links.audius && !mayAsk()) return null;
    return { ...song, links: { ...song.links, youtube: mayAsk() ? [] : undefined }, sources: song.sources.filter(s => s !== 'youtube' || mayAsk()) };
  }
  function isOpen(id, signal) {
    if (!checked.has(id)) {
      checked.set(id, about({ service: 'youtube', kind: 'video', id, url: `https://www.youtube.com/watch?v=${id}` }).then(() => true, () => false));
    }
    return Promise.race([checked.get(id), new Promise(done => signal.addEventListener('abort', () => done(false), { once: true }))]);
  }

  // ---- play ----------------------------------------------------------------------------------------------------

  async function play(song, only = '') {
    const mine = ++turn, name = [song.title, song.artist].filter(Boolean).join(', ');
    const go = () => { if (mine !== turn) throw fail('replaced', 'Another song was put on.'); };

    // Up to here nothing is waited for: on a phone the tap allows the sound only at once.
    if (song.links.audius && (!only || only === 'audius')) {
      if (await session.chooseSource('link', { link: song.links.audius, title: name })) return { source: 'audius', link: song.links.audius };
      go();
      const { error } = session.state;
      if (error && !LINKS_FAULT.test(error.code)) throw fail(error.code, error.message);
      overcome();
    }
    for (const [source, link] of [['spotify', song.links.spotify && `https://open.spotify.com/track/${song.links.spotify}`], ['soundcloud', song.links.soundcloud]]) {
      if (!link || (only && only !== source)) continue;
      const { ok, code, message } = await put(link, name);
      go();
      if (ok && !(source === 'soundcloud' && !only && song.links.youtube?.length && await isPiece())) return { source, link };
      go();
      if (code && !LINKS_FAULT.test(code)) throw fail(code, message || 'It did not start.');
      overcome();
    }
    if (only && only !== 'youtube') throw fail('link-failed', 'It does not start from there.');
    const tried = new Set();
    let wasSlow = false;
    // First what is known, then what YouTube finds. Not all songs have to be searched for, and not all videos play.
    for (const more of [async () => song.links.youtube || [], () => look(song)]) {
      const ids = (await more()).filter(id => !tried.has(id)).slice(0, TRIES);
      go();
      for (const id of ids) {
        tried.add(id);
        const link = `https://www.youtube.com/watch?v=${id}`;
        if (!await isOpen(id, new AbortController().signal)) continue;
        go();
        const { ok, code, message } = await put(link, name);
        go();
        if (ok) return { source: 'youtube', link };
        if (code && !LINKS_FAULT.test(code)) throw fail(code, message || 'It did not start.');
        wasSlow ||= code === 'link-failed'; // the next time it may work
        if (song.links.spotify || song.links.soundcloud) checked.set(id, Promise.resolve(false)); // there are others to try first
        overcome();
      }
    }
    if (mayAsk() && !wasSlow) { nowhere.add(song.id); answers.clear(); } // it was looked for everywhere
    throw fail('song-nowhere', 'Nobody lets other pages play this song. Another version may do.');
  }

  // SoundCloud gives only 30 seconds of some songs, and tells so only once they play.
  async function isPiece() {
    for (const from = Date.now(); Date.now() - from < PIECE_MS; await wait(50)) if (session.state.playing?.controls?.preview) return true;
    return false;
  }

  const NO = {
    'youtube-spent': 'YouTube answers no more searches today. Songs that were found before still play, and pasted links.',
    'youtube-key': 'YouTube does not take the key of this room.',
    'too-many': 'That were many songs in a short time. Try again in a minute.',
  };
  async function look(song) {
    if (!mayAsk()) return [];
    try {
      return await session.findVideo({ title: song.title, artist: song.artist, ms: song.ms });
    } catch (e) {
      throw fail(e.code === 'no-key' ? 'song-nowhere' : e.code || 'search-failed', NO[e.code] || 'YouTube does not answer right now.');
    }
  }

  // The session shows what went wrong with a link. We are not done yet.
  const overcome = () => { if (LINKS_FAULT.test(session.state.error?.code || '')) session.dismissError(); };

  // Puts a link on, here or on a computer in the room, and waits for what becomes of it.
  async function put(link, title) {
    const { can, devices, wish: old } = session.state;
    const isHere = can.stage && !devices.some(d => d.stage === 'open' && !['away', 'waiting'].includes(d.state));
    if (isHere) {
      await session.wish(link, title);
      const { source, error } = session.state;
      return error ? { ok: false, ...error } : { ok: source?.kind === 'stage', code: source ? '' : 'replaced' };
    }
    let stop = () => {}, timer = 0;
    const outcome = new Promise(done => {
      const patience = ms => { clearTimeout(timer); timer = setTimeout(() => done({ ok: false, code: 'not-heard', message: 'The computer in the room does not answer.' }), ms); };
      patience(ANSWER_MS);
      let last = old;
      const look = ({ wish }) => {
        if (wish === last) return;
        last = wish;
        if (wish?.link !== link) { if (wish) done({ ok: false, code: 'replaced' }); return; }
        if (wish.state === 'playing') done({ ok: true });
        else if (wish.state === 'failed') done({ ok: false, code: 'link-failed' });
        else if (wish.state === 'nobody') done({ ok: false, code: 'nobody', message: 'Songs play through a computer in the room.' });
        else patience(PLAYS_MS);
      };
      stop = session.subscribe(look);
    });
    try {
      await session.wish(link, title);
      return await outcome;
    } finally { stop(); clearTimeout(timer); }
  }

  return {
    search, play,
    get state() { return { all: mayAsk() }; },
  };
}
