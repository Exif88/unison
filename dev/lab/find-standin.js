// Takes the place of js/find/find.js in tests and pictures: the same shape, fixed songs, nothing is asked outside.
// play() goes through the session like the real one, so whoever watches sees a wish.
const SONGS = [
  ['Golden Brown', 'The Stranglers', 208, 'youtube', '#C98B2B', '#5B2E0E'],
  ['Golden Hour', 'Kacey Musgraves', 198, 'youtube', '#F2C14E', '#D9793D'],
  ['Golden', 'Jill Scott', 233, 'youtube', '#8C5E9E', '#E8A0BF'],
  ['Golden Years', 'David Bowie', 240, 'youtube', '#2E4057', '#D7263D'],
  ['Golden Lady', 'Stevie Wonder', 298, 'youtube', '#D4A017', '#38220F'],
  ['Golden Slumbers', 'The Beatles', 92, 'youtube', '#6FA8DC', '#E9E6DF'],
  ['Golden Ticket (Live at the Warehouse)', 'Marlow & the Long Evenings', 412, 'audius', '#FF6B57', '#2A2E33'],
  ['Fields of Gold', 'Sting', 222, 'youtube', '#A3B18A', '#F2C14E'],
  ['Heart of Gold', 'Neil Young', 187, 'youtube', '#7F5539', '#DDB892'],
  ['Band of Gold', 'Freda Payne', 174, 'audius', '#B5179E', '#FFD166'],
];
const cover = (a, b, i) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="${a}"/>${
  i % 3 ? `<circle cx="${22 + i * 5}" cy="46" r="24" fill="${b}"/>` : `<path d="M0 80 40 ${20 + i * 3}l40 60z" fill="${b}"/>`}</svg>`);

export function createFinder({ session }) {
  let turn = 0;
  return {
    state: { youtube: 'key' },
    async search(text) {
      const mine = ++turn;
      await new Promise(r => setTimeout(r, window.findSlow || 120));
      if (mine !== turn) throw new DOMException('A newer search runs.', 'AbortError');
      window.searched = [...(window.searched || []), text];
      const words = text.toLowerCase().split(/\s+/);
      return SONGS.map(([title, artist, s, source, a, b], i) => ({ id: 's' + i, title, artist, cover: cover(a, b, i), ms: s * 1000, sources: [source], alone: source === 'audius' }))
        .filter(r => words.every(w => `${r.title} ${r.artist}`.toLowerCase().includes(w)));
    },
    async play(song) {
      window.played = [...(window.played || []), song.title];
      if (song.alone) await session.chooseSource('link', { link: 'https://audius.example/' + song.id, title: song.title });
      else await session.wish('https://www.youtube.com/watch?v=dQw4w9WgXcQ', song.title);
    },
  };
}
