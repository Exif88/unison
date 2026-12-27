// Where songs are looked up. All of these may be asked by any page, and none wants an account.
//
//   Wikidata      open data (CC0): well-known songs with their video on YouTube. Best known first
//   Audius        whole songs, free to stream for any player (Audius Open Music License)
//   ListenBrainz  open data: the names of nearly all songs, without a way to play them. Only useful with a YouTube key
//   YouTube       the search of the YouTube Data API. Needs a key, and one key has 100 searches a day: only for a song that
//                 somebody really wants to hear, never while typing
import { pickVideos, plain } from './match.js';

const APP = 'unison';

export const fail = (code, message, more) => Object.assign(new Error(message), { code, ...more });

async function get(url, { signal, ms = 5000, ...options } = {}) {
  const both = new AbortController(), stop = () => both.abort(); // AbortSignal.any() is not on older iPhones
  const timer = setTimeout(stop, ms);
  signal?.addEventListener('abort', stop);
  try {
    const answer = await fetch(url, { credentials: 'omit', ...options, signal: both.signal });
    if (!answer.ok) throw Object.assign(new Error(`${new URL(url).hostname} says ${answer.status}`), { status: answer.status, body: await answer.json().catch(() => null) });
    return await answer.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

// ---- Wikidata ------------------------------------------------------------------------------------------------------

const WD_LIMIT = 30;
const LANGUAGES = ['en', 'mul', 'de', 'fr', 'es', 'it', 'pt'];
// Films, series, games and albums have trailers there too.
const NO_SONG = new Set(['Q11424', 'Q24862', 'Q202866', 'Q5398426', 'Q7889', 'Q482994', 'Q208569', 'Q506240', 'Q24856', 'Q24869']);
const artists = new Map(); // Q15862 → Queen, for as long as the page is open
let restUntil = 0;

async function askWikidata(q, signal) {
  if (Date.now() < restUntil) throw new Error('Wikidata asked for a pause.');
  try {
    return await get('https://www.wikidata.org/w/api.php?' + new URLSearchParams({ format: 'json', formatversion: 2, origin: '*', ...q }), { signal });
  } catch (e) {
    if (e.status === 429 || e.status === 503) restUntil = Date.now() + 20_000;
    throw e;
  }
}

// Not through its query service: that one takes anything between half a second and ten.
export async function wikidata(text, { signal } = {}) {
  // What the search there takes for its own signs.
  const clean = text.replace(/["\\/:*?~|!(){}[\]<>^+-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const { query } = await askWikidata({
    action: 'query', generator: 'search', gsrsearch: `${clean} haswbstatement:P1651 haswbstatement:P175`, gsrlimit: WD_LIMIT,
    prop: 'cirrusdoc', cdincludes: [...LANGUAGES.map(l => 'labels.' + l), 'statement_keywords', 'sitelink_count'].join('|'),
  }, signal);
  const songs = (query?.pages || []).map(page => {
    const { labels = {}, statement_keywords: facts = [], sitelink_count: known = 0 } = page.cirrusdoc?.[0]?.source || {};
    const all = property => [...new Set(facts.filter(f => f.startsWith(property + '=')).map(f => f.slice(property.length + 1).split('[')[0]))];
    const videos = all('P1651').filter(id => /^[\w-]{11}$/.test(id));
    const seconds = +facts.find(f => f.startsWith(`P1651=${videos[0]}[P2047=`))?.split('P2047=')[1].slice(0, -1);
    return {
      title: LANGUAGES.map(l => labels[l]?.[0]).find(Boolean), by: all('P175').slice(0, 3), types: all('P31'), videos, known, ms: seconds > 30 ? seconds * 1000 : 0,
    };
  }).filter(s => s.title && s.videos.length && !s.types.some(t => NO_SONG.has(t))).sort((a, b) => b.known - a.known);

  const unknown = [...new Set(songs.flatMap(s => s.by))].filter(q => !artists.has(q)).slice(0, 50);
  if (unknown.length) {
    const { entities = {} } = await askWikidata({ action: 'wbgetentities', ids: unknown.join('|'), props: 'labels', languages: LANGUAGES.join('|') }, signal);
    for (const [q, { labels = {} }] of Object.entries(entities)) artists.set(q, LANGUAGES.map(l => labels[l]?.value).find(Boolean) || '');
  }
  return songs.map(({ title, by, ms, videos }) => ({
    title, artist: by.map(q => artists.get(q)).filter(Boolean).join(', '), ms, cover: thumbnail(videos[0]), links: { youtube: videos },
  })).filter(s => s.artist);
}

export const thumbnail = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

// ---- Audius --------------------------------------------------------------------------------------------------------

// Many write their own name in front of the title.
const withoutArtist = (title, name) => (plain(title).startsWith(plain(name) + ' ') && /^[^-–]+\s[-–]\s+(.+)$/.exec(title)?.[1]) || title;

export async function audius(text, { signal } = {}) {
  const { data } = await get(`https://api.audius.co/v1/tracks/search?app_name=${APP}&limit=20&query=${encodeURIComponent(text)}`, { signal, ms: 3000 });
  // Only artists Audius has checked: others put up songs that are not theirs.
  return (data || []).filter(t => t.user?.is_verified && t.is_streamable !== false && !t.is_stream_gated && t.access?.stream !== false).map(t => ({
    title: withoutArtist(t.title, t.user.name), artist: t.user.name.trim(), ms: t.duration * 1000, cover: t.artwork?.['150x150'] || '', plays: t.play_count || 0,
    links: { audius: `https://api.audius.co/v1/tracks/${t.id}/stream?app_name=${APP}` },
  }));
}

// ---- ListenBrainz --------------------------------------------------------------------------------------------------

// Its search puts covers next to the original, so the number of people who listen decides.
export async function listenbrainz(text, { signal } = {}) {
  const found = await get('https://labs.api.listenbrainz.org/recording-search/json?query=' + encodeURIComponent(text), { signal, ms: 2500 });
  if (!found.length) return [];
  const counts = await get('https://api.listenbrainz.org/1/popularity/recording', {
    signal, ms: 2000, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recording_mbids: found.map(r => r.recording_mbid) }),
  }).catch(() => []);
  const heard = new Map(counts.map(c => [c.recording_mbid, c.total_listen_count || 0]));
  return found.map(r => ({
    title: r.recording_name, artist: r.artist_credit_name, ms: 0, plays: heard.get(r.recording_mbid) || 0,
    cover: r.release_mbid ? `https://coverartarchive.org/release/${r.release_mbid}/front-250` : '', links: { youtube: [] }, // still to be found
  })).sort((a, b) => b.plays - a.plays);
}

