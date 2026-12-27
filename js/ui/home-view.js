// The first page: devices lying on a dark table, one sentence, two ways in. A device that was in a room before gets that room by
// name, large, where the sentence stands otherwise, and one tap brings it back in.
import { CODE_LENGTH, cleanCode, isCode } from '../config.js';
import { joinByTap, rooms } from '../session/rooms.js';
import { MARK, h, icon } from './bits.js';

// A wide window lays the table out beside the words, anything else above them.
const WIDE = '(min-width: 700px) and (min-aspect-ratio: 11/10)';

// Accepts a code, a code with spaces, or the whole link somebody sent.
export function codeFrom(text) {
  const hash = String(text).lastIndexOf('#');
  return cleanCode(hash >= 0 ? text.slice(hash + 1) : text);
}

// Six places for a code. join(code) is called when it is complete, after a blink, so the last character is seen before the page
// changes. changed(n) = so many characters stand there now.
export function codeField(join, { changed, blink = 180 } = {}) {
  const cells = Array.from({ length: CODE_LENGTH }, () => h('span'));
  const note = h('p', { class: 'hm-note', id: 'hm-note', 'aria-live': 'polite' });
  let joining = 0;
  const input = h('input', {
    type: 'text', 'aria-label': 'Code of the room', 'aria-describedby': 'hm-note',
    autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go',
    oninput() {
      clearTimeout(joining);
      const raw = input.value;
      const code = codeFrom(raw);
      input.value = code;
      cells.forEach((cell, i) => {
        cell.textContent = code[i] || '';
        cell.classList.toggle('on', i < code.length);
        cell.classList.toggle('next', i === code.length);
      });
      const typo = !raw.includes('#') && /[01ILO]/i.test(raw);
      note.textContent = typo ? 'Codes never contain 0, 1, I, L or O.' : '';
      changed?.(code.length);
      if (isCode(code)) joining = setTimeout(join, blink, code);
    },
  });
  cells[0].classList.add('next');
  return {
    el: h('div', { class: 'hm-field' }, h('label', { class: 'hm-code' }, input, h('span', { class: 'hm-cells', 'aria-hidden': 'true' }, cells)), note),
    input,
    focus: () => input.focus(),
    stop: () => clearTimeout(joining),
  };
}

export function mountHome(root, { host, join }) {
  const known = rooms.list();
  let scene = null;
  let length = 0;

  // ---------------------------------------------------------------- the two ways in
  const code = codeField(join, {
    blink: 620, // long enough to see all of them light up together
    changed(n) {
      length = n;
      scene?.typed(n);
      if (n === CODE_LENGTH) setTimeout(() => { if (length === CODE_LENGTH) scene?.joined(); }, 140);
    },
  });
  code.input.id = 'hm-code';
  const enter = h('section', { class: 'hm-join' }, h('label', { class: 'hm-ask', for: 'hm-code' }, 'Join one with its code'), code.el);
  const open = h('button', { class: 'hm-go', type: 'button', onclick() { scene?.opened(); host(); } }, 'Open a room');
  const near = () => scene?.near(open.matches(':hover, :focus-visible'));
  for (const type of ['pointerenter', 'pointerleave', 'focus', 'blur']) open.addEventListener(type, near);
  const ask = () => { type.hidden = true; enter.hidden = false; view.classList.add('asks'); };
  const type = h('button', { class: 'hm-go hm-type', type: 'button', onclick() { ask(); code.focus(); } }, 'Type a code');
  type.hidden = !known.length;
  enter.hidden = !!known.length;

  // ---------------------------------------------------------------- the rooms this device knows
  const list = h('div', { class: 'hm-rooms' }, known.map(({ code: room, name, home }) => {
    const row = h('div', { class: `hm-room ${home ? 'home' : ''}` },
      h('button', { type: 'button', onclick() { joinByTap(room); join(room); } }, name),
      h('button', {
        class: 'hm-forget', type: 'button', 'aria-label': `Forget ${name}`,
        onclick() {
          rooms.forget(room);
          row.remove();
          if (!list.childElementCount) { view.classList.remove('knows'); ask(); }
        },
      }, icon('close', 22)));
    return row;
  }));

  const line = text => [h('span', {}, text), ' '];
  const words = h('div', { class: 'hm-words' },
    h('h1', {}, line('Every phone'), line('around you,'), line('one big'), h('span', {}, 'speaker.')),
    list, h('div', { class: 'hm-ways' }, open, type, enter),
    h('p', { class: 'hm-foot' }, 'Free, no app, no account.'));
  const view = h('main', { class: `hm ${known.length ? 'knows' : ''}` },
    h('p', { class: 'hm-mark', html: `${MARK}Unison` }), words);
  root.append(view);

  // ---------------------------------------------------------------- the picture that fits this window
  const wide = matchMedia(WIDE);
  let gone = false;
  async function lay() {
    const now = wide.matches;
    scene?.destroy();
    scene = null;
    view.querySelector('.hm-table')?.remove();
    view.classList.toggle('wide', now);
    view.classList.toggle('tall', !now);
    // Only the picture that is shown is ever loaded.
    const make = now ? (await import('./table-wide.js')).tableWide : (await import('./table-phone.js')).tablePhone;
    if (gone || now !== wide.matches) return;
    const stage = h('div', { class: `hm-table ${now ? 'tw' : 'tp'}`, 'aria-hidden': 'true' });
    view.prepend(stage);
    scene = make(stage, { words, join: enter, input: code.input, typing: yes => view.classList.toggle('typing', yes) });
    if (length) scene.typed(length);
  }
  wide.addEventListener('change', lay);
  lay();

  return {
    destroy() {
      gone = true;
      wide.removeEventListener('change', lay);
      scene?.destroy();
      code.stop();
      view.remove();
    },
  };
}
