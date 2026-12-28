// Small shared pieces of all views: making elements, icons, and the lit shape that stands for a device.

// Two noteheads side by side on one line: "unison" as musicians write it.
export const MARK = `<svg viewBox="70 60 372 392" fill="currentColor" stroke="currentColor" stroke-width="22" stroke-linecap="round" aria-hidden="true">
  <g stroke="none"><ellipse cx="180" cy="256" rx="84" ry="58" transform="rotate(-24 180 256)"/><ellipse cx="332" cy="256" rx="84" ry="58" transform="rotate(-24 332 256)"/></g>
  <path d="M110 276v154M402 236V82"/></svg>`;

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'html') el.innerHTML = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter(c => c != null && c !== false));
  return el;
}

// Touches the page only when the words really changed.
export function put(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

export function hide(el, hidden) {
  if (el.hidden !== !!hidden) el.hidden = !!hidden;
}

const PATHS = {
  tab: '<rect x="2.5" y="4" width="19" height="16" rx="2.4"/><path d="M2.5 9.500H10l1.500-5.500M14.500 6.800h4"/>',
  file: '<path d="M9 17.5V6l10-2v11.5"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
  test: '<path d="M3 12h3l2-6 3 12 3-9 2 3h5"/>',
  sound: '<path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
  pause: '<path d="M8.5 6v12M15.5 6v12" stroke-width="3"/>',
  next: '<path d="M6 6.5v11l8.5-5.5z" fill="currentColor"/><path d="M18 6.5v11"/>',
  prev: '<path d="M18 6.5v11L9.5 12z" fill="currentColor"/><path d="M6 6.5v11"/>',
  down: '<path d="m7 10 5 5 5-5"/>',
  minus: '<path d="M6 12h12"/>',
  plus: '<path d="M6 12h12M12 6v12"/>',
  radio: '<circle cx="12" cy="12" r="1.800" fill="currentColor"/><path d="M8.300 15.700a5.200 5.200 0 0 1 0-7.400M15.700 8.300a5.200 5.200 0 0 1 0 7.400M5.300 18.700a9.500 9.500 0 0 1 0-13.400M18.700 5.300a9.500 9.500 0 0 1 0 13.400"/>',
  search: '<circle cx="10.500" cy="10.500" r="6.500"/><path d="m15.500 15.500 5 5"/>',
  close: '<path d="m6.500 6.500 11 11M17.500 6.500l-11 11"/>',
  invite: '<rect x="4" y="4" width="6" height="6" rx="1.4"/><rect x="14" y="4" width="6" height="6" rx="1.4"/><rect x="4" y="14" width="6" height="6" rx="1.4"/><path d="M14 14h2.500M20 14v2.500M14 17.500V20M17.500 20H20"/>',
  back: '<path d="M19 12H5.500M11 6l-6 6 6 6"/>',
};

export function icon(name, size = 24) {
  return h('span', {
    class: 'ico', 'aria-hidden': 'true',
    html: `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${PATHS[name]}</svg>`,
  });
}

// A device as it looks in the dark room: a screen lit in its own colour. The <i> is the light, so it can breathe by
// opacity alone.
export function deviceShape(kind) {
  return h('span', { class: `shape shape-${kind}`, 'aria-hidden': 'true' }, h('i'));
}
