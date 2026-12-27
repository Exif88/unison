// The room from above: you in the middle, the screen at the top, every device a light where it really stands.
//
//   createRoomMap(el, handlers) → { update(devices, { layout, selected, ahead }), destroy() }
//     ahead                  ms by which a device that plays the original (device.original) is heard before the others;
//                            0 = its volume is turned down
//     onmove(id, { x, y })   once, when a device is put down (or moved by an arrow key)
//     onrole(id, role)       in surround, already while dragging: the sound may change under the finger
//     onselect(id | null)    a tap on a device, or on the empty floor
//     levels()               { rms, peak, low } of this moment, read only while the picture is on screen
//   freeSpot(devices) → { x, y }   where a device that just attached should appear
//
// Three layers. A canvas holds the light (glow, waves): it is redrawn while something moves and costs nothing when the
// room is quiet or out of sight. An SVG holds the floor plan. The devices are real buttons on top, so they stay sharp
// and work with keyboard and screen reader.
import { ZONES, roleForPosition, roleName, roleZones, audibleRoles } from '../audio/mix.js';

const GLYPHS = {
  phone: '<rect x="7.25" y="3" width="9.5" height="18" rx="2.2"/><path d="M11 18.2h2"/>',
  tablet: '<rect x="4.5" y="3" width="15" height="18" rx="2.2"/><path d="M10.75 18.2h2.5"/>',
  laptop: '<rect x="5" y="5" width="14" height="9.75" rx="1.5"/><path d="M2.75 18.5h18.5"/>',
  desktop: '<rect x="3" y="4" width="18" height="11.75" rx="1.5"/><path d="M12 15.75V20M8.25 20h7.5"/>',
};

const STATUS = {
  joining: 'Attaching', syncing: 'Getting in time', late: 'Falling behind', away: 'Away', waiting: 'Needs a tap',
};

// Where devices appear, in this order: a full surround room first, then beside you, then the gaps.
const SEATS = [
  [0, -0.78], [-0.72, -0.5], [0.72, -0.5], [-0.7, 0.62], [0.7, 0.62], [-0.95, 0.05], [0.95, 0.05], [0, 0.85],
  [-0.4, -0.92], [0.4, -0.92], [-0.42, 0.95], [0.42, 0.95],
];
const ZONE_SEATS = {
  center: [0, -0.78], left: [-0.72, -0.5], right: [0.72, -0.5], 'rear-left': [-0.7, 0.62], 'rear-right': [0.7, 0.62],
};

const WAVE_LIFE = 1900;        // ms from leaving a device to gone
const HISTORY = 48;            // frames of sound level kept, for devices that run behind

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const placed = d => Number.isFinite(d.x) && Number.isFinite(d.y);

export function freeSpot(devices) {
  const taken = devices.filter(placed);
  const space = (x, y) => Math.min(9, ...taken.map(d => Math.hypot(d.x - x, d.y - y)));
  const seat = SEATS.find(([x, y]) => space(x, y) >= 0.4);
  if (seat) return { x: seat[0], y: seat[1] };
  let best = { x: 0, y: 0, space: -1 };
  for (let x = -1; x <= 1; x += 0.1) for (let y = -1; y <= 1; y += 0.1) {
    const s = Math.min(space(x, y), Math.hypot(x, y) - 0.05); // not on your lap
    if (s > best.space) best = { x, y, space: s };
  }
  return { x: +best.x.toFixed(2), y: +best.y.toFixed(2) };
}

