// What is behind a link? The services tell everybody (oEmbed), without a key and without an account.
//
//   await about(link) → { title, artist, picture, link }      link = parseLink()'s, with a short one resolved
//
// Works on any device, so a phone can know the name of what it asks for. Throws only when the service says that nobody else
// may play it: code 'link-refused' (its owner allows no other players) or 'link-gone' (deleted, private, mistyped).
// Everything else that goes wrong costs only the name.
import { parseLink } from './link.js';

const ASK = {
  youtube: 'https://www.youtube.com/oembed?format=json&url=',
  soundcloud: 'https://soundcloud.com/oembed?format=json&url=',
  spotify: 'https://open.spotify.com/oembed?url=',
  vimeo: 'https://vimeo.com/api/oembed.json?url=',
};
const PATIENCE_MS = 4000;

export const fail = (code, message, more) => Object.assign(new Error(message), { code, ...more });
export const refused = () => fail('link-refused', 'Its owner does not allow it to be played outside of its own page.');
export const gone = () => fail('link-gone', 'Nothing can be played at this link. It may be private or deleted.');

export async function about(link) {
  const isShort = link.kind === 'short';
  let told = null;
  if (ASK[link.service]) {
    // Spotify often lets the first question about a short link run into nothing.
    for (let i = 0; i < (isShort ? 3 : 1) && !told; i++) told = await ask(ASK[link.service] + encodeURIComponent(link.url));
  }
  const found = isShort ? parseLink(told?.html) : link;
  if (!found || found.kind === 'short') throw fail('link-short', 'This short link does not say what is behind it. Open it once and copy the long address.');
  let title = told?.title || '', artist = told?.author_name || '';
  if (link.service === 'soundcloud' && artist && title.endsWith(' by ' + artist)) title = title.slice(0, -artist.length - 4);
  // Mixcloud answers only its own pages. The address says enough.
  if (link.service === 'mixcloud') [artist, title] = link.id.split('/').slice(1, 3).map(s => s.replaceAll('-', ' ').replace(/(^|\s)\S/g, c => c.toUpperCase()));
  return { title, artist, picture: told?.thumbnail_url || '', link: found };
}

async function ask(url) {
  let answer;
  try { answer = await fetch(url, { signal: AbortSignal.timeout(PATIENCE_MS), credentials: 'omit' }); } catch { return null; }
  if (answer.status === 401 || answer.status === 403) throw refused();
  if (answer.status === 404 || answer.status === 400) throw gone();
  return answer.ok ? answer.json().catch(() => null) : null;
}
