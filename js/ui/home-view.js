// The first page: devices lying on a dark table, and the ways in. "Home", the room that is always there, stands large on every
// device. The first tap asks for its code; from then on one tap brings the device in, and it can invite others from here, also
// when nobody is in the room.
import { CODE_LENGTH, HOME, cleanCode, isCode } from '../config.js';
import { joinByTap, rooms } from '../session/rooms.js';
import { MARK, h, hide, icon, put } from './bits.js';
import { createInvite } from './invite.js';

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
    clear() { input.value = ''; input.dispatchEvent(new Event('input')); },
    stop: () => clearTimeout(joining),
  };
}

export function mountHome(root, { host, join }) {
  const known = rooms.list();
  const home = known.find(r => r.home);
  const name = home?.name || HOME;
  let scene = null;
  let length = 0;
  const enterBy = room => { joinByTap(room); join(room); };

  // ---------------------------------------------------------------- Home, and the six places in the same spot
  const code = codeField(join, {
    blink: 620, // long enough to see all of them light up together
    changed(n) {
      length = n;
      scene?.typed(n);
      if (n === CODE_LENGTH) setTimeout(() => { if (length === CODE_LENGTH) scene?.joined(); }, 140);
    },
  });
  code.input.id = 'hm-code';
  const invite = home && createInvite({ code: home.code, title: () => `Invite to ${name}` });
  const door = h('div', { class: 'hm-door' },
    h('button', { class: 'hm-home', type: 'button', onclick: () => (home ? enterBy(home.code) : ask(true)) }, name),
    home ? h('button', { class: 'hm-invite', type: 'button', onclick: () => invite.open() }, icon('invite', 20), 'Invite')
      : h('p', { class: 'hm-once' }, 'Needs its code once'));
  const whose = h('h2');
  const where = h('p', { class: 'hm-where' });
  const label = h('label', { class: 'hm-ask', for: 'hm-code' });
  const asks = h('section', { class: 'hm-asks', hidden: true }, whose, label, code.el, where,
    h('button', { class: 'hm-back', type: 'button', 'aria-label': 'Back', onclick: () => back() }, icon('close', 24)));
  const tile = h('div', { class: 'hm-tile' }, door, asks);

  // Straight from the tap: only then a phone opens its keyboard.
  function ask(isHome) {
    put(whose, isHome ? name : 'Another room');
    put(label, isHome ? 'Its code, once on this device' : 'Its code');
    put(where, isHome ? `Ask somebody who has been in ${name}.` : 'Every device in that room shows it.');
    invite?.close();
    hide(door, true);
    hide(asks, false);
    code.focus();
  }
  function back() {
    code.clear();
    hide(asks, true);
    hide(door, false);
    door.firstChild.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- the other rooms this device knows, for a day
  const list = h('div', { class: 'hm-rooms' }, known.filter(r => r !== home).map(({ code: room, name }) => {
    const row = h('div', { class: 'hm-room' },
      h('button', { type: 'button', onclick: () => enterBy(room) }, name),
      h('button', {
        class: 'hm-forget', type: 'button', 'aria-label': `Forget ${name}`,
        onclick() { rooms.forget(room); row.remove(); },
      }, icon('close', 22)));
    return row;
  }));

  const open = h('button', { class: 'hm-go', type: 'button', onclick() { scene?.opened(); host(); } }, 'Open a room');
  const near = () => scene?.near(open.matches(':hover, :focus-visible'));
  for (const type of ['pointerenter', 'pointerleave', 'focus', 'blur']) open.addEventListener(type, near);
  const type = h('button', { class: 'hm-go', type: 'button', onclick: () => ask(false) }, 'Type a code');

  const words = h('div', { class: 'hm-words' },
    h('h1', {}, h('span', {}, 'Every phone around you,'), ' ', h('span', {}, 'one big speaker.')),
    h('div', { class: 'hm-doors' }, tile, list),
    h('div', { class: 'hm-ways' }, open, type));
  const view = h('main', { class: 'hm' }, h('p', { class: 'hm-mark', html: `${MARK}Unison` }), words, invite?.el);
  root.append(view);
  const onkey = e => { if (e.key === 'Escape' && !asks.hidden) back(); };
  view.addEventListener('keydown', onkey);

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
    scene = make(stage, { words, join: tile, input: code.input, typing: yes => view.classList.toggle('typing', yes) });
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
