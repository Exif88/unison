import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLink } from '../../js/stage/link.js';

// text → service, kind, id, and what else matters
const is = (text, service, kind, id, more = {}) => {
  const l = parseLink(text);
  assert.ok(l, `nothing found in ${text}`);
  assert.deepEqual({ service: l.service, kind: l.kind, id: l.id }, { service, kind, id }, text);
  for (const k in more) assert.equal(l[k], more[k], `${k} of ${text}`);
  return l;
};
const V = 'aqz-KE-bpKQ', L = 'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI', S = '4cOdK2wGLETKBW3PvgPWqT';

test('YouTube in all its shapes', () => {
  const clean = { url: `https://www.youtube.com/watch?v=${V}`, needs: 'stage', at: 0, list: null };
  for (const t of [
    `https://www.youtube.com/watch?v=${V}`, `http://youtube.com/watch?v=${V}&feature=share`, `https://m.youtube.com/watch?app=desktop&v=${V}`,
    `https://youtu.be/${V}?si=Abc_123-x`, `youtu.be/${V}`, `www.youtube.com/watch?v=${V}`, `https://www.youtube.com/shorts/${V}?feature=share`,
    `https://www.youtube.com/live/${V}?si=xyz`, `https://www.youtube-nocookie.com/embed/${V}?rel=0`, `https://youtube.com/v/${V}`,
    `<iframe width="560" height="315" src="https://www.youtube.com/embed/${V}?si=q&amp;controls=0" title="x"></iframe>`,
    `Hör dir das an: https://youtu.be/${V}, wahnsinn!`, `(https://youtu.be/${V})`, `Song https://youtu.be/${V}.`,
    `https://www.google.com/url?sa=t&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D${V}&usg=abc`,
    `https://consent.youtube.com/m?continue=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D${V}&gl=DE`,
    `https://www.youtube.com/watch?v=${V}&list=RD${V}&start_radio=1`,
  ]) is(t, 'youtube', 'video', V, clean);
  is(`https://music.youtube.com/watch?v=${V}&si=abc`, 'youtube', 'video', V, { name: 'YouTube Music', url: clean.url });
  is('So gut: https://youtu.be/abc-DEF123_', 'youtube', 'video', 'abc-DEF123_');
  is('https://youtu.be/abc_DEF123-!', 'youtube', 'video', 'abc_DEF123-');
  is(`https://youtu.be/${V}?t=90`, 'youtube', 'video', V, { at: 90_000, url: clean.url });
  is(`https://www.youtube.com/watch?v=${V}&t=1h2m3s`, 'youtube', 'video', V, { at: 3_723_000 });
  is(`https://www.youtube.com/watch?v=${V}#t=1m5s`, 'youtube', 'video', V, { at: 65_000 });
});

test('YouTube playlists', () => {
  is(`https://www.youtube.com/playlist?list=${L}&si=abc`, 'youtube', 'playlist', L, { url: `https://www.youtube.com/playlist?list=${L}`, list: L, needs: 'stage' });
  is(`https://music.youtube.com/playlist?list=OLAK5uy_kZ1234567890abcdefghijk`, 'youtube', 'playlist', 'OLAK5uy_kZ1234567890abcdefghijk');
  is(`https://www.youtube.com/watch?v=${V}&list=${L}&index=7`, 'youtube', 'video', V, { list: L, index: 6 });
  is(`https://youtu.be/${V}?list=${L}`, 'youtube', 'video', V, { list: L, index: null });
  is(`https://www.youtube.com/embed/videoseries?list=${L}`, 'youtube', 'playlist', L);
});

test('SoundCloud', () => {
  const url = 'https://soundcloud.com/forss/flickermood';
  for (const t of [url, 'soundcloud.com/forss/flickermood', 'https://m.soundcloud.com/forss/flickermood?ref=clipboard&p=i&c=1&si=ABC&utm_source=clipboard',
    `Listen to Flickermood by Forss on #SoundCloud\n${url}?si=1`, `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}&color=%23ff5500`]) {
    is(t, 'soundcloud', 'track', 'forss/flickermood', { url, needs: 'stage' });
  }
  is('https://soundcloud.com/forss/sets/soulhack?si=abc', 'soundcloud', 'playlist', 'forss/soulhack', { url: 'https://soundcloud.com/forss/sets/soulhack' });
  is('https://soundcloud.com/a/private-one/s-AbC123?in=x', 'soundcloud', 'track', 'a/private-one', { url: 'https://soundcloud.com/a/private-one/s-AbC123' });
  is('https://soundcloud.com/forss', 'soundcloud', 'user', 'forss');
  is('https://on.soundcloud.com/wLZre?x=1', 'soundcloud', 'short', 'wLZre', { url: 'https://on.soundcloud.com/wLZre' });
  is('https://soundcloud.com/forss/flickermood#t=1:30', 'soundcloud', 'track', 'forss/flickermood', { at: 90_000, url });
  is('https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/293%3Fsecret_token%3Ds-x1&auto_play=false', 'soundcloud', 'track', '293',
    { url: 'https://api.soundcloud.com/tracks/293?secret_token=s-x1' });
  assert.equal(parseLink('https://soundcloud.com/discover').needs, 'tab');
  assert.equal(parseLink('https://soundcloud.com/forss/likes').needs, 'tab');
});

