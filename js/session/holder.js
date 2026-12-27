// Who holds the room together? Normally there is no question. But that device may go, somebody else may carry on, and then the
// first one comes back and still believes it is the one. This is how they settle it, over the signal, heard by everybody:
//
//   { t: 'who' }                        does anybody hold this room?
//   { t: 'hub', id, page, term, at }    I do. term = the how manieth it is in this room, at = since when, in room time,
//                                       page = this page's own number
import { now } from '../time.js';

const SAY_EVERY_MS = 250;

// The later term wins: the room has moved there. Two that tapped at the same time have the same: the first one wins.
export const beats = (a, b) => (a.term !== b.term ? a.term > b.term : a.at !== b.at ? a.at < b.at : a.page < b.page);

// The link has the signal for itself, as it thinks. onword({ from, data }) gets the words above.
export function share(signal, onword) {
  const end = { onmessage: null, send: (to, data) => signal.send(to, data) };
  signal.onmessage = m => {
    if (m.data?.t === 'who' || m.data?.t === 'hub') onword(m.data); else end.onmessage?.(m);
  };
  return end;
}

// On the device that holds it. onlost() is called once, when somebody else does.
export function createClaim({ claim, signal, onlost }) {
  let saidAt = -Infinity, isLost = false;
  const say = () => {
    if (isLost || now() - saidAt < SAY_EVERY_MS) return;
    saidAt = now();
    signal.send('*', { t: 'hub', ...claim });
  };
  return {
    claim, say,
    hear(m) {
      if (isLost) return;
      if (m.t === 'who') { say(); return; }
      if (m.page === claim.page || typeof m.term !== 'number') return;
      if (beats(claim, m)) { say(); return; }
      isLost = true;
      onlost();
    },
  };
}
