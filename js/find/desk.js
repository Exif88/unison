// The one place that may search YouTube: a browser somebody has given a key to (setup.html). The key stays there. It is not
// in the code, it is never sent to the other devices, and it is asked for by nobody but Google.
//
//   key.get(), key.set(text | '')
//   const desk = createDesk({ onchange })
//   desk.can                         may it be asked right now? onchange() says when that changes
//   await desk.videos(song) → ids    best first; a song that was asked for before costs nothing
//        rejects with 'youtube-spent' (no more searches today) | 'youtube-key' (Google does not take it) | 'search-failed'
//   desk.close()
import { remember } from '../session/store.js';
import { plain } from './match.js';
import { fail, youtube } from './sources.js';

const MONTH = 30 * 86_400_000;   // YouTube's rules: nothing it told may be kept for longer
const KEEP = 300;                // songs
const LOOK_AGAIN = 10 * 60_000;

export const key = {
  get: () => remember.get('youtube-key') || '',
  set: text => remember.set('youtube-key', String(text || '').trim()),
};

export const songKey = s => plain(s.artist) + '|' + plain(s.title);

// The day as YouTube counts it: its 100 searches begin anew at midnight in California.
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());

export function createDesk({ onchange = () => {} } = {}) {
  const data = { songs: {}, spent: '', ...remember.get('youtube-found') }; // songs: { key: [when, …videos] }
  const running = new Map(); // the same song tapped twice is one search
  let refused = '';          // the key Google did not take
  let was = false;

  const can = () => { const k = key.get(); return !!k && k !== refused && data.spent !== today(); };
  const look = () => { const is = can(); if (is !== was) { was = is; onchange(); } };
  const save = () => {
    const now = Date.now();
    data.songs = Object.fromEntries(Object.entries(data.songs).filter(([, [at]]) => now - at < MONTH).sort((a, b) => b[1][0] - a[1][0]).slice(0, KEEP));
    remember.set('youtube-found', data);
  };

  async function search(song, id) {
    const mine = key.get();
    try {
      const ids = await youtube(song, mine);
      data.songs[id] = [Date.now(), ...ids];
      save();
      return ids;
    } catch (e) {
      if (e.code === 'youtube-spent') { data.spent = today(); save(); }
      if (e.code === 'youtube-key') refused = mine;
      look();
      throw e.code ? e : fail('search-failed', 'YouTube does not answer right now.');
    }
  }

  // The setup page is another tab: its change arrives like this.
  const onstorage = e => { if (e.key === 'unison.youtube-key' || e.key === null) { refused = ''; look(); } };
  globalThis.addEventListener?.('storage', onstorage);
  const timer = setInterval(look, LOOK_AGAIN); // a new day
  timer.unref?.(); // in tests
  was = can();

  return {
    get can() { return can(); },
    async videos(song) {
      const id = songKey(song), [at, ...ids] = data.songs[id] || [];
      if (at && Date.now() - at < MONTH) return ids;
      if (!can()) throw fail('youtube-spent', 'YouTube answers no more searches today.');
      if (!running.has(id)) running.set(id, search(song, id).finally(() => running.delete(id)));
      return running.get(id);
    },
    close() { clearInterval(timer); globalThis.removeEventListener?.('storage', onstorage); },
  };
}
