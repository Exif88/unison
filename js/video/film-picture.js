// The picture of a film file: a second, silent player with the same file, held as far behind the first one as the sound.
//
// The first player (source.media) feeds the sound into the capture. Where it stands is written down with every animation
// frame; the second one follows that record, `shift` ms later. Pause, seeking and a stalling file need no extra care that
// way: whatever the first one did, the second one does it when the sound of that moment is heard.
import { now } from '../time.js';

// From the moment the first player says it is at a place until the sound of that place is stamped by the capture.
// Measured with the flash-and-beep film (dev/lab/cinema-stamps.mjs).
const SOUND_BEHIND_MS = -6;

const PULL_FROM = 4;    // ms off before the speed is touched
const PULL_UNTIL = 1;   // ms off at which it is normal again
const PULL_OVER = 250;  // ms in which most of an error should be gone
const PULL_MOST = 0.25; // speed change; only reached for a moment after a start, where nobody sees it
const SEEK_FROM = 350;  // ms off that are worth a visible jump
const START_AHEAD = 60; // ms a player needs to get going after a jump; after a pause it needs nothing

/** → { el, shift (ms, settable), resting (settable), at (seconds: what is on the screen), close() } */
export function filmPicture({ source }) {
  const el = document.createElement('video');
  el.className = 'cinema-screen';
  el.muted = true;
  el.playsInline = true;
  el.preload = 'auto';
  el.disableRemotePlayback = true;
  el.preservesPitch = false; // nobody hears it, and without the pitch work a change of speed costs no hiccup

  let shift = 0, resting = false, raf = 0;
  let file = null, url = null, media = null;
  let past = [];          // [host ms, seconds] of the first player, oldest first
  let jumpedAt = -1;      // host ms of its last jump: until the sound gets there, wait at the new place
  let next = null, seekStarted = 0, seekTakes = 0.08; // seconds
  let ahead = START_AHEAD, startsAt = -1;

  function load() {
    file = source.file;
    media = source.media;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(file);
    el.src = url;
    past = [];
    jumpedAt = -1;
    next = null;
  }

  function goTo(seconds) {
    if (el.readyState < 1 || el.seeking) { next = seconds; return; } // only the last wish counts while one is under way
    next = null;
    if (Math.abs(el.currentTime - seconds) < 0.001) return;
    seekStarted = now();
    if (el.paused) ahead = START_AHEAD;
    el.currentTime = seconds;
  }
  el.addEventListener('loadedmetadata', () => { if (next !== null) goTo(next); });
  el.addEventListener('seeked', () => {
    if (next !== null) goTo(next);
    else if (!el.paused) seekTakes = Math.min(0.5, seekTakes * 0.5 + (now() - seekStarted) / 1000 * 0.5);
  });

  // Where the first player stood at that host ms.
  function placeAt(t) {
    let i = past.length - 1;
    while (i > 0 && past[i][0] > t) i--;
    const [t0, m0] = past[i], later = past[i + 1];
    if (t <= t0) return m0;
    // Beyond the record: only when the picture is set to come before the sound. Then it goes on as it did.
    if (!later) return i > 0 && m0 - past[i - 1][1] > 0.001 ? m0 + (t - t0) / 1000 : m0;
    return m0 + (later[1] - m0) * (t - t0) / (later[0] - t0);
  }

  function note(t) {
    const m = media.currentTime, last = past.at(-1);
    if (last) {
      const moved = m - last[1], passed = (t - last[0]) / 1000;
      if (moved < -0.02 || moved > passed + 0.25) {
        // It jumped. The new picture is fetched right away, so it is there when its sound is; what is left of the old
        // sound plays over a still picture.
        past = [];
        jumpedAt = t;
        goTo(m);
      }
    }
    past.push([t, m]);
    while (past.length > 2 && past[1][0] < t - shift - 200) past.shift();
  }

  function follow() {
    raf = requestAnimationFrame(follow);
    if (source.media !== media || source.file !== file) load();
    const t = now();
    note(t);
    const heard = t - shift;
    const place = placeAt(heard);
    const runs = at => at >= jumpedAt && placeAt(at + 40) - placeAt(at) > 0.01;
    if (el.paused) {
      if (Math.abs(el.currentTime - place) > 0.02 && !runs(heard) && heard >= jumpedAt) goTo(place);
      if (el.seeking || el.readyState < 1 || !runs(heard + ahead)) return;
      el.playbackRate = 1;
      el.play().catch(() => {});
      startsAt = heard + ahead;
      ahead = 0;
      return;
    }
    if (!runs(heard)) {
      if (heard > startsAt) el.pause();
      return;
    }
    if (el.seeking || el.readyState < 1) return;
    const off = (el.currentTime - place) * 1000;
    if (Math.abs(off) > SEEK_FROM) { goTo(place + seekTakes); return; }
    if (Math.abs(off) < PULL_UNTIL) { if (el.playbackRate !== 1) el.playbackRate = 1; return; }
    if (Math.abs(off) < PULL_FROM && el.playbackRate === 1) return;
    const rate = 1 - Math.max(-PULL_MOST, Math.min(PULL_MOST, off / PULL_OVER));
    // Not every frame: each change makes the player set its clock anew.
    if (Math.abs(rate - el.playbackRate) > 0.01) el.playbackRate = rate;
  }

  const go = () => { if (!raf) raf = requestAnimationFrame(follow); };
  go();

  return {
    el,
    get at() { return el.currentTime; },
    set shift(ms) { shift = ms + SOUND_BEHIND_MS; },
    set resting(yes) {
      if (yes === resting) return;
      resting = yes;
      if (!yes) { go(); return; }
      cancelAnimationFrame(raf);
      raf = 0;
      el.pause();
      past = [];
      jumpedAt = -1;
    },
    close() {
      cancelAnimationFrame(raf);
      el.pause();
      el.removeAttribute('src');
      el.load();
      if (url) URL.revokeObjectURL(url);
    },
  };
}
