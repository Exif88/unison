// Things every device can play by itself: radio stations, and music its makers have given away.
//
//   STATIONS                             a few good ones to begin with: { name, about, url }
//   await searchStations(text, { signal, limit })   → [{ name, about, url }]     Radio Browser: free, no key, public data
//   await searchMusic(text, { signal, limit })      → [{ name, about, url, licence, page }]     Internet Archive, netlabels
//
// `url` goes to createLinkSource({ link: url, title: name }). Every station found has been asked first: it answers right
// now, sends something we can take apart, and allows other pages. What does not is left out, so nobody taps on silence.
// Both reject with code 'search-failed' when the service cannot be reached. An empty list means nothing was found.
const fail = () => Object.assign(new Error('The search does not answer right now.'), { code: 'search-failed' });

// Checked on 27 December 2026 with dev/webkit/stations.mjs, in Chrome and in WebKit. Broadcasters' own addresses.
export const STATIONS = [
  { name: 'Radio Swiss Jazz', about: 'Jazz, soul, blues', url: 'https://stream.srg-ssr.ch/srgssr/rsj/aac/192' },
  { name: 'Radio Swiss Pop', about: 'Pop, no talk', url: 'https://stream.srg-ssr.ch/srgssr/rsp/aac/192' },
  { name: 'Radio Swiss Classic', about: 'Classical', url: 'https://stream.srg-ssr.ch/srgssr/rsc_de/aac/192' },
  { name: 'FIP', about: 'Everything, well mixed', url: 'https://icecast.radiofrance.fr/fip-midfi.mp3' },
  { name: 'FIP Groove', about: 'Funk, soul, hip hop', url: 'https://icecast.radiofrance.fr/fipgroove-midfi.mp3' },
  { name: 'FIP Electro', about: 'Electronic', url: 'https://icecast.radiofrance.fr/fipelectro-midfi.mp3' },
  { name: 'FM4', about: 'Alternative, Vienna', url: 'https://orf-live.ors-shoutcast.at/fm4-q2a' },
  { name: 'KEXP', about: 'Indie, Seattle', url: 'https://kexp.streamguys1.com/kexp160.aac' },
  { name: '1LIVE', about: 'Pop, Cologne', url: 'https://wdr-1live-live.icecastssl.wdr.de/wdr/1live/live/mp3/128/stream.mp3' },
  { name: 'BR-Klassik', about: 'Classical, Munich', url: 'https://dispatcher.rndfnk.com/br/brklassik/live/mp3/high' },
];

// ---- stations ------------------------------------------------------------------------------------------------------

const MIRRORS = ['de1', 'de2', 'fi1', 'all'].map(n => `https://${n}.api.radio-browser.info`); // run by volunteers: one may be off
const ANSWER_MS = 6000;
const PROBE_MS = 4000;
const AT_ONCE = 8;

async function json(url, signal) {
  const res = await fetch(url, { signal: within(ANSWER_MS, signal), referrerPolicy: 'no-referrer', credentials: 'omit' });
  if (!res.ok) throw new Error('status ' + res.status);
  return res.json();
}
const within = (ms, signal) => AbortSignal.any ? AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]) : signal;

export async function searchStations(text, { signal, limit = 12 } = {}) {
  const query = new URLSearchParams({ name: text.trim(), is_https: 'true', hidebroken: 'true', order: 'clickcount', reverse: 'true', limit: '60' });
  const tagged = new URLSearchParams(query);
  tagged.delete('name');
  tagged.set('tag', text.trim().toLowerCase());
  let rows = null;
  for (const mirror of MIRRORS) {
    try {
      // "Jazz" is in names and a kind of music: names first, then the kind.
      const both = await Promise.all([json(`${mirror}/json/stations/search?${query}`, signal), json(`${mirror}/json/stations/search?${tagged}`, signal)]);
      rows = both.flat();
      break;
    } catch (e) { if (signal?.aborted) throw e; }
  }
  if (!rows) throw fail();
  return firstThatWork(candidates(rows), limit, signal);
}

// SomaFM would work, but its terms (4 September 2026) allow no other website or app to play it, free ones included.
const FORBIDDEN = /(^|\.)somafm\.com$/;

