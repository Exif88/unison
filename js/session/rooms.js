// The rooms this device has been in, so that the start page can offer them again. They stay on this device: a code is what
// lets somebody in, so it is never sent anywhere or written into anything public.
//
//   rooms.list() → [{ code, name, home }]     name = the device that holds the room. Those that are always there first
//   rooms.note({ code, name, home })          this device is in there right now
//   rooms.forget(code)
import { isCode } from '../config.js';
import { remember } from './store.js';

const MOST = 3;
const DAY = 24 * 3_600_000; // a room without `home` ends with the page that opened it, sooner or later

function read() {
  const all = remember.get('rooms');
  return (Array.isArray(all) ? all : []).filter(r => r && isCode(String(r.code)) && r.name && (r.home || Date.now() - r.at < DAY));
}

export const rooms = {
  list: () => read().sort((a, b) => !!b.home - !!a.home || b.at - a.at).map(({ code, name, home }) => ({ code, name, home: !!home })),
  note({ code, name, home }) {
    // The one that is always there got a new code: the old one opens nothing any more.
    const others = read().filter(r => r.code !== code && !(home && r.home && r.name === name)).sort((a, b) => !!b.home - !!a.home || b.at - a.at);
    remember.set('rooms', [{ code, name, home: !!home, at: Date.now() }, ...others].slice(0, MOST));
  },
  forget(code) { remember.set('rooms', read().filter(r => r.code !== code)); },
};

// ---- one tap from the start page into a room ---------------------------------------------------------------------------

// An iPhone lets sound start only while the tap itself is being handled, and the page of the room has yet to be loaded then.
// So the tap makes the context, and the session takes it over.
let tapped = null; // { code, ctx }
export function joinByTap(code) {
  tapped?.ctx.close().catch(() => {});
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  ctx.resume().catch(() => {});
  tapped = { code, ctx };
}
export const wasTapped = code => tapped?.code === code;
export function takeContext(code) {
  if (!wasTapped(code)) return null;
  const { ctx } = tapped;
  tapped = null;
  return ctx.state === 'closed' ? null : ctx;
}