test('Spotify', () => {
  const url = `https://open.spotify.com/track/${S}`;
  for (const t of [url, `${url}?si=0123456789abcdef&utm_source=copy-link`, `https://open.spotify.com/intl-de/track/${S}?si=1`, `spotify:track:${S}`,
    `open.spotify.com/track/${S}`, `https://open.spotify.com/embed/track/${S}?utm_source=generator`]) {
    is(t, 'spotify', 'track', S, { url, needs: 'stage' });
  }
  is(`https://open.spotify.com/user/somebody/playlist/${S}`, 'spotify', 'playlist', S, { url: `https://open.spotify.com/playlist/${S}` });
  is(`https://open.spotify.com/episode/${S}?t=61`, 'spotify', 'episode', S, { at: 61_000 });
  is('https://spotify.link/jvaikrmUNDb', 'spotify', 'short', 'jvaikrmUNDb', { url: 'https://spotify.link/jvaikrmUNDb' });
  is('https://spoti.fi/3abcDE', 'spotify', 'short', '3abcDE');
  assert.equal(parseLink('https://open.spotify.com/').needs, 'tab');
  assert.equal(parseLink('https://open.spotify.com/collection/tracks').name, 'Spotify');
});

test('Vimeo and Mixcloud', () => {
  is('https://vimeo.com/76979871?share=copy', 'vimeo', 'video', '76979871', { url: 'https://vimeo.com/76979871' });
  is('https://vimeo.com/123456789/abcdef0123', 'vimeo', 'video', '123456789', { url: 'https://vimeo.com/123456789/abcdef0123' });
  is('https://player.vimeo.com/video/123456789?h=abcdef0123&badge=0', 'vimeo', 'video', '123456789', { url: 'https://vimeo.com/123456789/abcdef0123' });
  is('https://vimeo.com/showcase/7654321/video/123456789', 'vimeo', 'video', '123456789');
  is('https://vimeo.com/channels/staffpicks/123456789#t=30s', 'vimeo', 'video', '123456789', { at: 30_000 });
  assert.equal(parseLink('https://vimeo.com/showcase/7654321').needs, 'tab');
  is('https://www.mixcloud.com/spartacus/party-time/?utm_source=x', 'mixcloud', 'show', '/spartacus/party-time/', { url: 'https://www.mixcloud.com/spartacus/party-time/' });
  is('https://www.mixcloud.com/widget/iframe/?hide_cover=1&feed=%2Fspartacus%2Fparty-time%2F', 'mixcloud', 'show', '/spartacus/party-time/');
  assert.equal(parseLink('https://www.mixcloud.com/spartacus/').needs, 'tab');
});

test('files and stations play anywhere', () => {
  is('https://example.org/music/My_Song.mp3?download=1', 'sound', 'file', 'https://example.org/music/My_Song.mp3?download=1', { needs: 'any', name: 'My Song' });
  for (const t of ['https://stream.srg-ssr.ch/srgssr/rsj/mp3/128', 'https://icecast.radiofrance.fr/fip-midfi.mp3', 'https://streams.radiomast.io/nts1',
    'https://kexp.streamguys1.com/kexp160.aac', 'https://stream.radioparadise.com/mp3-192', 'http://example.org:8000/', 'https://example.org/live/index.m3u8',
    'https://example.org/listen.pls', 'http://1.2.3.4:8010/;']) assert.equal(parseLink(t)?.needs, 'any', t);
});

test('web pages need their tab, words are no link', () => {
  for (const [t, name] of [['https://music.apple.com/de/album/x/123?i=4', 'Apple Music'], ['https://link.deezer.com/s/abc', 'Deezer'], ['https://listen.tidal.com/track/1', 'Tidal'],
    ['https://somebody.bandcamp.com/track/x', 'Bandcamp'], ['https://www.example.org/a-page', 'example.org'], [`https://www.youtube.com/@BlenderOfficial`, 'YouTube'],
    ['https://www.youtube.com/', 'YouTube']]) {
    const l = parseLink(t);
    assert.equal(l?.needs, 'tab', t);
    assert.equal(l.name, name);
  }
  // The one that can be played wins, wherever it stands.
  is(`Tickets: https://www.example.org/x Song: https://youtu.be/${V}`, 'youtube', 'video', V);
  for (const t of ['', null, undefined, 'hello world', 'see you at 8.30', 'and.then/or', 'https://', 'Mr.Smith', '...', 'youtube', 'https://localhostish/x']) assert.equal(parseLink(t), null, String(t));
});
