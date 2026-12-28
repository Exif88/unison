// "Invite": the QR code, the six letters and the link of a room, on every device that is in it, and on the start page of a device
// that has been in the one that is always there. Nobody has to walk to the computer that opened the room for it.
import { linkFor } from '../config.js';
import { h, icon, put } from './bits.js';

const TOLD = 2200; // ms "Copied" stands on the button

/**
 * createInvite({ code, title, onchange }) → { el, open(), close(), isOpen }
 *   title()    what stands above it      onchange   it was opened or closed (the page around it makes room)
 */
export function createInvite({ code, title, onchange }) {
  const link = linkFor(code);
  const qr = h('div', { class: 'inv-qr', role: 'img', 'aria-label': 'QR code that opens this room on a phone' });
  // On a phone its own menu (messages, AirDrop, …), on a computer the clipboard.
  const sends = !!navigator.share && navigator.maxTouchPoints > 1;
  const words = sends ? 'Send the link' : 'Copy the link';
  let telling = 0;
  const give = h('button', {
    class: 'inv-give', type: 'button',
    async onclick() {
      if (sends) { navigator.share({ title: 'Unison', url: link }).catch(() => {}); return; }
      const done = await navigator.clipboard.writeText(link).then(() => true, () => false);
      put(give, done ? 'Copied' : 'Not allowed');
      clearTimeout(telling);
      telling = setTimeout(put, TOLD, give, words);
    },
  }, words);
  const shut = h('button', { class: 'inv-shut', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('close', 26));
  const head = h('h2', { id: 'inv-title' });
  const el = h('aside', { class: 'inv', 'aria-labelledby': 'inv-title', hidden: true },
    h('header', {}, head, shut),
    qr,
    h('p', { class: 'inv-code' }, [...code].map(c => h('span', { 'aria-hidden': 'true' }, c)), h('span', { class: 'sr-only' }, `Code ${[...code].join(' ')}`)),
    h('p', { class: 'inv-how' }, 'Scan it with the camera, tap Join.'),
    give);

  let from = null; // where the keyboard was
  function open() {
    if (!el.hidden) return;
    from = document.activeElement;
    put(head, title());
    el.hidden = false;
    shut.focus({ preventScroll: true });
    onchange?.();
    if (!qr.firstChild) import('./qr.js').then(({ qrSvg }) => { qr.innerHTML = qrSvg(link); }).catch(() => {}); // the letters and the link are enough
  }
  function close() {
    if (el.hidden) return;
    el.hidden = true;
    if (from?.isConnected) from.focus({ preventScroll: true });
    onchange?.();
  }
  el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  return { el, open, close, get isOpen() { return !el.hidden; } };
}
