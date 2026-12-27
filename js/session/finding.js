// Asks YouTube for the video of a song, wherever in the room the key for that is (js/find/desk.js). Two messages:
//   { t: 'find', n, title, artist, ms }     to whoever holds a key, over the device that holds the room together
//   { t: 'found', n, ids } or { t: 'found', n, code }     back the same way. The key itself never leaves its browser.
//
//   const finding = createFinding({ send: (id, message) => {}, onchange: () => {} })
//   finding.here, finding.can       a key in this browser; or anywhere we can ask
//   await finding.find(song) → ids  rejects with a code: 'no-key' | 'too-many' | 'not-heard' | what the desk says
//   finding.holds(id, is)           that device has a key, or has it no more
//   finding.asked(id, message, passOn)    finding.answered(id, message)    finding.close()
import { createDesk } from '../find/desk.js';

const ANSWER_MS = 9000;
// One key has 100 searches a day for everybody. A guest who plays with it must not use them up.
const GUEST = { burst: 6, everyMs: 60_000 };
const ROOM = { burst: 24, everyMs: 15_000 }; // all guests together, as seen by a device that is not the hub itself

const fail = (code, message) => Object.assign(new Error(message), { code });
const words = (s, most) => (typeof s === 'string' ? s.trim().slice(0, most) : '');

export function createFinding({ send, onchange }) {
  const desk = createDesk({ onchange });
  const holders = new Set(), waiting = new Map(), budgets = new Map();
  let count = 0;

  function ask(id, song) {
    const n = ++count;
    return new Promise((ok, no) => {
      const timer = setTimeout(() => { waiting.delete(n); no(fail('not-heard', 'The computer with the search does not answer.')); }, ANSWER_MS);
      waiting.set(n, { id, ok, no, timer });
      send(id, { t: 'find', n, title: song.title, artist: song.artist, ms: song.ms || 0 });
    });
  }
  async function find(song, not = null) {
    if (desk.can) return desk.videos(song);
    const holder = [...holders].find(id => id !== not);
    if (holder === undefined) throw fail('no-key', 'No device in the room can search YouTube.');
    return ask(holder, song);
  }

  function mayAsk(id, { burst, everyMs }) {
    const t = Date.now(), b = budgets.get(id) || { left: burst, at: t };
    b.left = Math.min(burst, b.left + (t - b.at) / everyMs);
    b.at = t;
    budgets.set(id, b);
    if (b.left < 1) return false;
    b.left--;
    return true;
  }

  return {
    get here() { return desk.can; },
    get can() { return desk.can || holders.size > 0; },
    find: song => find(song),
    holds(id, is) {
      const before = holders.size;
      if (is) holders.add(id); else holders.delete(id);
      if (!is) for (const [n, w] of waiting) if (w.id === id) { waiting.delete(n); clearTimeout(w.timer); w.no(fail('not-heard', 'The computer with the search is gone.')); }
      if (before !== holders.size) onchange();
    },
    // passOn: only the device that holds the room together asks further, so a question never goes in circles.
    async asked(id, m, passOn = false) {
      const n = m.n, song = { title: words(m.title, 200), artist: words(m.artist, 200), ms: Number.isFinite(m.ms) ? m.ms : 0 };
      if (!Number.isInteger(n) || !song.title) return;
      try {
        if (!mayAsk(id, passOn ? GUEST : ROOM)) throw fail('too-many', 'Too many searches from this device. Wait a minute.');
        const ids = await (passOn ? find(song, id) : desk.videos(song));
        send(id, { t: 'found', n, ids: ids.slice(0, 5) });
      } catch (e) { send(id, { t: 'found', n, code: e.code || 'search-failed' }); }
    },
    answered(id, m) {
      const w = waiting.get(m.n);
      if (!w || w.id !== id) return;
      waiting.delete(m.n);
      clearTimeout(w.timer);
      if (Array.isArray(m.ids)) w.ok(m.ids.filter(v => typeof v === 'string' && /^[\w-]{11}$/.test(v)).slice(0, 5));
      else w.no(fail(words(m.code, 40) || 'search-failed', 'YouTube could not be searched right now.'));
    },
    close() {
      desk.close();
      for (const w of waiting.values()) { clearTimeout(w.timer); w.no(fail('not-heard', 'The room is closed.')); }
      waiting.clear();
    },
  };
}
