// Songs from the room that is always there. A page cannot search Spotify or SoundCloud; the program that looks after that room can
// (home/player.py), because it stands in front of their own pages like a person. The way of a question:
//
//   any device   askHome(text)  →  { t: 'ask', n, text }  →  the device that holds the room  →  its desk, player.py
//                               ←  { t: 'told', n, found } or { t: 'told', n, code }
//
//   const asking = createAsking(message => {})     sends { n, ...what } on
//   await asking.ask(what, ms)                     → the answer. Rejects with a code: 'not-heard' | 'too-many' | what was answered
//   asking.answered({ n, found | ok | code })      asking.close()
//   mayAsk = createBudget({ burst, everyMs });  mayAsk(id) → boolean
//
//   found   { spotify: [song], soundcloud: [song], youtube: [song] }, each in the order of the service
//           song = { id, title, artist, ms, cover }      id = Spotify's or YouTube's own, or the address on SoundCloud

const ANSWER_MS = 9000;
const MOST = 8; // songs of each service

const fail = (code, message = 'Home does not answer.') => Object.assign(new Error(message), { code });
const words = (s, most) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, most) : '');

const IDS = {
  spotify: /^[A-Za-z0-9]{22}$/,
  soundcloud: /^https:\/\/soundcloud\.com\/[\w-]+\/[\w-]+$/,
  youtube: /^[\w-]{11}$/,
};
// It comes from another device and stands in the page and in addresses afterwards: nothing but what it should be gets through.
export function clean(found) {
  const songs = (list, id) => (Array.isArray(list) ? list : []).filter(s => s && id.test(s.id) && words(s.title, 200)).slice(0, MOST).map(s => ({
    id: s.id, title: words(s.title, 200), artist: words(s.artist, 200), ms: Number.isFinite(s.ms) && s.ms > 0 ? Math.round(s.ms) : 0,
    cover: typeof s.cover === 'string' && /^https:\/\/[\w.-]+\/[^\s"'<>]*$/.test(s.cover) ? s.cover.slice(0, 400) : '',
  }));
  return Object.fromEntries(Object.entries(IDS).map(([service, id]) => [service, songs(found?.[service], id)]));
}

export function createAsking(send) {
  const waiting = new Map();
  let count = 0;
  return {
    ask(what, ms = ANSWER_MS) {
      const n = ++count;
      return new Promise((ok, no) => {
        const timer = setTimeout(() => { waiting.delete(n); no(fail('not-heard')); }, ms);
        waiting.set(n, { ok, no, timer });
        send({ n, ...what });
      });
    },
    answered(m) {
      const w = waiting.get(m?.n);
      if (!w) return;
      waiting.delete(m.n);
      clearTimeout(w.timer);
      if (m.found) w.ok(clean(m.found));
      else if (m.ok) w.ok(true);
      else w.no(fail(words(m.code, 40) || 'not-heard'));
    },
    close() {
      for (const w of waiting.values()) { clearTimeout(w.timer); w.no(fail('not-heard', 'The room is closed.')); }
      waiting.clear();
    },
  };
}

// Each question opens pages of three services. A device that asks without end gets no more for a while.
export function createBudget({ burst, everyMs }) {
  const all = new Map();
  return id => {
    const t = Date.now(), b = all.get(id) || { left: burst, at: t };
    b.left = Math.min(burst, b.left + (t - b.at) / everyMs) - 1;
    b.at = t;
    all.set(id, b);
    if (b.left >= 0) return true;
    b.left = Math.max(-1, b.left);
    return false;
  };
}

// The address of something on Spotify → 'track/…', 'album/…', 'playlist/…', 'artist/…', else ''.
export function spotifyPath(link) {
  const m = /^(?:https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?|spotify:)(track|album|playlist|artist)[/:]([A-Za-z0-9]{22})(?:[?#].*)?$/.exec(String(link || '').trim());
  return m ? `${m[1]}/${m[2]}` : '';
}
