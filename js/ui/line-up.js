// "Line up all speakers": one button on every device with a microphone. While music plays the microphone listens to that; in
// silence the devices click in turn, which only the device that arranges the room can start. Afterwards one sentence with
// what was measured, because "in sync" is a promise to the ear.
import { h, hide, icon, put } from './bits.js';
import { LINE_UP_DURING_MUSIC } from '../config.js';

export const TOGETHER = 15;  // ms between the first and the last sound that still pass for one: 5 m of air make as much
const ECHO = 40;             // from here on music is heard twice
const SAME = 0.5;            // ms; closer than this nobody was moved

const MISSING = {
  'mic-denied': 'The microphone is blocked. Allow it in the browser, next to the address.',
  'mic-missing': 'No microphone was found on this device.',
  'too-noisy': 'It is too loud here to hear the clicks. Try it with music instead.',
  silent: 'Nothing was playing. Start some music and try again.',
  unheard: 'Not all were heard: turn them up.',
  noisy: 'Too much noise around. Turn the music up and try again.',
  repeats: 'This music repeats itself too much. Try another song.',
  echo: 'The room echoes too much here. Bring this device closer to the others.',
  worse: 'It did not get better, so everything is as before. Try another song.',
  alone: 'It takes two devices that play.',
  busy: 'Another device is at it already.',
};
const say = why => MISSING[why] || 'That did not work. Try it once more.';
const ms = v => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`;

export const isLiningUp = ({ lineup, tuning }) => ['listening', 'moving', 'checking'].includes(lineup?.step) || ['listening', 'playing'].includes(tuning?.step);

/** Can this device start it at all? By clicks only the one that holds the room together can. */
export const offersLineUp = session => LINE_UP_DURING_MUSIC || !!session.tune;

/** How far apart the microphone heard them, when that is too far to pass for one sound. 0 = nothing speaks against it. */
export const heardApart = ({ lineup }) => (lineup?.step === 'done' && lineup.spreadMs > TOGETHER ? Math.round(lineup.spreadMs) : 0);

/**
 * createLineUp({ session, more }) → { el, draw(state, { lead, tuned }), start() }
 *   more    what else belongs into the row of the button
 *   lead    it is what helps next, so it shines      tuned   everybody here has been lined up
 */
export function createLineUp({ session, more = null }) {
  const label = h('span');
  const fill = h('i');
  const button = h('button', { class: 'btn lineup-go', type: 'button', onclick: start }, fill, icon('mic', 20), label);
  const stop = h('button', { class: 'btn quiet', type: 'button', onclick: end });
  const words = h('p', { 'aria-live': 'polite' });
  const el = h('div', { class: 'lineup' }, h('div', { class: 'lineup-row' }, button, stop, more), words);

  const plays = s => ['live', 'playing'].includes(s.phase);
  // The music itself is enough to line them up by, or it makes room for the clicks.
  const byMusic = s => plays(s) && LINE_UP_DURING_MUSIC;
  function start() {
    const { state } = session;
    if (state.lineup) session.dismissLineUp();
    if (state.tuning) session.dismissTuning();
    if (byMusic(state)) session.lineUp(); else session.tune?.();
  }
  function end() {
    const { state } = session, runs = isLiningUp(state);
    if (state.lineup) { if (runs) session.cancelLineUp(); else session.dismissLineUp(); }
    if (state.tuning) { if (runs) session.cancelTuning(); else session.dismissTuning(); }
  }

  function aboutMusic({ step, spreadMs, beforeMs, why }) {
    if (step === 'listening') return 'One after the other goes silent for a moment.';
    if (step === 'moving') return 'Moving them together.';
    if (step === 'checking') return 'Listening once more.';
    if (step === 'failed') return say(why);
    if (spreadMs == null) return why ? say(why) : 'Lined up.';
    if (spreadMs > TOGETHER) return `${ms(spreadMs)} apart${why ? `. ${say(why)}` : spreadMs < ECHO ? '.' : ': that is the echo you hear.'}`;
    return `All together, ${ms(spreadMs)} apart. ${why ? say(why) : beforeMs - spreadMs > SAME ? `Before, it was ${ms(beforeMs)}.` : 'Nobody had to move.'}`;
  }

  function aboutClicks({ step, id, done, total, results, message }, devices) {
    if (step === 'listening') return 'Listening. Quiet, please.';
    if (step === 'playing') return `${devices.find(d => d.id === id)?.name || 'A device'} is clicking, ${done + 1} of ${total}`;
    if (step === 'failed') return say(message);
    const all = Object.values(results), missed = all.filter(r => !r.heard).length;
    return !missed ? 'All lined up.' : missed === all.length ? 'None of them was heard. Turn them up, or bring this device closer.'
      : `${missed === 1 ? 'One was' : `${missed} were`} not heard: turn it up or bring it closer. The others are lined up.`;
  }

  let seen = '';
  return {
    el, start,
    draw(state, { lead = false, tuned = false } = {}) {
      const { lineup, tuning, devices } = state;
      const running = isLiningUp(state), over = !running && !!(lineup || tuning);
      const count = devices.filter(d => d.state === 'ok' || d.state === 'late').length;
      const music = byMusic(state), able = state.can.mic && count > 1 && (music || !!session.tune);
      const now = running ? lineup || tuning : null;
      fill.style.transform = `scaleX(${now?.total ? Math.min(1, now.done / now.total).toFixed(3) : 0})`;

      const text = lineup ? aboutMusic(lineup) : tuning ? aboutClicks(tuning, devices)
        : !state.can.mic ? 'This device has no microphone to listen with.'
          : count < 2 ? 'Once a second device is here, the microphone can line them up.'
            : music ? tuned ? 'Do it again when somebody moves far.' : 'Lay this device where you sit. Each one goes silent for a moment.'
              : session.tune ? tuned ? 'Do it again when somebody moves far.' : `Lay this device where you sit.${plays(state) ? ' The music makes room' : ' Quiet, please'}: each one clicks in turn.`
                : LINE_UP_DURING_MUSIC ? 'Play something first: it listens to the music.' : 'The device that opened the room can line them up.';
      const name = running ? 'Listening' : over || tuned ? 'Line up again' : 'Line up all speakers';
      const key = [text, name, lead, running, over, able].join('|');
      if (key === seen) return;
      seen = key;
      put(words, text);
      put(label, name);
      button.disabled = running || !able;
      button.classList.toggle('primary', lead && !running);
      el.classList.toggle('running', running);
      el.classList.toggle('over', over);
      hide(stop, !running && !over);
      put(stop, running ? 'Cancel' : 'Close');
    },
  };
}