// ---- YouTube -------------------------------------------------------------------------------------------------------

const YT = 'https://www.googleapis.com/youtube/v3/';
const entities = { amp: '&', quot: '"', '#39': '\'', lt: '<', gt: '>' };
const decode = s => String(s || '').replace(/&(amp|quot|#39|lt|gt);/g, (_, k) => entities[k]);
const length = s => { const m = /^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s || ''); return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) * 1000 : 0; };

// → ids of the videos that are this song, best first. Costs one of the 100 searches.
// Throws 'youtube-spent' (no more searches today) or 'youtube-key' (the key does not work here).
export async function youtube(song, key, { signal } = {}) {
  const ask = (what, q) => get(`${YT}${what}?${new URLSearchParams({ ...q, key })}`, { signal }).catch(e => {
    const why = e.body?.error?.errors?.[0]?.reason || '';
    if (e.status === 429 || /quota|rateLimit|dailyLimit/i.test(why)) throw fail('youtube-spent', 'YouTube answers no more searches today.');
    if (e.status === 400 || e.status === 403) throw fail('youtube-key', `YouTube does not take the key: ${why || e.status}.`);
    throw e;
  });
  const { items = [] } = await ask('search', {
    part: 'snippet', type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', maxResults: 10, q: `${song.artist} ${song.title}`.trim(),
  });
  if (!items.length) return [];
  const more = await ask('videos', { part: 'contentDetails,status', id: items.map(i => i.id.videoId).join() }).catch(() => ({ items: [] }));
  const details = new Map((more.items || []).map(v => [v.id, v]));
  return pickVideos(song, items.map(({ id: { videoId: id }, snippet }) => ({
    id, title: decode(snippet.title), channel: decode(snippet.channelTitle),
    ms: length(details.get(id)?.contentDetails?.duration), embeddable: details.get(id)?.status?.embeddable,
  })));
}
