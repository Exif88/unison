// The first page of a phone that comes without a code: type the one that stands on the computer, or open a room here. On a
// computer there is nothing to choose: its room is open at once.
import { CODE_LENGTH, COLORS, cleanCode, isCode } from '../config.js';
import { h } from './bits.js';
import { deviceKind } from './platform.js';

// The devices lying around in the dark. They start out of step and fall into unison: that is the whole idea.
const DEVICES = [
  { kind: 'tablet', color: 'sky', phase: .62 },
  { kind: 'phone', color: 'coral', phase: .3 },
  { kind: 'phone', color: 'lime', phase: .84 },
  { kind: 'laptop', color: 'chalk', phase: 0 },
  { kind: 'phone', color: 'pink', phase: .47 },
  { kind: 'phone', color: 'violet', phase: .15 },
];
const PERIOD = 2600;      // one breath, ms
const APART = 900;        // out of step for this long
const TOGETHER = 3400;    // and then this long to find each other

// Accepts a code, a code with spaces, or the whole link somebody sent.
export function codeFrom(text) {
  const hash = String(text).lastIndexOf('#');
  return cleanCode(hash >= 0 ? text.slice(hash + 1) : text);
}

// Six places for a code. join(code) is called as soon as it is complete.
export function codeField(join) {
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
        cell.classList.toggle('next', i === code.length);
      });
      const typo = !raw.includes('#') && /[01ILO]/i.test(raw);
      note.textContent = typo ? 'Codes never contain 0, 1, I, L or O.' : '';
      // A blink, so the last character is seen before the page changes.
      if (isCode(code)) joining = setTimeout(join, 180, code);
    },
  });
  cells[0].classList.add('next');
  return {
    el: h('div', { class: 'hm-field' }, h('label', { class: 'hm-code' }, input, h('span', { class: 'hm-cells', 'aria-hidden': 'true' }, cells)), note),
    focus: () => input.focus(),
    stop: () => clearTimeout(joining),
  };
}

export function mountHome(root, { host, join }) {
  if (['laptop', 'desktop'].includes(deviceKind())) {
    host();
    return { destroy() {} };
  }
  const lit = DEVICES.map(d => {
    const el = h('div', { class: `hm-dev hm-${d.kind}`, style: `--device:${COLORS.find(c => c.id === d.color).hex}` },
      h('div', { class: 'hm-halo' }), h('div', { class: 'hm-body' }, h('div', { class: 'hm-screen' })));
    return { el, halo: el.children[0], screen: el.querySelector('.hm-screen'), phase: d.phase };
  });

  const code = codeField(join);
  const enter = h('section', { class: 'hm-way hm-join' }, h('h2', {}, 'Type the code of the room'), code.el);
  const open = h('section', { class: 'hm-way hm-open' },
    h('button', { class: 'btn hm-go', type: 'button', onclick: () => host() }, 'Open a room here'));

  const view = h('main', { class: 'hm' },
    h('div', { class: 'hm-scene', 'aria-hidden': 'true' }, lit.map(d => d.el)),
    h('p', { class: 'hm-mark' }, 'Unison'),
    h('h1', {}, 'Every phone around you, one big speaker.'),
    h('div', { class: 'hm-ways' }, enter, open),
    h('p', { class: 'hm-foot' }, 'Free, no app, no account.'));
  root.append(view);

  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let raf = 0;
  let begun = 0;
  function frame(t) {
    begun ||= t;
    const p = Math.min(1, Math.max(0, (t - begun - APART) / TOGETHER));
    const apart = (1 - p) ** 2 * (1 + 2 * p);
    for (const d of lit) {
      const turn = (t - begun) / PERIOD + d.phase * apart;
      const breath = calm.matches ? .9 : ((1 + Math.cos(turn * 2 * Math.PI)) / 2) ** 1.5;
      d.screen.style.opacity = (.4 + .6 * breath).toFixed(3);
      d.halo.style.opacity = (.25 + .75 * breath).toFixed(3);
    }
    if (!calm.matches) raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  return {
    destroy() {
      cancelAnimationFrame(raf);
      code.stop();
      view.remove();
    },
  };
}
