// The arithmetic of a check takes a second or two. The page must not stand still for so long: it hands the sound on.
import { findAgain, listen, tellApart } from './arrivals.js';

self.onmessage = ({ data }) => {
  try { self.postMessage({ result: data.turns ? tellApart(data) : data.devices ? findAgain(data) : listen(data) }); } catch (e) { self.postMessage({ error: e.message }); }
};
