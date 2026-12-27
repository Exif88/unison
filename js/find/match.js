// Which entries are the same song, which fit what somebody typed, and which video is the song itself.
//
//   song: { title, artist, cover, ms, links: { audius, youtube }, sources: ['audius', 'youtube'], … }

// Best first: Audius plays on any device, YouTube needs a computer with its player window.
export const ORDER = ['audius', 'youtube'];

export const plain = s => String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/ß/g, 'ss').replace(/&/g, ' and ').replace(/['’`´]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = s => plain(s).split(' ').filter(Boolean);

// "Get Lucky (Official Video) [feat. Pharrell]" → "get lucky". A remix or a live version stays another song.
const EXTRA = /[([](?=[^)\]]*\b(official|video|audio|lyrics?|visuali[sz]er|feat|ft|featuring|with|remaster(ed)?|album version|single version|radio edit|explicit|hd|4k|mv)\b)(?![^)\]]*\b(live|remix|cover|acoustic|instrumental|karaoke)\b)[^)\]]*[)\]]/gi;
const bare = title => plain(String(title || '').replace(EXTRA, ' ').replace(/\b(feat|ft|featuring)\.? .*$/i, ' ')) || plain(title);
const names = artist => String(artist || '').split(/,|&|;|\/|\bfeat\.?|\bft\.?|\bund\b|\band\b|\bx\b/i).map(a => plain(a).replace(/^the /, '')).filter(Boolean);

export function isSame(a, b) {
  if (bare(a.title) !== bare(b.title)) return false;
  const [x, y] = [names(a.artist), names(b.artist)];
  return x.some(n => y.includes(n)) || plain(a.artist) === plain(b.artist);
}

// Every word somebody typed has to be there; the last one may be half a word.
export function fits(song, text) {
  const typed = words(text), has = words(`${song.title} ${song.artist}`);
  return typed.length > 0 && typed.every((w, i) => has.some(h => h === w || (i === typed.length - 1 && h.startsWith(w))));
}

// Lists in the order of their sources, each already sorted by how well known its songs are.
export function merge(text, ...lists) {
  const all = [];
  lists.forEach((list, k) => list.forEach((song, i) => {
    const known = all.find(s => isSame(s, song));
    if (!known) { all.push({ ...song, links: { ...song.links }, rank: rank(song, text) + i + k * 2 }); return; }
    known.links = { ...song.links, ...known.links };
    known.cover ||= song.cover;
    known.ms ||= song.ms;
    known.rank = Math.min(known.rank, rank(song, text) + i + k * 2);
  }));
  return all.sort((a, b) => a.rank - b.rank)
    .map(({ rank: _, ...song }) => ({ ...song, sources: ORDER.filter(s => song.links[s] !== undefined) }));
}

// Smaller is better, in places of the list.
function rank({ title, artist }, text) {
  const typed = plain(text), t = bare(title), whole = `${t} ${plain(artist)}`, turned = `${plain(artist)} ${t}`;
  if (t === typed || whole === typed || turned === typed) return 0;
  if (whole.startsWith(typed) || turned.startsWith(typed)) return 4;
  return fits({ title, artist }, text) ? 8 : 30;
}

// ---- the right video -----------------------------------------------------------------------------------------------

const OTHERS = /\b(cover|karaoke|live|remix|reaction|sped up|speed up|slowed|nightcore|8d|instrumental|tutorial|lesson|mashup|parody|acoustic|loop|1 hour|10 hours|teaser|trailer|backing track|drum cam|unboxing)\b/g;

// videos: [{ id, title, channel, ms, embeddable }] in YouTube's order → those that are the song, best first
export function pickVideos(song, videos) {
  const title = words(bare(song.title)), artists = names(song.artist), wanted = plain(song.title);
  return videos.map((v, i) => {
    const t = plain(v.title), channel = plain(v.channel), all = `${t} ${channel}`;
    if (v.embeddable === false) return null;
    if (title.filter(w => ` ${all} `.includes(` ${w} `)).length < Math.ceil(title.length * 0.7)) return null;
    const isTheirs = !artists.length || artists.some(a => all.replace(/ /g, '').includes(a.replace(/ /g, '')));
    let score = -i;
    if (!isTheirs) score -= 25;
    if (/ topic$/.test(channel)) score += 8;            // YouTube's own page for the record itself: only the song
    if (artists.some(a => channel.replace(/ /g, '').startsWith(a.replace(/ /g, '')))) score += 5;
    if (/\bofficial\b/.test(t)) score += 3;
    for (const [other] of t.matchAll(OTHERS)) if (!wanted.includes(other)) score -= 14;
    if (song.ms && v.ms) score -= Math.min(20, Math.abs(v.ms - song.ms) / 6000);
    else if (v.ms > 15 * 60_000 || (v.ms && v.ms < 50_000)) score -= 20;
    return { id: v.id, score };
  }).filter(v => v && v.score > -20).sort((a, b) => b.score - a.score).map(v => v.id);
}
