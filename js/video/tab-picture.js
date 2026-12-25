// The picture of a captured tab, shown exactly as late as its sound.
import { PictureKeeper, ArrivalClock } from './keeper.js';
import { PictureShow } from './show.js';
import { now } from '../time.js';

// How much later than the picture the sound of the same moment is stamped. Both are stamped on arrival: the picture is
// here before it is even on the other tab's screen, the sound takes the longer way through Chrome's audio service.
// 28 to 31 ms for the sound, 13 ms ahead of time for the picture, measured with dev/lab/cinema-stamps.mjs.
const SOUND_BEHIND_MS = 42;

// requestVideoFrameCallback says when a picture was taken, not when it came here.
const TAKEN_TO_HERE_MS = 3;

/**
 * → { el, shift (ms, settable), resting (settable), close() }.   onreport({ came, shown, skipped, held, bytes, blackMs })
 * twice a second; onfail() when this browser cannot show it at all.
 */
export function tabPicture({ track, onreport, onfail }) {
  const show = new PictureShow();
  show.el.className = 'cinema-screen';
  const mine = track.clone(); // stopping ours leaves the capture alone
  const report = r => onreport({ ...r, shown: show.shown, skipped: show.skipped });
  let shift = SOUND_BEHIND_MS, resting = false, tell = () => {}, stop = () => {};

  if (typeof MediaStreamTrackProcessor === 'function') inWorker(); else onPage();

  function inWorker() {
    const worker = new Worker(new URL('./tab-worker.js', import.meta.url), { type: 'module' });
    const { readable } = new MediaStreamTrackProcessor({ track: mine, maxBufferSize: 3 });
    const giveUp = () => { worker.terminate(); onPage(); };
    worker.onerror = giveUp;
    worker.onmessage = ({ data }) => {
      if (data.bitmap) show.put(data.bitmap, data.t);
      else if (data.report) report(data.report);
      else giveUp();
    };
    tell = message => worker.postMessage(message);
    stop = () => { worker.onmessage = worker.onerror = null; worker.postMessage({ close: true }); };
    worker.postMessage({ readable, shift, resting }, [readable]);
  }

  // Without the worker or its way to the pictures: a video element says when it has a new one.
  function onPage() {
    let keeper;
    try { keeper = new PictureKeeper((bitmap, t) => show.put(bitmap, t), report); } catch { tell = stop = () => {}; onfail(); return; }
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
      keeper.add(video, video.videoWidth, video.videoHeight, t);
      next();
    });
    next();
    tell = message => Object.assign(keeper, message);
    tell({ shift, resting });
    stop = () => { closed = true; video.srcObject = null; keeper.close(); };
  }

  show.shift = shift;
  return {
    el: show.el,
    set shift(ms) {
      const next = ms + SOUND_BEHIND_MS;
      if (next === shift) return;
      show.shift = shift = next;
      tell({ shift });
    },
    set resting(yes) {
      if (yes === resting) return;
      resting = yes;
      tell({ resting });
      if (yes) show.clear();
    },
    close() { stop(); show.close(); mine.stop(); },
  };
}
