// The one place where the sessions meet the player window (js/stage/stage.js).
//
//   watchStage(can, onchange) → { open(), close() }     onchange('closed' | 'opening' | 'open')
//   open()    from a click. Rejects when the browser opened no window. Whatever else is in the way, the window itself says
import { stage } from '../stage/stage.js';

export function watchStage(can, onchange) {
  let isOver = false;
  if (can) {
    stage.onstate = is => { if (!isOver) onchange(is); };
    // Not from in here: whoever called is not ready for an answer yet.
    queueMicrotask(() => {
      if (isOver) return;
      if (stage.state !== 'closed') onchange(stage.state);
      stage.resume(); // after a reload the window is still there
    });
  }
  return {
    async open() {
      if (!can) return;
      await stage.open().catch(e => { if (e.code !== 'stage-closed') throw e; }); // closing it is an answer, not an error
    },
    // The window itself stays: the page may only be reloading.
    close() {
      isOver = true;
      if (can) stage.onstate = null;
    },
  };
}
