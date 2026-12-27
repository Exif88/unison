// What did somebody paste?
//
//   parseLink(text) → null (there is no link in it), or
//   { service, name, kind, id, url, needs, at, list, index }
//     service  'youtube' | 'soundcloud' | 'spotify' | 'vimeo' | 'mixcloud' | 'sound' | 'web'
//     name     for people: "YouTube", the name of the file, or the address of the page
//     kind     'track', 'playlist', …; 'short' = only the service itself knows what is behind it (players.js asks)
//     url      cleaned: no tracking, always the same for the same song
//     needs    'stage'  one of the players in the player window (js/stage/players.js)
//              'any'    a sound file or a station: any device plays it by itself (js/audio/link-source.js)
//              'tab'    a web page nobody lets us embed: only sharing its tab works
//     at       ms into it, when the link says so; else 0
//     list, index     YouTube: the playlist around a video, and its place in it (or null)
//
// Words around the link, embed codes, wrapped links and a missing https:// are all fine.

const URLS = /(?:https?:\/\/|\b(?:[\w-]+\.)+[a-z]{2,}(?=[:/?]))[^\s<>"'`]+|\bspotify:[\w:]+/gi;

const none = { at: 0, list: null, index: null };
const stage = (service, name, kind, id, url, more) => ({ service, name, kind, id, url, needs: 'stage', ...none, ...more });

export function parseLink(text) {
  const all = (String(text ?? '').replaceAll('&amp;', '&').match(URLS) || []).map(read).filter(Boolean);
  for (const needs of ['stage', 'any', 'tab']) {
    const found = all.find(l => l.needs === needs);
    if (found) return found;
  }
  return null;
}

function read(raw) {
  if (/^spotify:/i.test(raw)) return spotify(raw.split(':').slice(1), new URLSearchParams());
  const hasScheme = /^https?:/i.test(raw);
  // What ends a sentence is not part of the address; a closing bracket only if it was opened in there.
  let clean = raw.replace(/[.,;:!?…»”’*]+$/, ''); // no "_": the name of a video may end with one
  while (/[)\]}]$/.test(clean) && !/[([{]/.test(clean)) clean = clean.slice(0, -1).replace(/[.,;:!?]+$/, '');
  let u;
  try { u = new URL(hasScheme ? clean : 'https://' + clean); } catch { return null; }
  if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null;

  const host = u.hostname.replace(/^www\./, '');
  const path = u.pathname.split('/').filter(Boolean).map(decode);
  for (const [hosts, find] of SERVICES) {
    if (hosts.test(host)) return find(path, u.searchParams, u, host) || page(u, host);
  }
  // Mail programs and search pages wrap links in their own.
  for (const key of ['q', 'u', 'url', 'continue']) {
    const inner = u.searchParams.get(key);
    const found = inner && /^https?:/i.test(inner) && read(inner);
    if (found && found.needs === 'stage') return found;
  }
  return sound(u, host) || (hasScheme ? page(u, host) : null);
}

const decode = s => { try { return decodeURIComponent(s); } catch { return s; } };

// 90, 90s, 1m30s, 1h2m3s, 1:30 → ms
function time(text) {
  if (!text) return 0;
  if (/^[\d:]+$/.test(text)) return text.split(':').reduce((s, n) => s * 60 + +n, 0) * 1000;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(text);
  return m ? ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000 : 0;
}
const inHash = u => new URLSearchParams(u.hash.slice(1)).get('t');

// ---- the services --------------------------------------------------------------------------------------------------

const SERVICES = [
  [/^((m|music|gaming)\.)?youtube(-nocookie)?\.com$|^youtu\.be$/, youtube],
  [/^((m|api|api-v2|w|on)\.)?soundcloud\.com$/, soundcloud],
  [/^((open|play)\.)?spotify\.com$/, (path, q) => spotify(path, q)],
  [/^(spotify\.link|spotify\.app\.link|spoti\.fi)$/, ([id], q, u) => id && stage('spotify', 'Spotify', 'short', id, u.origin + '/' + id)],
  [/^(player\.)?vimeo\.com$/, vimeo],
  [/^((m|player-widget)\.)?mixcloud\.com$/, mixcloud],
];

function youtube(path, q, u, host) {
  const short = host === 'youtu.be';
  let id = short ? path[0] : q.get('v');
  if (!id && ['shorts', 'live', 'embed', 'v', 'e'].includes(path[0]) && path[1] !== 'videoseries') id = path[1];
  if (!/^[\w-]{11}$/.test(id || '')) id = null;
  const wanted = short || /^(watch|playlist|embed|shorts|live|v|e)$/.test(path[0] || '');
  // Mixes (RD…) are made up for one person, "Watch later" and "Liked" belong to one: no other player gets them.
  let list = q.get('list');
  if (!wanted || !/^[\w-]{10,}$/.test(list || '') || /^RD(?!CLAK)/.test(list)) list = null;
  if (!id && !list) return null;
  const at = time(q.get('t') || q.get('start') || inHash(u));
  const url = id ? `https://www.youtube.com/watch?v=${id}${list ? '&list=' + list : ''}` : `https://www.youtube.com/playlist?list=${list}`;
  return stage('youtube', host.startsWith('music.') ? 'YouTube Music' : 'YouTube', id ? 'video' : 'playlist', id || list, url,
    { at, list, index: list && +q.get('index') > 0 ? +q.get('index') - 1 : null });
}

const SC_PAGES = /^(discover|search|you|stream|charts|upload|pages|settings|messages|notifications|people|tags|terms-of-use|jobs|imprint|feed|library|popular|download|signin|logout|mobile|go|pro|for|get)$/;
const SC_LISTS = /^(tracks|albums|sets|reposts|likes|popular-tracks|following|followers|comments|spotlight|recommended|toptracks)$/;
function soundcloud(path, q, u, host) {
  const make = (kind, id, url) => stage('soundcloud', 'SoundCloud', kind, id, url, { at: time(inHash(u)) });
  if (host === 'on.soundcloud.com') return path[0] && make('short', path[0], `https://on.soundcloud.com/${path[0]}`);
  if (host === 'w.soundcloud.com') return /soundcloud\.com/.test(q.get('url') || '') ? read(q.get('url')) : null;
  if (host.startsWith('api')) {
    const [type, id] = path;
    const secret = q.get('secret_token');
    return /^(tracks|playlists|users)$/.test(type) && id
      && make(type.slice(0, -1), id, `https://api.soundcloud.com/${type}/${id}${secret ? '?secret_token=' + secret : ''}`);
  }
  const [user, song, third, fourth] = path;
  if (!user || SC_PAGES.test(user)) return null;
  const base = `https://soundcloud.com/${user}`;
  if (!song) return make('user', user, base);
  // A private song is only found with the secret at its end.
  if (song === 'sets') return third ? make('playlist', `${user}/${third}`, `${base}/sets/${third}${secretOf(fourth)}`) : null;
  return SC_LISTS.test(song) ? null : make('track', `${user}/${song}`, `${base}/${song}${secretOf(third)}`);
}
const secretOf = part => (/^s-\w+$/.test(part || '') ? '/' + part : '');

function spotify(path, q) {
  const parts = path.filter(p => !/^(intl-\w+|embed|embed-podcast)$/.test(p));
  if (parts[0] === 'user' && parts[2] === 'playlist') parts.splice(0, 2);
  const [kind, id] = parts;
  if (!/^(track|album|playlist|artist|episode|show)$/.test(kind || '') || !/^[A-Za-z0-9]{22}$/.test(id || '')) return null;
  return stage('spotify', 'Spotify', kind, id, `https://open.spotify.com/${kind}/${id}`, { at: time(q.get('t')) });
}

function vimeo(path, q, u) {
  const i = path.findIndex(p => /^\d{5,}$/.test(p));
  // Showcases and groups have numbers too: the film is the one after "video(s)", or the last one.
  const at = path.findIndex((p, k) => /^videos?$/.test(path[k - 1] || '') && /^\d+$/.test(p));
  const place = at > 0 ? at : /^(album|showcase|groups|channels|ondemand)$/.test(path[0] || '') ? path.findIndex((p, k) => k > 1 && /^\d{5,}$/.test(p)) : i;
  if (place < 0) return null;
  const id = path[place];
  const secret = q.get('h') || (/^[0-9a-f]{8,}$/.test(path[place + 1] || '') ? path[place + 1] : '');
  return stage('vimeo', 'Vimeo', 'video', id, `https://vimeo.com/${id}${secret ? '/' + secret : ''}`, { at: time(inHash(u)) });
}

const MC_PAGES = /^(discover|genres|categories|search|live|pro|premium|developers|about|upload|dashboard|select|advertise|competitions|settings|widget|player|mixcloud-select|oembed)$/;
const MC_LISTS = /^(uploads|favorites|listens|stream|playlists|followers|following|posts|reposts|activity)$/;
function mixcloud(path, q) {
  const feed = q.get('feed');
  if (feed) path = decode(feed).replace(/^https?:\/\/[^/]+/, '').split('/').filter(Boolean);
  const [user, show] = path;
  if (!user || !show || MC_PAGES.test(user) || MC_LISTS.test(show)) return null;
  const id = `/${user}/${show}/`;
  return stage('mixcloud', 'Mixcloud', 'show', id, `https://www.mixcloud.com${encodeURI(id)}`);
}

// ---- everything else -----------------------------------------------------------------------------------------------

const FILE = /\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac|weba|mp4|m4v|webm)$/i;
const STREAM_FILE = /\.(m3u8?|pls)$/i;
const FORMAT = /(^|[-_./])(mp3|aac|aacp|ogg|opus|hls)([-_./]|\d|$)/i;
const STATION = /(^|[-_./\d])(stream|streams|streaming|icecast|shoutcast|listen)\d*([-_./]|$)/i;

