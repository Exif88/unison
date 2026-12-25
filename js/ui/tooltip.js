// One bubble for the whole page. Any element with data-tip="words" gets it, on hover and on keyboard focus.
//   const tips = mountTooltips(root);  tips.destroy()
// Touch never sees tooltips: nothing that matters may live only in one.
const WAIT = 350;
const EDGE = 10;
let count = 0;

export function mountTooltips(root) {
  const bubble = document.createElement('div');
  bubble.className = 'tip';
  bubble.id = 'tip-' + (++count);
  bubble.setAttribute('role', 'tooltip');
  bubble.hidden = true;
  document.body.append(bubble);
  let target = null;
  let timer = 0;

  function show(el) {
    const text = el.dataset.tip;
    if (!text || !el.isConnected) return;
    target = el;
    bubble.textContent = text;
    bubble.hidden = false;
    el.setAttribute('aria-describedby', bubble.id);
    const a = el.getBoundingClientRect();
    const b = bubble.getBoundingClientRect();
    const x = Math.max(EDGE, Math.min(innerWidth - b.width - EDGE, a.left + a.width / 2 - b.width / 2));
    const above = a.top - b.height - 8;
    const y = above >= EDGE ? above : a.bottom + 8;
    bubble.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function hide() {
    clearTimeout(timer);
    target?.removeAttribute('aria-describedby');
    target = null;
    bubble.hidden = true;
  }

  const find = e => (e.target instanceof Element ? e.target.closest('[data-tip]') : null);
  const over = e => {
    if (e.pointerType === 'touch') return;
    const el = find(e);
    if (el === target) return;
    hide();
    if (el) timer = setTimeout(show, WAIT, el);
  };
  const focus = e => {
    const el = find(e);
    if (el?.matches(':focus-visible')) { hide(); show(el); }
  };
  const key = e => { if (e.key === 'Escape') hide(); };

  root.addEventListener('pointerover', over);
  root.addEventListener('pointerleave', hide);
  root.addEventListener('pointerdown', hide);
  root.addEventListener('focusin', focus);
  root.addEventListener('focusout', hide);
  addEventListener('keydown', key);
  addEventListener('scroll', hide, true);

  return {
    destroy() {
      hide();
      root.removeEventListener('pointerover', over);
      root.removeEventListener('pointerleave', hide);
      root.removeEventListener('pointerdown', hide);
      root.removeEventListener('focusin', focus);
      root.removeEventListener('focusout', hide);
      removeEventListener('keydown', key);
      removeEventListener('scroll', hide, true);
      bubble.remove();
    },
  };
}
