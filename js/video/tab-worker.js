// Takes the captured pictures off Chrome's hands and gives them to the page when their time comes.
//   in:  { readable } once, then { shift }, { resting }, { close: true }
//   out: { bitmap, t }, { report } twice a second, or { failed: message } when this browser cannot draw here
import { PictureKeeper, ArrivalClock } from './keeper.js';

let keeper = null, reader = null;

onmessage = ({ data }) => {
  if (data.readable) start(data);
  if (!keeper) return;
  if ('shift' in data) keeper.shift = data.shift;
  if ('resting' in data) keeper.resting = data.resting;
  if (data.close) {
    reader.cancel().catch(() => {});
    keeper.close();
    close();
  }
};

async function start({ readable }) {
  try {
    keeper = new PictureKeeper((bitmap, t) => postMessage({ bitmap, t }, [bitmap]), report => postMessage({ report }));
  } catch (e) {
    readable.cancel().catch(() => {});
    postMessage({ failed: e.message });
    return;
  }
  const clock = new ArrivalClock();
  reader = readable.getReader();
  for (;;) {
    const { value: frame, done } = await reader.read().catch(() => ({ done: true }));
    if (done) return;
    const t = clock.at(frame.timestamp / 1000);
    try { keeper.add(frame, frame.displayWidth, frame.displayHeight, t); } finally { frame.close(); }
  }
}
