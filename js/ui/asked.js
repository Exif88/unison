// Somebody asked for a link, and this computer needs one click before it may play it. Nobody is looking at this screen just
// then, so it is the whole window, in the colour of the one who asked, and the name of the browser tab says it too.
import { deviceShape, h, put } from './bits.js';
import { askLine } from './playing.js';

const LONG = 32; // letters; a longer name is set smaller

/** createAsked(session) → { el, draw(state), destroy() } */
export function createAsked(session) {
  let asked = null, link = '', name = '';
  const title = document.title;
  const who = h('span');
  const shape = deviceShape('phone');
  const what = h('h2');
  const play = h('button', { class: 'ask-play', type: 'button', onclick: start }, 'Play');
  const later = h('button', { class: 'ask-later', type: 'button', onclick: close }, 'Not now');
  const el = h('dialog', { class: 'ask', 'aria-label': 'Somebody wants to play something', oncancel(e) { e.preventDefault(); close(); } },
    h('p', { class: 'ask-who', role: 'alert' }, shape, who), what,
    h('div', { class: 'ask-do' }, play, h('p', {}, askLine), later));

  // Straight from the click: this is what lets the browser open the player window.
  function start() {
    const wanted = asked;
    close();
    session.chooseSource('stage', { link: wanted.link });
  }
  function close() {
    document.title = title;
    if (el.open) el.close();
  }

  // The name of the song. Nobody knows it: at least where it is from.
  async function nameOf({ title: known, link: text }) {
    if (known) return known;
    const [{ parseLink }, { about }] = await Promise.all([import('../stage/link.js'), import('../stage/about.js')]);
    const found = parseLink(text);
    return await about(found).then(a => a.title, () => '') || found.name;
  }

  return {
    el,
    draw(state) {
      const next = state.asked || null;
      if (next?.link === link && next?.by === name) return;
      asked = next;
      link = next?.link;
      name = next?.by;
      if (!next) { close(); return; }
      const from = state.devices.find(d => d.name === next.by);
      el.style.setProperty('--device', from?.color || 'var(--text)');
      shape.className = `shape shape-${from?.kind || 'phone'}`;
      put(who, `${next.by} wants to play`);
      put(what, next.title || '');
      nameOf(next).catch(() => 'a link').then(words => {
        if (asked !== next) return;
        put(what, words);
        what.classList.toggle('long', words.length > LONG);
      });
      document.title = `▶ ${next.by} wants to play`;
      if (!el.open) el.showModal();
      play.focus({ preventScroll: true });
    },
    destroy: close,
  };
}
