// The picture of a captured tab, shown exactly as late as its sound.
import { DelayedPicture, ArrivalClock } from './delayed.js';
import { now } from '../time.js';

// How much later than the picture the sound of the same moment is stamped. Both are stamped on arrival: the picture is
// here before it is even on the other tab's screen, the sound takes the longer way through Chrome's audio service.
// 28 to 31 ms for the sound, 13 ms ahead of time for the picture, measured with dev/lab/cinema-stamps.mjs.
const SOUND_BEHIND_MS = 42;

// requestVideoFrameCallback says when a picture was taken, not when it came here.
const TAKEN_TO_HERE_MS = 3;

/**
 * → { el, shift (ms, settable), resting (settable), close() }.   onreport({ came, shown, skipped, width, height, held,
 * bytes, blackMs }) twice a second; onfail() when this browser cannot show it at all.
 */
export function tabPicture({ track, onreport, onfail }) {
  const el = document.createElement('div');
  el.className = 'cinema-screen';
  const mine = track.clone(); // stopping ours leaves the capture alone
  let shift = SOUND_BEHIND_MS, resting = false, set = () => {}, stop = () => {};

  const canWork = typeof MediaStreamTrackProcessor === 'function' && 'transferControlToOffscreen' in HTMLCanvasElement.prototype;
  if (canWork) inWorker(); else onPage();

  function newCanvas() {
    const canvas = document.createElement('canvas');
    el.replaceChildren(canvas);
    return canvas;
  }

  function inWorker() {
    const canvas = newCanvas().transferControlToOffscreen();
    const worker = new Worker(new URL('./tab-worker.js', import.meta.url), { type: 'module' });
    const { readable } = new MediaStreamTrackProcessor({ track: mine, maxBufferSize: 3 });
    const giveUp = () => { worker.terminate(); onPage(); };
    worker.onerror = giveUp;
    worker.onmessage = ({ data }) => { if (data.failed) giveUp(); else onreport(data.report); };
    set = message => worker.postMessage(message);
    stop = () => worker.postMessage({ close: true });
    worker.postMessage({ canvas, readable, shift, resting }, [canvas, readable]);
  }

  function onPage() {
    let picture;
    try { picture = new DelayedPicture(newCanvas(), onreport); } catch { set = stop = () => {}; onfail(); return; }
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([mine]);
    video.play().catch(() => {});
    const clock = new ArrivalClock();
    let closed = false;
    const next = () => video.requestVideoFrameCallback((ts, { mediaTime, captureTime }) => {
      if (closed) return;
      const t = captureTime ? performance.timeOrigin + captureTime + TAKEN_TO_HERE_MS : clock.at(mediaTime * 1000, now());
      picture.add(video, video.videoWidth, video.videoHeight, t);
      next();
    });
    next();
    set = message => Object.assign(picture, message);
    set({ shift, resting });
    stop = () => { closed = true; video.srcObject = null; picture.close(); };
  }

  return {
    el,
    set shift(ms) {
      const next = ms + SOUND_BEHIND_MS;
      if (next !== shift) { shift = next; set({ shift }); }
    },
    set resting(yes) { if (yes !== resting) { resting = yes; set({ resting: yes }); } },
    close() { stop(); mine.stop(); },
  };
}