// What we can take apart (see link-source.js), each address and each name once.
export function candidates(rows) {
  const seen = new Set(), out = [];
  for (const r of rows) {
    const url = r.url_resolved || r.url || '', name = (r.name || '').replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}]+/u, '').trim().slice(0, 60);
    if (r.hls || !/^(MP3|AAC\+?)$/.test(r.codec) || !url.startsWith('https:') || !name) continue;
    if (!URL.canParse(url) || FORBIDDEN.test(new URL(url).hostname)) continue;
    const plain = url.split('?')[0], same = name.toLowerCase();
    if (seen.has(plain) || seen.has(same)) continue;
    seen.add(plain).add(same);
    const kinds = (r.tags || '').split(',').map(t => t.trim()).filter(Boolean).slice(0, 2).join(', ');
    out.push({ name, about: [kinds, r.country?.replace(/^The /, '')].filter(Boolean).join(' · '), url });
  }
  return out;
}

// Asks several at once and keeps their order: the most popular ones that work.
async function firstThatWork(list, limit, signal) {
  const works = [];
  for (let i = 0; i < list.length && works.length < limit; i += AT_ONCE) {
    const some = list.slice(i, i + AT_ONCE);
    const answers = await Promise.all(some.map(s => isOpen(s.url, signal)));
    signal?.throwIfAborted?.();
    works.push(...some.filter((_, k) => answers[k]));
  }
  return works.slice(0, limit);
}

// Its first bytes, no more. fetch() fails when the server does not allow other pages: exactly what we want to know.
async function isOpen(url, signal) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), PROBE_MS);
  const end = () => stop.abort();
  signal?.addEventListener('abort', end, { once: true });
  try {
    const res = await fetch(url, { signal: stop.signal, referrerPolicy: 'no-referrer', credentials: 'omit', cache: 'no-store' });
    if (!res.ok || !/audio\/(mpeg|mp3|aac|aacp|x-aac)/i.test(res.headers.get('content-type') || '')) return false;
    const { value } = await res.body.getReader().read();
    return value?.length > 0;
  } catch { return false; } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', end);
    stop.abort();
  }
}

// ---- free music ----------------------------------------------------------------------------------------------------
// Only the archive's netlabel collection, and only what carries a Creative Commons licence there. The rest of the archive
// holds uploads whose "public domain" nobody has checked. The licences ask for the maker's name: `about` has it, show it.

const ARCHIVE = 'https://archive.org';

export async function searchMusic(text, { signal, limit = 12 } = {}) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  if (!words.length) return [];
  const q = `collection:netlabels AND mediatype:audio AND licenseurl:*creativecommons.org* AND (${words.join(' AND ')})`;
  const query = new URLSearchParams({ q, rows: String(Math.ceil(limit / 2) + 4), output: 'json' });
  for (const f of ['identifier', 'title', 'creator', 'licenseurl']) query.append('fl[]', f);
  query.append('sort[]', 'downloads desc');
  let albums;
  try { albums = (await json(`${ARCHIVE}/advancedsearch.php?${query}`, signal)).response.docs; } catch (e) {
    if (signal?.aborted) throw e;
    throw fail();
  }
  const found = await Promise.all(albums.map(a => json(`${ARCHIVE}/metadata/${a.identifier}`, signal).then(m => songsOf(a, m), () => [])));
  signal?.throwIfAborted?.();
  // A few of each album, so that one with forty songs does not fill the list.
  return found.flatMap(songs => songs.slice(0, 3)).slice(0, limit);
}

export function songsOf(album, { files = [] }) {
  const one = v => (Array.isArray(v) ? v[0] : v) || '';
  return files.filter(f => /\.mp3$/i.test(f.name) && !/_(64kb|vbr_sample|sample)\.mp3$/i.test(f.name)).map(f => ({
    name: one(f.title) || f.name.split('/').pop().replace(/\.mp3$/i, ''),
    about: [one(f.artist) || one(f.creator) || one(album.creator), one(album.title)].filter(Boolean).join(' · '),
    url: `${ARCHIVE}/download/${album.identifier}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
    licence: licenceName(one(album.licenseurl)), page: `${ARCHIVE}/details/${album.identifier}`,
  }));
}

export function licenceName(url) {
  const m = /creativecommons\.org\/(licenses|publicdomain)\/([a-z-]+)/i.exec(url || '');
  if (!m) return '';
  return m[1] === 'publicdomain' ? (m[2] === 'zero' ? 'CC0' : 'Public domain') : 'CC ' + m[2].toUpperCase();
}