function sound(u, host) {
  if (KNOWN.some(([hosts]) => hosts.test(host))) return null;
  const make = (kind, name) => ({ service: 'sound', name, kind, id: u.href, url: u.href, needs: 'any', ...none });
  const last = decode(u.pathname.split('/').pop());
  if (FILE.test(last)) return make('file', last.replace(FILE, '').replaceAll('_', ' '));
  // Stations rarely end in .mp3. A port of its own, or the usual words in the address, give them away.
  const isStation = STREAM_FILE.test(last) || FORMAT.test(u.pathname) || STATION.test(host) || STATION.test(u.pathname)
    || (u.port && u.hostname !== 'localhost') || /;/.test(last);
  return isStation ? make('station', host) : null;
}

const KNOWN = [
  [/(^|\.)music\.apple\.com$/, 'Apple Music'], [/(^|\.)deezer\.(com|page\.link)$/, 'Deezer'], [/(^|\.)tidal\.com$/, 'Tidal'],
  [/^music\.amazon\./, 'Amazon Music'], [/(^|\.)bandcamp\.com$/, 'Bandcamp'], [/(^|\.)qobuz\.com$/, 'Qobuz'],
  [/(^|\.)twitch\.tv$/, 'Twitch'], [/(^|\.)youtube\.com$/, 'YouTube'], [/(^|\.)soundcloud\.com$/, 'SoundCloud'],
  [/(^|\.)spotify\.com$/, 'Spotify'], [/(^|\.)vimeo\.com$/, 'Vimeo'], [/(^|\.)mixcloud\.com$/, 'Mixcloud'],
];
function page(u, host) {
  const name = KNOWN.find(([hosts]) => hosts.test(host))?.[1] || host;
  return { service: 'web', name, kind: 'page', id: u.href, url: u.href, needs: 'tab', ...none };
}