export function createRoomMap(el, handlers = {}) {
  const root = make('div', 'room');
  const canvas = make('canvas', 'room-light');
  const plan = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  plan.setAttribute('class', 'room-plan');
  const stage = make('div', 'room-devices');
  const spoken = make('p', 'sr-only');
  canvas.setAttribute('aria-hidden', 'true');
  plan.setAttribute('aria-hidden', 'true');
  stage.setAttribute('role', 'group');
  stage.setAttribute('aria-label', 'Your room from above. Arrow keys move a device.');
  spoken.setAttribute('aria-live', 'polite');
  root.append(canvas, plan, stage, spoken);
  el.append(root);

  const pen = canvas.getContext('2d');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const nodes = new Map();     // id → what is on screen
  let devices = [], layout = 'party', selected = null, ahead = 0;
  let room = null;             // measured geometry, null while there is no space
  let drag = null;             // { node, dx, dy, startX, startY, from, moved }
  let keyed = null;            // the device just moved by arrow keys: its area stays lit for a moment
  let raf = 0, poll = 0, keyTimer = 0, last = 0, seen = true;

  // ---------------------------------------------------------------- geometry

  function measure() {
    const w = root.clientWidth, h = root.clientHeight;
    if (!w || !h) { room = null; return; }
    const disc = Math.round(clamp(Math.min(w, h) * 0.06 + 20, 40, 58));
    const side = disc / 2 + 16, top = disc / 2 + 40, bottom = disc / 2 + 44; // room for the screen and for names
    const scale = disc / 50;
    room = {
      w, h, disc, scale, side, top, bottom, cx: w / 2, cy: (top + h - bottom) / 2, rx: w / 2 - side, ry: (h - top - bottom) / 2,
      gap: disc + 12, you: 40 * scale, short: Math.min(w, h), ratio: devicePixelRatio,
    };
    const dpr = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    root.style.setProperty('--disc', disc + 'px');
    drawPlan();
    for (const n of nodes.values()) n.tagSize = null;
    arrange(true);
  }

  const toPx = p => ({ x: room.cx + p.x * room.rx, y: room.cy + p.y * room.ry });
  const toRoom = (x, y) => ({ x: +((x - room.cx) / room.rx).toFixed(3), y: +((y - room.cy) / room.ry).toFixed(3) });
  const inside = p => {
    p.x = clamp(p.x, room.side, room.w - room.side);
    p.y = clamp(p.y, room.top, room.h - room.bottom);
    return p;
  };

  // The nearest place to x, y where a device covers neither you nor one of the points already taken.
  function nearestFree({ x, y }, taken) {
    const free = p => taken.every(q => Math.hypot(q.x - p.x, q.y - p.y) >= room.gap - 1)
      && Math.hypot(p.x - room.cx, p.y - room.cy) >= room.you + room.disc / 2 - 1;
    for (let r = 0; r < room.w + room.h; r += 6) {
      for (let i = 0; i < (r ? 32 : 1); i++) {
        const a = i * Math.PI / 16;
        const p = inside({ x: x + Math.cos(a) * r, y: y + Math.sin(a) * r });
        if (free(p)) return p;
      }
    }
    return inside({ x, y }); // a crowd in a tiny window
  }

  const shown = () => [...nodes.values()].filter(n => !n.gone);

  function arrange(jump = false) {
    if (!room) return;
    // In a small window two places can be too close to show both. The later one steps aside, only in the picture: the
    // stored place stays, so a larger window shows it where it was put.
    const taken = [];
    for (const n of shown()) {
      if (n === drag?.node) continue;
      const p = nearestFree(toPx(n.pos), taken);
      taken.push(p);
      n.tx = p.x; n.ty = p.y;
      if (jump || n.px == null || calm.matches) { n.px = n.tx; n.py = n.ty; }
    }
    placeNames();
    wake();
  }

  // Names go under their device; where that spot is taken, above or beside it. In a crowd some stay hidden until the
  // device is touched: the colour says who it is, and every name is in the list next to the map.
  function placeNames() {
    const { disc, cx, cy, w, h, scale } = room;
    const boxes = shown().map(n => ({ n, x: n.tx - disc / 2, y: n.ty - disc / 2, w: disc, h: disc }));
    boxes.push({ x: cx - 30 * scale, y: cy - 22 * scale, w: 60 * scale, h: 66 * scale }); // you
    if (layout === 'surround') boxes.push({ x: cx - 30, y: 0, w: 60, h: 34 });            // the word "Screen"
    const hits = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const rank = n => (n === drag?.node ? 0 : n.d.id === selected ? 1 : 2);
    for (const n of shown().sort((a, b) => rank(a) - rank(b))) {
      n.tagSize ??= { w: n.tag.offsetWidth, h: n.tag.offsetHeight };
      const t = n.tagSize;
      const spots = {
        below: { x: n.tx - t.w / 2, y: n.ty + disc / 2 + 6 }, above: { x: n.tx - t.w / 2, y: n.ty - disc / 2 - 6 - t.h },
        right: { x: n.tx + disc / 2 + 8, y: n.ty - t.h / 2 }, left: { x: n.tx - disc / 2 - 8 - t.w, y: n.ty - t.h / 2 },
      };
      const fit = side => {
        const s = { ...spots[side], w: t.w, h: t.h };
        if (side === 'below' || side === 'above') s.x = clamp(s.x, 6, Math.max(6, w - 6 - t.w));
        const ok = s.x >= 4 && s.x + s.w <= w - 4 && s.y >= 4 && s.y + s.h <= h - 2
          && !boxes.some(b => b.n !== n && hits(s, b));
        return ok && s;
      };
      // Keeps its side while that still works, so names do not jump when something is dragged past.
      const side = [n.side, 'below', 'above', 'right', 'left'].find(s => s && fit(s));
      n.side = side || 'below';
      const box = side ? fit(side) : { ...spots.below, x: clamp(spots.below.x, 6, Math.max(6, w - 6 - t.w)), w: t.w, h: t.h };
      if (side || rank(n) < 2) boxes.push(box);
      n.tag.style.transform = `translate(${Math.round(box.x - n.tx + disc / 2)}px, ${Math.round(box.y - n.ty + disc / 2)}px)`;
      n.tag.dataset.side = n.side;
      n.el.toggleAttribute('data-crowded', !side);
    }
    for (const seat of plan.querySelectorAll('.room-seat')) {
      const p = toPx({ x: ZONE_SEATS[seat.dataset.role][0], y: ZONE_SEATS[seat.dataset.role][1] });
      const s = { x: p.x - 36, y: p.y - 10, w: 72, h: 38 };
      const empty = !shown().some(n => n.role === seat.dataset.role);
      seat.classList.toggle('on', layout === 'surround' && empty && !boxes.some(b => hits(s, b)));
    }
  }

  // ---------------------------------------------------------------- floor plan

  function drawPlan() {
    const { w, h, cx, cy, rx, ry, scale, you } = room;
    const n = v => v.toFixed(1);
    const inner = you + 8;
    // From the middle along an angle of the room to the wall. Angles belong to the room's own square, so the areas here
    // are exactly those of roleForPosition, whatever shape the window has.
    const ray = angle => {
      const a = angle * Math.PI / 180, dx = Math.sin(a) * rx, dy = -Math.cos(a) * ry;
      const t = Math.min(dx > 1e-6 ? (w - cx) / dx : dx < -1e-6 ? -cx / dx : Infinity,
        dy > 1e-6 ? (h - cy) / dy : dy < -1e-6 ? -cy / dy : Infinity);
      const d = Math.hypot(dx, dy);
      return { x: cx + dx * t, y: cy + dy * t, ix: cx + dx / d * inner, iy: cy + dy / d * inner };
    };
    const corners = [[w, 0], [w, h], [0, h], [0, 0]].map(([x, y]) => ({
      x, y, angle: (Math.atan2((x - cx) / rx, -(y - cy) / ry) * 180 / Math.PI + 360) % 360,
    }));
    const zones = ZONES.map(({ role, from, to }) => {
      const a = ray(from), b = ray(to);
      const between = corners.filter(c => c.angle > from && c.angle < to).sort((p, q) => p.angle - q.angle);
      const path = [a, ...between, b].map(p => `L${n(p.x)} ${n(p.y)}`).join('');
      return `<path class="room-zone" data-role="${role}" d="M${n(a.ix)} ${n(a.iy)}${path}L${n(b.ix)} ${n(b.iy)}A${n(inner)} ${n(inner)} 0 0 0 ${n(a.ix)} ${n(a.iy)}Z"/>`;
    });
    const lines = ZONES.map(({ from }) => ray(from)).map(p => `M${n(p.ix)} ${n(p.iy)}L${n(p.x)} ${n(p.y)}`);
    const seats = Object.entries(ZONE_SEATS).map(([role, [x, y]]) => {
      const p = toPx({ x, y });
      return `<g class="room-seat" data-role="${role}" transform="translate(${n(p.x)} ${n(p.y)})"><circle r="4.5"/><text y="24">${roleName(role)}</text></g>`;
    });
    const screen = clamp(w * 0.34, 96, 340);
    const board = Math.round(clamp(room.short * 0.062, 22, 40)), long = board * 9;
    const joints = [0.12, 0.62, 0.34, 0.84, 0.5].map((at, i) => `M${i * board} ${n(at * long)}h${board}`).join('');
    const boards = [0, 1, 2, 3, 4].map(i => `M${i * board} 0v${long}`).join('');
    plan.setAttribute('viewBox', `0 0 ${w} ${h}`);
    plan.innerHTML = `
      <pattern id="room-boards" width="${board * 5}" height="${long}" patternUnits="userSpaceOnUse" x="${n(cx - board / 2)}"><path d="${boards}${joints}"/></pattern>
      <rect class="room-floor" width="${w}" height="${h}" fill="url(#room-boards)"/>
      <g class="room-zones">${zones.join('')}<path class="room-lines" d="${lines.join('')}"/></g>
      ${seats.join('')}
      <g class="room-screen"><path d="M${n(cx - screen / 2)} 11H${n(cx + screen / 2)}"/><text x="${n(cx)}" y="31">Screen</text></g>
      <g class="room-you" transform="translate(${n(cx)} ${n(cy)})">
        <g transform="scale(${scale.toFixed(3)})"><path d="M-21 4C-21-5-13-8 0-8S21-5 21 4 13 12 0 12-21 12-21 4Z"/><circle cy="-2" r="9.5"/></g>
        <text y="${n(you + 13)}">You</text>
      </g>`;
  }

  // ---------------------------------------------------------------- devices

  function addNode(d) {
    const button = make('button', 'room-device');
    button.type = 'button';
    button.innerHTML = `<span class="room-ghost"></span><span class="room-disc"></span>
      <span class="room-tag"><span class="room-name"></span><span class="room-what"></span></span>`;
    const n = {
      d: {}, el: button, ghost: button.children[0], disc: button.children[1], tag: button.children[2],
      name: button.querySelector('.room-name'), what: button.querySelector('.room-what'),
      pos: { x: 0, y: 0 }, role: 'all', side: 'below', tagSize: null, gone: false,
      px: null, py: null, tx: 0, ty: 0, power: 0, lag: 0, phase: nodes.size * 1.7,
    };
    button.addEventListener('pointerdown', e => grab(n, e));
    button.addEventListener('pointermove', e => { if (drag?.node === n && e.pointerId === drag.pointer) pull(e); });
    button.addEventListener('pointerup', e => { if (drag?.node === n && e.pointerId === drag.pointer) letGo(); });
    button.addEventListener('pointercancel', e => { if (drag?.node === n && e.pointerId === drag.pointer) putBack(); });
    button.addEventListener('keydown', e => key(n, e));
    button.addEventListener('click', e => {
      e.stopPropagation();
      if (n.dragged) { n.dragged = false; return; } // the click that ends every drag
      handlers.onselect?.(n.d.id);
    });
    stage.append(button);
    nodes.set(d.id, n);
    return n;
  }

  // The session has the last word (a role can also be chosen by hand). Only while a device is being moved its place
  // decides; one that was made the bass stays the bass wherever it stands.
  const inHand = n => n === keyed || (n === drag?.node && drag.moved);
  const roleOf = n => (layout !== 'surround' ? 'all' : n.d.role === 'sub' ? 'sub'
    : inHand(n) || !n.d.role ? roleForPosition(n.pos) : n.d.role);

  function update(next, { layout: wanted = layout, selected: chosen = null, ahead: by = 0 } = {}) {
    layout = wanted;
    ahead = by;
    selected = chosen;
    devices = next;
    root.dataset.layout = layout;
    let again = false; // something that needs a new arrangement
    for (const [id, n] of nodes) {
      if (n.gone || next.some(d => d.id === id)) continue;
      if (drag?.node === n) drag = null;
      n.gone = again = true;
      n.el.dataset.gone = '';
      n.el.tabIndex = -1;
      setTimeout(() => { if (n.gone) { n.el.remove(); if (nodes.get(id) === n) nodes.delete(id); wake(); } }, 260);
    }
    const homeless = [];
    for (const d of next) {
      const n = nodes.get(d.id) || addNode(d);
      if (n.gone) { n.gone = false; delete n.el.dataset.gone; n.el.tabIndex = 0; again = true; }
      const was = n.d;
      n.d = d;
      if (was.id == null) again = true;
      if (was.color !== d.color) n.el.style.setProperty('--device', d.color);
      if (was.kind !== d.kind) n.disc.innerHTML = glyph(d.kind);
      n.el.dataset.state = d.state;
      n.el.toggleAttribute('data-muted', isMuted(d));
      n.el.toggleAttribute('data-selected', d.id === selected);
      if (drag?.node === n) continue; // the finger knows better
      const pos = placed(d) ? { x: clamp(d.x, -1, 1), y: clamp(d.y, -1, 1) } : null;
      if (!pos && was.id == null) homeless.push(n);
      else if (pos && (pos.x !== n.pos.x || pos.y !== n.pos.y)) { n.pos = pos; again = true; }
    }
    for (const n of homeless) {
      n.pos = freeSpot(shown().filter(o => !homeless.includes(o) || o.settled).map(o => o.pos));
      n.settled = true;
      queueMicrotask(() => handlers.onmove?.(n.d.id, n.pos)); // after this update: the answer is another one
    }
    if (words()) again = true;
    if (again) arrange(); else wake();
  }

  const isMuted = d => (d.original ? !ahead : !!d.muted);

  // A device that keeps to the clock but was never tuned may still be heard late, and its name says so. Only where there
  // is something to line it up with.
  function statusOf(d, several) {
    if (d.original) return ahead ? `${ahead} ms ahead` : 'Volume at zero';
    if (d.muted && ['ok', 'late', 'syncing'].includes(d.state)) return 'Muted';
    return STATUS[d.state] || (several && !d.tuned ? 'Not tuned yet' : '');
  }

  // Everything written next to the devices. Returns true when a name changed its size.
  function words() {
    let changed = false;
    const several = !ahead && shown().filter(n => n.d.state === 'ok' && !isMuted(n.d)).length > 1;
    for (const n of shown()) n.role = roleOf(n);
    const roles = audibleRoles(shown().map(n => ({ ...n.d, role: n.role })));
    for (const n of shown()) {
      const { d } = n;
      n.zones = roleZones(n.role, { roles });
      n.words = roleName(n.role, { roles });
      const status = statusOf(d, several);
      const surround = layout === 'surround';
      const what = surround && (inHand(n) || !status || (d.state === 'ok' && !d.original && !d.muted)) ? n.words : status;
      if (n.name.textContent !== d.name) { n.name.textContent = d.name; changed = true; n.tagSize = null; }
      if (n.what.textContent !== what) { n.what.textContent = what; changed = true; n.tagSize = null; }
      const where = roleName(roleForPosition(n.pos)).toLowerCase();
      const label = `${d.name}${d.self ? ' (this device)' : ''}, stands ${where}`
        + (layout === 'surround' ? `, plays ${n.words.toLowerCase()}` : '') + (status ? `, ${status.toLowerCase()}` : '');
      if (n.el.getAttribute('aria-label') !== label) n.el.setAttribute('aria-label', label);
      n.el.setAttribute('aria-pressed', String(d.id === selected));
    }
    light();
    return changed;
  }

  // The areas a device in the hand would play for: its own clearly, the ones it covers for others faintly.
  function light() {
    const n = layout === 'surround' ? shown().find(inHand) : null;
    root.toggleAttribute('data-placing', !!n);
    for (const zone of plan.querySelectorAll('.room-zone')) {
      const { role } = zone.dataset;
      if (n) zone.style.setProperty('--device', n.d.color);
      zone.classList.toggle('on', n?.role === role);
      zone.classList.toggle('also', !!n && n.role !== role && n.zones.includes(role));
    }
  }

  // ---------------------------------------------------------------- moving

  function grab(n, e) {
    if (e.button || drag || !room) return;
    n.el.setPointerCapture(e.pointerId);
    const box = root.getBoundingClientRect();
    drag = {
      node: n, pointer: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false, from: { ...n.pos }, role: n.role,
      dx: n.px - (e.clientX - box.left), dy: n.py - (e.clientY - box.top),
    };
  }

  function pull(e) {
    const n = drag.node;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < (e.pointerType === 'touch' ? 7 : 4)) return;
      drag.moved = true;
      n.dragged = true;
      n.el.dataset.held = '';
    }
    const box = root.getBoundingClientRect();
    const p = inside({ x: e.clientX - box.left + drag.dx, y: e.clientY - box.top + drag.dy });
    n.px = n.tx = p.x; n.py = n.ty = p.y;
    moveTo(n, toRoom(p.x, p.y));
    if (room) placeNames();
    wake();
  }

  function moveTo(n, pos) {
    const before = n.role;
    n.pos = pos;
    words();
    if (n.role === before) return;
    spoken.textContent = `${n.d.name}: ${n.words}`;
    handlers.onrole?.(n.d.id, n.role);
  }

  function letGo() {
    const { node: n, moved } = drag;
    // Safari does not focus a clicked button, and the arrow keys need it. Elsewhere it already is.
    if (document.activeElement !== n.el) n.el.focus({ preventScroll: true });
    if (!moved) { drag = null; return; }
    const p = nearestFree({ x: n.tx, y: n.ty }, shown().filter(o => o !== n).map(o => ({ x: o.tx, y: o.ty })));
    const pos = toRoom(p.x, p.y);
    moveTo(n, pos);
    settle(n);
    handlers.onmove?.(n.d.id, pos);
  }

  function putBack() {
    const { node: n, moved, from } = drag;
    if (moved) moveTo(n, from);
    settle(n);
  }

  function settle(n) {
    drag = null;
    delete n.el.dataset.held;
    setTimeout(() => { n.dragged = false; }, 0); // no click follows when the browser took the pointer away
    words();
    arrange();
  }

  const STEPS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  function key(n, e) {
    if (e.key === 'Escape' && drag?.node === n) { e.preventDefault(); putBack(); return; }
    const dir = STEPS[e.key];
    if (!dir || drag || !room || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const step = e.shiftKey ? 60 : 20;
    const others = shown().filter(o => o !== n);
    // Over anything in the way: it keeps going in the same direction until there is space.
    for (let i = 1; i < 80; i++) {
      const p = inside({ x: n.tx + dir[0] * step * i, y: n.ty + dir[1] * step * i });
      if (Math.hypot(p.x - n.tx, p.y - n.ty) < 1) return;
      if (others.some(o => Math.hypot(o.tx - p.x, o.ty - p.y) < room.gap)) continue;
      if (Math.hypot(p.x - room.cx, p.y - room.cy) < room.you + room.disc / 2) continue;
      keyed = n;
      clearTimeout(keyTimer);
      keyTimer = setTimeout(() => { keyed = null; if (words()) arrange(); }, 1500);
      const pos = toRoom(p.x, p.y);
      moveTo(n, pos);
      arrange();
      handlers.onmove?.(n.d.id, pos);
      return;
    }
  }

  // ---------------------------------------------------------------- light

  const past = { t: new Float64Array(HISTORY), v: new Float32Array(HISTORY), i: 0 };
  const waves = [];             // times at which a beat left the devices, all of them at once
  let glow = 0, lowMean = 0, lowTop = 0.1, rmsTop = 0.05;
  const sprites = new Map();

  function listen(t, dt) {
    const l = calm.matches ? null : handlers.levels?.();
    const rms = l?.rms || 0, low = l?.low || 0;
    // Quietly mastered music shall breathe as deeply as loud music: measured against its own recent maximum.
    rmsTop = Math.max(0.05, rms, rmsTop * Math.exp(-dt / 8000));
    lowTop = Math.max(0.1, low, lowTop * Math.exp(-dt / 8000));
    const want = rms < 0.002 ? 0 : 0.6 * rms / rmsTop + 0.4 * low / lowTop;
    glow += (want - glow) * (1 - Math.exp(-dt / (want > glow ? 25 : 160)));
    past.i = (past.i + 1) % HISTORY;
    past.t[past.i] = t; past.v[past.i] = glow;
    // A wave leaves on every clear beat, and now and then when music has none.
    const since = t - (waves.at(-1) ?? 0);
    const beat = low / lowTop > lowMean + 0.25 && since > 340;
    lowMean += (low / lowTop - lowMean) * (1 - Math.exp(-dt / 120));
    if (!calm.matches && (beat || (want > 0.15 && since > 1500))) waves.push(t);
    while (waves.length && t - waves[0] > WAVE_LIFE + 400) waves.shift();
  }

  // The level a while ago: what a device that is behind shows now.
  function glowAt(t) {
    for (let k = 0; k < HISTORY; k++) {
      const i = (past.i - k + HISTORY) % HISTORY;
      if (past.t[i] <= t) return past.v[i];
    }
    return 0;
  }

  // How far a device is out of step, in ms. One that is syncing wanders; when it is in sync this falls to nothing and
  // its light and waves slide into those of the others.
  function lagOf(n, t) {
    if (calm.matches || n.gone || n.d.original) return 0;
    if (n.d.state === 'syncing' || n.d.state === 'joining') return 190 + 110 * Math.sin(t / 420 + n.phase);
    return n.d.state === 'late' ? 130 : 0;
  }

  function frame(t) {
    raf = 0;
    if (!room) return;
    if (t - last < 12) { raf = requestAnimationFrame(frame); return; } // 60 a second are plenty, also on faster screens
    if (devicePixelRatio !== room.ratio) { measure(); return; } // moved to another screen
    const dt = Math.min(100, t - last || 16);
    last = t;
    listen(t, dt);
    let moving = false;
    const follow = 1 - Math.exp(-dt / 70);
    for (const n of nodes.values()) {
      const far = Math.hypot(n.tx - n.px, n.ty - n.py);
      if (far > 0.3) { n.px += (n.tx - n.px) * follow; n.py += (n.ty - n.py) * follow; moving = true; } else { n.px = n.tx; n.py = n.ty; }
      const sounding = !n.gone && !isMuted(n.d) && ['ok', 'late', 'syncing', 'joining'].includes(n.d.state);
      const power = sounding ? (0.45 + 0.55 * (n.d.gain ?? 1)) * (n.d.state === 'joining' ? 0.5 : 1) : 0;
      n.power += (power - n.power) * (calm.matches ? 1 : 1 - Math.exp(-dt / 220));
      if (Math.abs(power - n.power) > 0.004) moving = true;
      const lag = lagOf(n, t);
      n.lag += (lag - n.lag) * (1 - Math.exp(-dt / 260));
      if (lag || n.lag > 1) moving = true; else n.lag = 0;
      write(n, t);
    }
    paint(t);
    if (moving || drag?.moved || waves.length || glow > 0.004) raf = requestAnimationFrame(frame);
    else if (handlers.levels && !calm.matches) poll = setTimeout(rest, 250);
  }

  // Nothing moves: only look now and then whether the music is back.
  function rest() {
    poll = 0;
    if ((handlers.levels()?.rms || 0) >= 0.002) wake();
    else if (seen && !document.hidden) poll = setTimeout(rest, 250);
  }

  function write(n, t) {
    const at = `translate(${(n.px - room.disc / 2).toFixed(1)}px, ${(n.py - room.disc / 2).toFixed(1)}px)`;
    if (at !== n.at) n.el.style.transform = n.at = at;
    // Its own second outline, swinging around it, is the picture of being out of step.
    const swing = n.lag / 190 * 5 * room.scale, turn = n.d.state === 'late' ? 0.6 : t / 300 + n.phase;
    const ghost = n.lag ? `translate(${(Math.cos(turn) * swing).toFixed(1)}px, ${(Math.sin(turn) * swing).toFixed(1)}px)` : '';
    if (ghost !== n.ghostAt) {
      n.ghost.style.transform = n.ghostAt = ghost;
      n.ghost.style.opacity = Math.min(1, n.lag / 60).toFixed(2);
    }
  }

  function paint(t) {
    const { w, h, disc, short, cx, cy, you } = room;
    pen.clearRect(0, 0, w, h);
    pen.globalCompositeOperation = 'lighter'; // light adds up where two devices meet
    const all = [...nodes.values()].filter(n => n.power > 0.004);
    const crowd = 1 / Math.sqrt(Math.max(1, all.length / 3));
    const reach = short * 0.52 * (0.35 + 0.65 * crowd);
    for (const n of all) {
      const g = calm.matches || n.d.original ? 0.45 : glowAt(t - n.lag); // the original breathes at another moment
      n.now = g;
      const r = reach * (0.8 + 0.45 * g) * (0.6 + 0.4 * n.power);
      pen.globalAlpha = (0.42 + 0.5 * g) * n.power;
      pen.drawImage(sprite(n.d.color), n.px - r, n.py - r, r * 2, r * 2);
    }
    pen.lineCap = 'round';
    for (const n of all) {
      pen.strokeStyle = n.d.color;
      for (const start of waves) {
        // The original has sent out the same beat already: its ring is that much further on its way.
        const since = t - start - n.lag, p = (since + (n.d.original ? ahead : 0)) / WAVE_LIFE;
        if (since <= 0 || p >= 1) continue;
        pen.globalAlpha = 0.5 * (1 - p) ** 2 * n.power * (0.45 + 0.55 * crowd) * Math.min(1, since / 90);
        pen.lineWidth = 2 - p;
        pen.beginPath();
        pen.arc(n.px, n.py, disc / 2 + p * short * 0.6, 0, 7);
        pen.stroke();
      }
      // What reaches you from there, on your side facing it.
      const a = Math.atan2(n.py - cy, n.px - cx);
      pen.globalAlpha = (0.35 + 0.65 * n.now) * n.power;
      pen.lineWidth = 3;
      pen.beginPath();
      pen.arc(cx, cy, you - 6, a - 0.2, a + 0.2);
      pen.stroke();
    }
    pen.globalAlpha = 1;
  }

  // The glow of one colour, drawn once. A little noise in it: on a dark floor a plain gradient shows rings.
  function sprite(color) {
    if (sprites.has(color)) return sprites.get(color);
    const size = 256, half = size / 2;
    const c = Object.assign(document.createElement('canvas'), { width: size, height: size });
    const g = c.getContext('2d');
    g.fillStyle = color;
    g.fillRect(0, 0, 1, 1);
    const [red, green, blue] = g.getImageData(0, 0, 1, 1).data;
    // Chalk is twice as bright as coral. Dimmed a little, all lights look alike and names stay readable on them.
    const strength = 225 - 110 * (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
    const image = g.createImageData(size, size);
    for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i += 4) {
      const d = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
      image.data[i] = red; image.data[i + 1] = green; image.data[i + 2] = blue;
      image.data[i + 3] = d >= 1 ? 0 : strength * (1 - d) ** 2.4 + Math.random();
    }
    g.putImageData(image, 0, 0);
    sprites.set(color, c);
    return c;
  }

  // ---------------------------------------------------------------- life

  function wake() {
    clearTimeout(poll);
    poll = 0;
    if (!raf && room && seen && !document.hidden) raf = requestAnimationFrame(frame);
  }
  function sleep() {
    cancelAnimationFrame(raf);
    clearTimeout(poll);
    raf = poll = 0;
  }
  const onVisible = () => (document.hidden ? sleep() : wake());
  const onCalm = () => { waves.length = 0; arrange(true); };
  const onFloor = () => handlers.onselect?.(null);
  document.addEventListener('visibilitychange', onVisible);
  calm.addEventListener('change', onCalm);
  root.addEventListener('click', onFloor);
  const sizes = new ResizeObserver(measure);
  sizes.observe(root);
  const sight = new IntersectionObserver(entries => { seen = entries.at(-1).isIntersecting; if (seen) wake(); else sleep(); });
  sight.observe(root);
  document.fonts?.ready.then(() => { // names are wider or narrower in the real font
    for (const n of nodes.values()) n.tagSize = null;
    if (!dead) arrange();
  });
  let dead = false;

  return {
    update,
    destroy() {
      dead = true;
      sleep();
      clearTimeout(keyTimer);
      sizes.disconnect();
      sight.disconnect();
      document.removeEventListener('visibilitychange', onVisible);
      calm.removeEventListener('change', onCalm);
      room = null;
      root.remove();
    },
  };
}

function make(tag, className) {
  const e = document.createElement(tag);
  e.className = className;
  return e;
}

function glyph(kind) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[kind] || GLYPHS.phone}</svg>`;
}
