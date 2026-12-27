// The picture of the start page on a wide screen: six devices on a dark table, seen by one camera. Their screens are the only lamps.
// They start out of step, find each other, and a ring of light runs through all of them. Everything is drawn here: no pictures.
//
//   tableWide(stage) → { typed(n), joined(), opened(), near(yes), destroy() }      stage: an empty .tw (css/table.css)
import { DEVICES, clock, isCalm } from './together.js';

export function tableWide(stage) {
  const calm = isCalm();
  const RAD = Math.PI / 180;
  const TILT = 50, TURN = -24;      // the camera: how far the table leans back, how far it is turned
  const LENS = 150;                 // and how far away it is, in u (.stage: perspective)
  const LEAN = 20;                  // the lid of the laptop, degrees behind upright
  const NOTE = -24, ROUND = 1.42, REST = .44; // the notehead: tilt, width to height, size between two breaths (js/ui/sat-view.js)
  const CHALK = DEVICES[0].color;
  const LIT = 146;                  // the one light stands behind on the left; walls that look this way (0 right, 90 us, 180 left) throw it back to us

  // Bodies in u. All in one scale, about .166 u to the millimetre. h is the depth on the table, t the thickness.
  const KINDS = {
    phone: { w: 11.9, h: 24.6, r: 2.05, t: 1.3, rim: .12, bezel: .5 },
    tablet: { w: 31, h: 21.8, r: 2.2, t: .95, rim: .12, bezel: 1.28 },
    laptop: { w: 40, h: 25.8, r: 1.4, t: .9, rim: .1, bezel: .6, lid: 25.2, chin: 1.5 },
  };
  // Where they lie, in the order of DEVICES. X and Y are measured from the middle of the camera on the table, X to the right,
  // Y towards us; n is how far the device is turned from facing us. big and small are the letter sizes on its screen.
  const SPOTS = [
    { X: 15.6, Y: -7.6, n: 13, big: 4.6, small: 1.15 },
    { X: -14.2, Y: 7, n: -14, big: 2.85, small: .76, split: true },
    { X: -16, Y: -28, n: 27, big: 3.35, small: .76 },
    { X: 14.2, Y: 37.6, n: 5, big: 4, small: 1.02 },
    { X: -11.6, Y: 37.6, n: 16, big: 3.5, small: .76 },
    { X: 26.8, Y: 18.4, n: -73, big: 3.25, small: .76 },
  ];
  const BACK_TO_FRONT = [0, 2, 1, 5, 4, 3];

  const make = (cls, parent, css = '', tag = 'div') => {
    const el = document.createElement(tag);
    el.className = cls;
    el.style.cssText = css;
    parent.append(el);
    return el;
  };
  const rgba = (hex, a) => `rgb(${parseInt(hex.slice(1, 3), 16)} ${parseInt(hex.slice(3, 5), 16)} ${parseInt(hex.slice(5, 7), 16)} / ${(+a).toFixed(3)})`;
  const turned = (x, y, deg) => [x * Math.cos(deg * RAD) - y * Math.sin(deg * RAD), x * Math.sin(deg * RAD) + y * Math.cos(deg * RAD)];
  // How much a wall that looks this way has of the light.
  const facing = (angle, power) => Math.max(0, Math.cos((angle - LIT) * RAD)) ** power;
  const box = (w, h, r) => `left:${-w / 2}em;top:${-h / 2}em;width:${w}em;height:${h}em;border-radius:${r}em;`;

  const planes = [];
  const plane = cls => { const p = make(`plane ${cls}`, stage); planes.push(p); return p; };

  const all = DEVICES.map((d, i) => {
    const spot = SPOTS[i], size = KINDS[d.kind];
    const [x, y] = turned(spot.X, spot.Y, -TURN);
    return { ...d, ...spot, size, i, x, y, r: spot.n - TURN, dist: Math.hypot(spot.X - SPOTS[0].X, spot.Y - SPOTS[0].Y), tints: [] };
  });

  // ---------------------------------------------------------------- the table and the light on it
  const table = plane('table');
  // The part of the table any light reaches, in u from the middle of the camera. All the light on it is one canvas with 5 points to the
  // u: it is soft anyway, and one small picture stretched over the table costs a fraction of six large layers.
  const LAND = { x: -66, y: -80, w: 134, h: 132, k: 5 };
  const land = `left:${LAND.x}em;top:${LAND.y}em;width:${LAND.w}em;height:${LAND.h}em;`;
  const lamp = make('lamp', table, land, 'canvas');
  lamp.width = LAND.w * LAND.k;
  lamp.height = LAND.h * LAND.k;
  const glow = lamp.getContext('2d');
  const shades = (g, x, stops) => { for (const [at, a] of stops) x.addColorStop(at, rgba(g, a)); return x; };
  for (const d of all) d.pool = pool(d);
  const [floodX, floodY] = turned(all[0].X - 1, all[0].Y + 7, -TURN);
  const flood = shades(CHALK, glow.createRadialGradient(0, 0, 0, 0, 0, 30), [[0, .66], [.3, .42], [.6, .17], [.82, .045], [1, 0]]);
  const ring = make('ring', table, `${box(70, 70, 35)}background:radial-gradient(closest-side, transparent 74%, ${rgba(CHALK, .05)} 88%, ${rgba(CHALK, .2)} 98%, ${rgba(CHALK, .8)} 99.1%, ${rgba(CHALK, .8)} 99.5%, transparent 100%)`);
  // The wood lies over the light, so the light falls on it: dark lines take some of it away, a few pale ones give some back. The faint
  // light under them is no lamp, only so much that the wood is there at all when every screen is dark.
  make('wood', table, `${land}background:url("${grain()}") -18em -38em / 84em 42em,`
    + `radial-gradient(circle 62em at ${-LAND.x}em ${-LAND.y}em, ${rgba(CHALK, .055)}, ${rgba(CHALK, .03)} 45%, transparent)`);
  make('calm', stage);

  // The light one screen throws on the table, painted once. Every frame only decides how much of it there is.
  function pool(d) {
    const { k } = LAND, { w, h, r } = d.size, c = d.color, flat = d.kind !== 'laptop';
    const far = flat ? Math.hypot(w, h) / 2 + 34 : 69;
    const x0 = Math.floor(Math.max(LAND.x, d.x - far) * k) / k, y0 = Math.floor(Math.max(LAND.y, d.y - far) * k) / k;
    const art = document.createElement('canvas');
    art.width = Math.ceil((Math.min(LAND.x + LAND.w, d.x + far) - x0) * k);
    art.height = Math.ceil((Math.min(LAND.y + LAND.h, d.y + far) - y0) * k);
    const g = art.getContext('2d');
    const away = flat ? 4000 : 0; // the body itself is painted outside the picture, only its glow falls into it
    g.translate((d.x - x0) * k - away, (d.y - y0) * k);
    g.rotate(d.r * RAD);
    g.scale(k, k);
    if (flat) {
      // It lights the wood all around it: bright at the edge, and falling off the way light does, not in one soft blob.
      g.shadowOffsetX = away;
      for (const [blur, spread, a] of [[34, 5.9, .17], [17, 3.1, .36], [6, 1, .64], [1.3, .1, .66]]) {
        g.shadowBlur = blur * k;
        g.shadowColor = rgba(c, a);
        g.beginPath();
        g.roundRect(-w / 2 - spread, -h / 2 - spread, w + 2 * spread, h + 2 * spread, r + spread);
        g.fill();
      }
    } else {
      // The lid stands, so its light falls forward, in front of the keyboard. Behind it the table stays dark.
      g.translate(0, 12);
      g.scale(1, .84);
      g.fillStyle = shades(c, g.createRadialGradient(0, 0, 0, 0, 0, 57), [[0, .6], [.28, .41], [.55, .19], [.8, .05], [1, 0]]);
      g.fillRect(-57, -57, 114, 114);
    }
    return { art, x: Math.round((x0 - LAND.x) * k), y: Math.round((y0 - LAND.y) * k) };
  }

  // ---------------------------------------------------------------- the devices
  const slices = [];
  for (const i of BACK_TO_FRONT) {
    const d = all[i];
    const body = make('dev', plane(''), `transform:translate3d(${d.x}em,${d.y}em,0) rotateZ(${d.r}deg)`);
    d.bodies = [body];
    shadow(d, body);
    walls(d, body);
    if (d.kind === 'laptop') laptop(d, body);
    else slab(d, body);
  }

  // It lies on the wood: black where it touches, soft further away, always away from the one light.
  function shadow(d, body) {
    const { w, h, r } = d.size;
    const [dx, dy] = turned(.42, .9, -d.n);
    const at = k => `${(dx * k).toFixed(2)}em ${(dy * k).toFixed(2)}em`;
    make('cast', body, `${box(w, h, r)}box-shadow:0 0 .3em .07em rgb(0 0 0 / .95),${at(.5)} .9em rgb(0 0 0 / .7),${at(1.7)} 3.2em rgb(0 0 0 / .5),${at(3.2)} 8em -1em rgb(0 0 0 / .42)`);
  }

  // Where a point of the table (X, Y as in SPOTS, z above it) lies in the window, in u from the middle of the camera.
  function seen(X, Y, z) {
    const near = LENS / (LENS - Y * Math.sin(TILT * RAD) - z * Math.cos(TILT * RAD));
    return [X * near, (Y * Math.cos(TILT * RAD) - z * Math.sin(TILT * RAD)) * near];
  }

  // The thickness: flat faces along the straight sides, six narrow ones round every corner. Only those that turn towards the camera
  // from where they stand are made.
  function walls(d, body) {
    const { w, h, r, t } = d.size;
    const metal = d.kind === 'laptop' ? 1.3 : 1;
    const add = (x, y, wide, a, spread, cls = '') => {
      const view = a + d.n;
      const [ox, oy] = turned(x, y, d.n), X = d.X + ox, Y = d.Y + oy, ax = Math.cos(view * RAD), ay = Math.sin(view * RAD);
      if (ay * (LENS * Math.sin(TILT * RAD) - Y) - ax * X <= 0) return null;
      const edge = v => rgba(CHALK, .1 + .82 * facing(v, 3));
      const tone = metal * (.62 + .8 * facing(view, 1.4));
      const grey = v => `rgb(${Math.round(v * tone)} ${Math.round(v * 1.03 * tone)} ${Math.round(v * 1.1 * tone)})`;
      const el = make(`wall ${cls}`, body, `width:${(wide * 1.012).toFixed(3)}em;height:${t}em;margin-left:${(-wide * .506).toFixed(3)}em;`
        + `transform:translate3d(${x.toFixed(3)}em,${y.toFixed(3)}em,${t}em) rotateZ(${a - 90}deg) rotateX(-90deg);`
        // one thin line where the rounded edge catches the light, metal below it, dark towards the table
        + `background:linear-gradient(90deg, ${edge(view + spread)}, ${edge(view - spread)}) 0 0 / 100% .1em no-repeat,`
        + `linear-gradient(${rgba(CHALK, .05 + .2 * facing(view, 2))}, transparent 42%), linear-gradient(${grey(58)}, ${grey(34)} 30%, ${grey(22)} 66%, ${grey(8)})`);
      make('bounce', el, `background:linear-gradient(0deg, ${rgba(d.color, d.kind === 'laptop' ? .2 : .42)}, ${rgba(d.color, .1)} 46%, transparent 82%)`);
      // Its two upper corners in the window: measure() takes it out while both lie beyond the right or the lower edge.
      const ends = [-1, 1].map(side => seen(X - ay * side * wide / 2, Y + ax * side * wide / 2, t));
      slices.push({ el, right: Math.min(ends[0][0], ends[1][0]), down: Math.min(ends[0][1], ends[1][1]) });
      return el;
    };
    const X = w / 2 - r, Y = h / 2 - r;
    const front = add(0, h / 2, 2 * X, 90, 0, 'side');
    const left = add(-w / 2, 0, 2 * Y, 180, 0, 'side');
    const right = add(w / 2, 0, 2 * Y, 0, 0, 'side');
    add(0, -h / 2, 2 * X, 270, 0, 'side');
    for (const [cx, cy, from] of [[X, Y, 0], [-X, Y, 90], [-X, -Y, 180], [X, -Y, 270]]) {
      for (let k = 0; k < 6; k++) {
        const a = from + 7.5 + 15 * k;
        add(cx + r * .997 * Math.cos(a * RAD), cy + r * .997 * Math.sin(a * RAD), 2 * r * Math.tan(7.5 * RAD), a, 7.5);
      }
    }
    if (d.kind === 'phone') {
      // Along the left wall one reads from the top of the phone down, along the right wall from the bottom up.
      if (left) for (const [at, long] of [[4.6, 1.3], [7.2, 1.95], [9.7, 1.95]]) make('key', left, `left:${at - r}em;width:${long}em`);
      if (right) make('key', right, `right:${7.4 - r}em;width:3em`);
      if (front) { make('port', front); make('holes', front, 'left:1.35em'); make('holes', front, 'right:1.35em'); }
    }
    if (d.kind === 'laptop' && front) make('notch', front);
  }

  // The bright line around a face: strongest towards the light, gone on the far side, a trace of it coming back.
  function rimmed(n) {
    return `background:linear-gradient(${(150 - n).toFixed(1)}deg, ${rgba(CHALK, .95)}, ${rgba(CHALK, .42)} 14%, #34373c 38%, #17181b 74%, #45484d)`;
  }

  // Phone and tablet: metal rim, black glass, the screen in it.
  function slab(d, body) {
    const { w, h, r, t, rim, bezel } = d.size;
    const face = make('face', body, `${box(w, h, r)}transform:translateZ(${t}em);${rimmed(d.n)}`);
    make('glass', face, `inset:${rim}em;border-radius:${r - rim}em;background:linear-gradient(${150 - d.n}deg, #1c1e21, #08090a 22%, #050506 80%, #0d0e10)`);
    const inset = rim + bezel;
    screen(d, face, `inset:${inset}em;border-radius:${(r - inset).toFixed(2)}em`, w - 2 * inset, h - 2 * inset);
    if (d.kind === 'phone') make('island', face);
    else make('lens', face, `top:${(inset - .3) / 2}em`);
    edges(d, face, w, h, r);
  }

  // The app's playing screen, drawn in u. sw and sh are its size.
  function screen(d, parent, place, sw, sh) {
    const c = d.color;
    d.bloom = make('bloom', parent, `${place};box-shadow:0 0 .5em .03em ${rgba(c, .5)},0 0 3.4em .2em ${rgba(c, .16)}`);
    // Half the height of the note that just reaches all four corners.
    const reach = (px, py) => Math.hypot((px * Math.cos(NOTE * RAD) + py * Math.sin(NOTE * RAD)) / ROUND, py * Math.cos(NOTE * RAD) - px * Math.sin(NOTE * RAD));
    const tube = make('tube', parent, `${place.replace(/border-radius.*/, '')}width:${sw}em;height:${sh}em`, 'canvas');
    d.tube = { el: tube, pen: tube.getContext('2d'), w: sw, h: sh, round: d.size.r - d.size.rim - d.size.bezel, b: Math.max(reach(sw / 2, sh / 2), reach(-sw / 2, sh / 2)),
      deep: blend(c, .34), mid: blend(c, .68), head: c, k: 0, drawn: '' };
    d.screen = make('screen', parent, place);
    d.words = make('words', d.screen);
    make('line', d.words, `height:${d.kind === 'phone' ? .13 : .17}em`, 'i');
    const name = make('name', d.words, `font-size:${d.big}em`, 'p');
    for (const part of d.split ? d.name.split(' ') : [d.name]) make('', name, '', 'span').textContent = part;
    make('under', d.words, `font-size:${d.small}em`, 'p').textContent = 'In sync with 5 others';
    // One soft reflection, the same light on every glass; it slides when the camera moves.
    const angle = 118 - d.n, long = 1.9 * (sw * Math.abs(Math.sin(angle * RAD)) + sh * Math.abs(Math.cos(angle * RAD)));
    const at = part => `calc(50% + ${((part - .5) * long).toFixed(2)}em)`;
    d.sheen = make('sheen', d.screen, `background:linear-gradient(${angle}deg, transparent ${at(.33)}, ${rgba(CHALK, .035)} ${at(.4)}, ${rgba(CHALK, .12)} ${at(.48)}, ${rgba(CHALK, .05)} ${at(.56)}, transparent ${at(.66)})`, 'i');
  }

  // color-mix(in oklab, colour part, #08080A), as the app mixes its two darker tones, worked out once for the canvas.
  function blend(hex, part) {
    const cones = code => {
      const [r, g, b] = [1, 3, 5].map(i => parseInt(code.slice(i, i + 2), 16) / 255).map(v => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4));
      return [.4122214708 * r + .5363325363 * g + .0514459929 * b, .2119034982 * r + .6806995451 * g + .1073969566 * b, .0883024619 * r + .2817188376 * g + .6299787005 * b].map(Math.cbrt);
    };
    const dark = cones('#08080A');
    const [l, m, s] = cones(hex).map((v, i) => (v * part + dark[i] * (1 - part)) ** 3);
    const back = [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s];
    return `rgb(${back.map(v => Math.max(0, Math.min(1, v))).map(v => Math.round(255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055))).join(' ')})`;
  }

  // The note in one picture: the corners it does not reach, its outer tone, itself, and the dark of a screen that is off.
  function drawTube(tube, level, power) {
    const state = `${level.toFixed(3)} ${power.toFixed(3)}`;
    if (!tube.k || state === tube.drawn) return;
    tube.drawn = state;
    const { pen: g, k, w, h, b } = tube;
    const note = (paint, size) => {
      g.fillStyle = paint;
      g.beginPath();
      g.ellipse(0, 0, b * ROUND * size, b * size, NOTE * RAD, 0, 2 * Math.PI);
      g.fill();
    };
    g.setTransform(k, 0, 0, k, tube.el.width / 2, tube.el.height / 2);
    g.fillStyle = tube.deep;
    g.fillRect(-w, -h, 2 * w, 2 * h);
    note(tube.mid, REST + .14 + .47 * level);
    note(tube.head, REST + (1 - REST) * level);
    if (power < .999) {
      g.globalAlpha = 1 - power;
      g.fillStyle = tube.off;
      g.fillRect(-w, -h, 2 * w, 2 * h);
      g.globalAlpha = 1;
    }
    // Round corners of its own, so nothing has to cut it to shape.
    g.globalCompositeOperation = 'destination-in';
    g.fill(tube.shape);
    g.globalCompositeOperation = 'source-over';
  }

  // Sizes that depend on the window: the pictures on the screens, and which walls lie outside it.
  function measure() {
    const u = parseFloat(getComputedStyle(stage).fontSize);
    if (!u || !innerWidth || !innerHeight) return;
    for (const d of all) {
      const { tube } = d;
      tube.k = u * Math.min(2, devicePixelRatio || 1);
      tube.el.width = Math.round(tube.w * tube.k);
      tube.el.height = Math.round(tube.h * tube.k);
      tube.shape = new Path2D();
      tube.shape.roundRect(-tube.w / 2, -tube.h / 2, tube.w, tube.h, tube.round);
      tube.off = tube.pen.createLinearGradient(0, -tube.h / 2, 0, tube.h / 2);
      tube.off.addColorStop(0, '#0B0C0E');
      tube.off.addColorStop(1, '#060607');
      tube.drawn = '';
    }
    // 3 u to spare: that is how far the camera can bring something in.
    for (const s of slices) s.el.hidden = s.right > 32 + 3 || s.down > innerHeight / u / 2 + 3;
  }

  // What the neighbours do to its edge, and the flash when the ring of light runs under it.
  function edges(d, face, w, h, r) {
    const near = all.filter(o => o !== d).map(o => ({ o, far: Math.hypot(o.X - d.X, o.Y - d.Y) })).sort((p, q) => p.far - q.far).slice(0, 2);
    const frame = (inset, wide, paint, more = '') => `<rect x="${inset}" y="${inset}" width="${(w - 2 * inset).toFixed(3)}" height="${(h - 2 * inset).toFixed(3)}" rx="${(r - inset).toFixed(3)}" fill="none" stroke="${paint}" stroke-width="${wide}" ${more}/>`;
    const svg = inside => {
      face.insertAdjacentHTML('beforeend', `<svg class="over" viewBox="0 0 ${w} ${h}">${inside}</svg>`);
      return face.lastElementChild;
    };
    for (const { o, far } of near) {
      const [dx, dy] = turned((o.X - d.X) / far, (o.Y - d.Y) / far, -d.n);
      const long = Math.abs(dx) * w / 2 + Math.abs(dy) * h / 2, id = `tint-${d.i}-${o.i}`;
      const end = k => [w / 2 + dx * long * k, h / 2 + dy * long * k].map(v => v.toFixed(2));
      const [x1, y1] = end(1), [x2, y2] = end(.12);
      const glow = `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">`
        + `<stop stop-color="${o.color}"/><stop offset="1" stop-color="${o.color}" stop-opacity="0"/></linearGradient>`;
      const from = Math.min(1, 24 / far);
      d.tints.push({ from: o.i, el: live(svg(glow + frame(.07, .14, `url(#${id})`, `opacity="${from.toFixed(2)}"`) + frame(.32, .4, `url(#${id})`, `opacity="${(from * .2).toFixed(2)}"`))) });
    }
    d.flash = live(svg(frame(.08, .16, CHALK) + frame(.34, .44, CHALK, 'opacity=".3"')));
  }

  function laptop(d, body) {
    const { w, h, r, t, rim, bezel, lid, chin } = d.size;
    const face = make('face', body, `${box(w, h, r)}transform:translateZ(${t}em);${rimmed(d.n)}`);
    const deck = make('deck', face, `inset:${rim}em;border-radius:${r - rim}em;background:linear-gradient(${150 - d.n}deg, #383b40, #25272b 40%, #191a1d)`);
    const { caps, glints } = keyboard(w - 2 * rim, h - 2 * rim);
    deck.innerHTML = caps;
    // The screen is a lamp over the keys: it lights the metal and the back edge of every key, less and less towards us.
    d.spill = live(make('spill', deck, `background:linear-gradient(${rgba(CHALK, .4)}, ${rgba(CHALK, .2)} 30%, ${rgba(CHALK, .07)} 68%, ${rgba(CHALK, .02)})`));
    deck.lastElementChild.innerHTML = glints;
    edges(d, face, w, h, r);

    // The lid has a plane of its own, painted after the base it stands on.
    const upper = make('dev', plane(''), `transform:translate3d(${d.x}em,${d.y}em,0) rotateZ(${d.r}deg)`);
    d.bodies.push(upper);
    const round = `border-radius:${r}em ${r}em .5em .5em`;
    const up = make('lid', upper, `left:${-w / 2}em;top:${-h / 2 - lid}em;width:${w}em;height:${lid}em;transform:translateZ(${t}em) rotateX(${LEAN - 90}deg)`);
    for (const z of [.42, .21]) make('back', up, `${round};transform:translateZ(${-z}em)`);
    const front = make('', up, `${round};transform:translateZ(0);background:linear-gradient(${rgba(CHALK, .9)}, #45484d 3%, #1b1d20 30%, #0c0d0e)`);
    make('glass', front, `inset:${rim}em;border-radius:${r - rim}em ${r - rim}em .4em .4em;background:linear-gradient(#121316, #050506 8%)`);
    const inset = rim + bezel;
    screen(d, front, `inset:${inset}em ${inset}em ${chin}em;border-radius:${(r - inset).toFixed(2)}em`, w - 2 * inset, lid - inset - chin);
    make('lens', front, `top:${(inset - .22) / 2}em`);
    make('hinge', front);
  }

  // Keys without letters, in the proportions of a real keyboard: 14.5 keys wide, a low top row, small arrows.
  function keyboard(w, h) {
    const left = 2, one = (w - 2 * left) / 14.5, gap = .27;
    const n = (count, wide = 1) => Array(count).fill(wide);
    const rows = [[1.25, n(14, 14.5 / 14)], [2.1, [...n(13), 1.5]], [2.1, [1.5, ...n(13)]], [2.1, [1.75, ...n(11), 1.75]],
      [2.1, [2.25, ...n(10), 2.25]], [2.1, [1, 1, 1, 1.25, 5, 1.25, 1]]];
    let caps = '', glints = '', y = 1.6;
    const cap = (x, top, wide, high) => {
      const at = (dy, tall) => `x="${x.toFixed(2)}" y="${(top + dy).toFixed(2)}" width="${wide.toFixed(2)}" height="${tall.toFixed(2)}" rx=".28"`;
      caps += `<rect ${at(0, high)} fill="#33363b"/><rect ${at(.08, high - .08)} fill="#131518"/>`;
      glints += `<path d="M${(x + .24).toFixed(2)} ${(top + .04).toFixed(2)}h${(wide - .48).toFixed(2)}" opacity="${Math.max(.1, .9 - top / 17).toFixed(2)}"/>`;
    };
    for (const [high, keys] of rows) {
      let x = left;
      for (const wide of keys) { cap(x + gap / 2, y, wide * one - gap, high - gap); x += wide * one; }
      if (keys.length === 7) { // left, up over down, right
        const half = (high - gap) / 2 - .05;
        cap(x + gap / 2, y + half + .1, one - gap, half);
        cap(x + one + gap / 2, y, one - gap, half);
        cap(x + one + gap / 2, y + half + .1, one - gap, half);
        cap(x + 2 * one + gap / 2, y + half + .1, one - gap, half);
      }
      y += high;
    }
    const open = `<svg viewBox="0 0 ${w} ${h}">`;
    const well = `<rect x="${left - .2}" y="1.4" width="${w - 2 * left + .4}" height="${(y - 1.4 + .1).toFixed(2)}" rx=".5" fill="#0a0b0c"/>`;
    const pad = `<rect x="${w / 2 - 7.7}" y="${(y + 1.3).toFixed(2)}" width="15.4" height="${(h - y - 2.3).toFixed(2)}" rx=".7" fill="#26282c" stroke="#0d0e10" stroke-width=".09"/>`;
    return { caps: `${open}${well}${caps}${pad}</svg>`, glints: `${open}<g fill="none" stroke="${CHALK}" stroke-width=".085">${glints}</g></svg>` };
  }

  // One tile of dark oak: three planks, fine lines along them, pores, and joints that do not meet. Drawn once.
  function grain() {
    const w = 1344, h = 672, rows = 3, high = h / rows;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    let seed = 20261;
    const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    // What leaves the tile on the right comes back on the left, so no seam shows where two tiles meet.
    const dash = (x, y, long, thick, paint) => {
      g.fillStyle = paint;
      g.fillRect(x, y, long, thick);
      if (x + long > w) g.fillRect(x - w, y, long, thick);
    };
    for (let row = 0; row < rows; row++) {
      const top = row * high, joint = [.08, .61, .33][row] * w;
      dash(joint, top, w * .5, high, `rgb(0 0 0 / ${[.05, .16, .1][row]})`);
      dash(joint + w * .5, top, w * .5, high, `rgb(0 0 0 / ${[.14, .02, .2][row]})`);
      for (let k = 0; k < 900; k++) dash(rnd() * w, top + rnd() * (high - 2), 40 + rnd() * 620, .6 + rnd() * 1.3, `rgb(0 0 0 / ${(.05 + rnd() * .22).toFixed(3)})`);
      for (let k = 0; k < 260; k++) dash(rnd() * w, top + rnd() * (high - 2), 60 + rnd() * 420, .8, `rgb(233 230 223 / ${(.012 + rnd() * .036).toFixed(3)})`);
      for (let k = 0; k < 420; k++) dash(rnd() * w, top + rnd() * (high - 2), 4 + rnd() * 24, 1, `rgb(0 0 0 / ${(.2 + rnd() * .32).toFixed(3)})`);
      dash(0, top + high - 1.6, w, 1.6, 'rgb(0 0 0 / .62)');
      dash(0, top, w, .8, 'rgb(233 230 223 / .035)');
      for (const x of [joint, (joint + w * .5) % w]) { dash(x, top, 1.6, high, 'rgb(0 0 0 / .62)'); dash(x + 1.6, top, .8, high, 'rgb(233 230 223 / .035)'); }
    }
    for (let k = 0; k < 9000; k++) dash(rnd() * w, rnd() * h, 1, 1, k % 3 ? 'rgb(0 0 0 / .2)' : 'rgb(233 230 223 / .022)');
    return c.toDataURL('image/webp', .92);
  }

  // An element the script lights or moves. It has a layer of its own only while its light changes, half a second later it is part of the
  // picture again, and what is dark is not painted at all.
  function live(el, layer = 'opacity') {
    let shown = '', where = '', awake = false, quiet = 0;
    return {
      glow(v) {
        const s = Math.min(1, Math.max(0, v)).toFixed(3);
        if (s === shown) {
          if (awake && ++quiet > 30) { awake = false; el.style.willChange = 'auto'; }
          return;
        }
        el.style.visibility = s === '0.000' ? 'hidden' : '';
        el.style.opacity = shown = s;
        quiet = 0;
        if (!awake && !calm) { awake = true; el.style.willChange = layer; }
      },
      move(s) { if (s !== where) el.style.transform = where = s; },
    };
  }

  // ---------------------------------------------------------------- what happens
  for (const d of all) for (const part of ['bloom', 'words', 'sheen']) d[part] = live(d[part]);
  const running = live(ring, 'transform, opacity');

  const six = () => new Float32Array(6);
  const on = six().fill(1);    // is this screen on
  const kick = six(), jump = six(); // a push, and the note following it: up at once, down gently
  const hit = six();           // the edge lit by the ring
  const level = six(), lit = six();
  let typed = 0;               // letters in the code; 0 = nobody types, all are on
  let met = false;
  let ringAt = -1, passed = 0; // 0..1 on its way, -1 = there is none; which devices it has reached (bits)
  let openFor = 0, open = 0;   // the laptop floods the table: seconds left, and how far
  let burst = 0;
  let ground = 0;              // together they are brighter than each alone: in unison no breath goes all the way down
  let hover = false, warm = 0;
  let last = 0;
  const cam = { ax: 0, az: 0, vx: 0, vz: 0, tx: 0, tz: 0 };
  let breathsNow = null;

  function begin() {
    met = false; ringAt = -1; burst = 0; openFor = 0; ground = 0;
    kick.fill(0); hit.fill(0);
    for (const d of all) d.screen.classList.remove('synced');
    // The camera comes to rest while the devices find each other.
    cam.ax = 2; cam.az = -2.2; cam.vx = cam.vz = 0;
  }
  function sendRing() { ringAt = 0; passed = 0; }

  function step(dt, t) {
    const near = (from, to, time) => from + (to - from) * (1 - Math.exp(-dt / time));
    for (let i = 0; i < 6; i++) {
      const want = !typed || i < typed ? 1 : 0;
      on[i] = near(on[i], want, want ? .05 : .15);
      jump[i] = near(jump[i], kick[i], .035);
      kick[i] = near(kick[i], 0, .42);
      hit[i] = near(hit[i], 0, .3);
    }
    burst = near(burst, 0, .5);
    ground = near(ground, met ? .26 : 0, .7);
    openFor = Math.max(0, openFor - dt);
    open = near(open, openFor ? 1 : 0, openFor ? .15 : .25);
    warm = near(warm, hover ? 1 : 0, .14);
    if (ringAt >= 0) {
      ringAt += dt / 1.25;
      const far = reachOf(ringAt);
      for (const d of all) {
        if (passed & 1 << d.i || far < d.dist) continue;
        passed |= 1 << d.i;
        hit[d.i] = 1;
        if (met) d.screen.classList.add('synced');
      }
      if (ringAt >= 1) ringAt = -1;
    }
    // A heavy camera at first, a quick one once everything has come together. Critically damped, so it never swings.
    const firm = t < 4000 ? 2.6 : 26, damp = 2 * Math.sqrt(firm);
    cam.vx += (firm * (cam.tx - cam.ax) - damp * cam.vx) * dt;
    cam.vz += (firm * (cam.tz - cam.az) - damp * cam.vz) * dt;
    cam.ax += cam.vx * dt;
    cam.az += cam.vz * dt;
  }
  // How far the ring has come, in u. The farthest corner of the window is about 85 away.
  function reachOf(x) { return 92 * (1 - (1 - Math.min(1, x)) ** 1.6); }

  function paint(breaths) {
    for (let i = 0; i < 6; i++) {
      let b = ground + (1 - ground) * breaths[i];
      b += (1 - b) * jump[i];
      if (i === 0) b = Math.max(b, open) + (1 - Math.max(b, open)) * warm * .4; // the laptop answers the button
      level[i] = b;
      lit[i] = on[i] * (.3 + .7 * b);
    }
    glow.setTransform(1, 0, 0, 1, 0, 0);
    glow.globalAlpha = 1;
    glow.clearRect(0, 0, lamp.width, lamp.height);
    for (const d of all) {
      const i = d.i, b = level[i];
      drawTube(d.tube, b, on[i]);
      d.words.glow(on[i]);
      // On the table the light breathes with the note but never sinks below half: a lit room, not a blinking one.
      glow.globalAlpha = Math.min(1, on[i] * (.5 + .4 * Math.min(1, b)) * (i ? 1 - .45 * open : 1) + .1 * burst);
      glow.drawImage(d.pool.art, d.pool.x, d.pool.y);
      // The thin glow on glass and edges stays the same through a breath, nobody sees it move. It follows the screen going on and off.
      d.bloom.glow(on[i] * .78 + .22 * burst);
      for (const tint of d.tints) tint.el.glow(on[tint.from] * .78 + .22 * burst);
      d.flash.glow(hit[i]);
      if (d.spill) d.spill.glow(lit[i]);
    }
    if (open > .002) {
      const wide = LAND.k * (.7 + 2 * open);
      glow.setTransform(wide, 0, 0, wide, (floodX - LAND.x) * LAND.k, (floodY - LAND.y) * LAND.k);
      glow.globalAlpha = Math.min(1, open);
      glow.fillStyle = flood;
      glow.fillRect(-30, -30, 60, 60);
    }
    // The first 10 u of its way lie under the laptop, so it starts there and not as a point.
    if (ringAt >= 0) running.move(`translate(${all[0].x}em,${all[0].y}em) scale(${Math.max(.3, reachOf(ringAt) / 35 + .02).toFixed(4)})`);
    running.glow(ringAt < 0 ? 0 : Math.min(1, ringAt * 14) * (1 - ringAt) ** 1.4);
    const view = `rotateX(${(TILT + cam.ax).toFixed(3)}deg) rotateZ(${(TURN + cam.az).toFixed(3)}deg)`;
    if (view === paint.view) {
      if (paint.quiet++ === 30) for (const p of planes) p.style.willChange = 'auto'; // at rest it is painted sharp once, and stays
    } else {
      paint.view = view;
      if (!calm && !(paint.quiet <= 30)) for (const p of planes) p.style.willChange = 'transform';
      paint.quiet = 0;
      for (const p of planes) p.style.transform = view;
      for (const d of all) d.sheen.move(`translate(${(cam.az * .9).toFixed(3)}em,${(cam.ax * -.9).toFixed(3)}em)`);
    }
  }

  // Without motion there are no frames: every change is shown at once, in its final state.
  function still() {
    if (!calm || !breathsNow) return;
    for (let i = 0; i < 6; i++) on[i] = !typed || i < typed ? 1 : 0;
    kick.fill(0); jump.fill(0); hit.fill(0);
    burst = 0; ringAt = -1; warm = 0;
    paint(breathsNow);
  }

  if (!calm) begin();
  // The table turns under the pointer, together never more than three degrees.
  const follow = e => {
    if (e.pointerType !== 'mouse') return;
    cam.tz = (e.clientX / innerWidth - .5) * 4.4;
    cam.tx = (.5 - e.clientY / innerHeight) * 3.2;
  };
  const rest = () => { cam.tx = cam.tz = 0; };
  const resized = () => { measure(); still(); };
  measure();
  addEventListener('resize', resized);
  if (!calm) {
    addEventListener('pointermove', follow, { passive: true });
    document.documentElement.addEventListener('pointerleave', rest);
  }
  const stop = clock(({ t, together, breaths }) => {
    breathsNow = breaths;
    if (calm) {
      for (const d of all) d.screen.classList.add('synced');
      still();
      return;
    }
    const dt = Math.min(50, Math.max(0, t - last)) / 1000;
    last = t;
    if (together && !met) { met = true; sendRing(); }
    step(dt, t);
    paint(breaths);
  });

  return {
    // So many letters of the code stand there: as many screens are on. None = nobody types, all are on.
    typed(now) {
      for (let i = typed; i < now; i++) { kick[i] = 1; hit[i] = 1; }
      typed = now;
      for (const d of all) for (const body of d.bodies) body.classList.toggle('dark', !!typed && d.i >= typed);
      still();
    },
    joined() {
      kick.fill(1.25); hit.fill(1); // a little more than full: it stays at the top for a moment
      burst = 1;
      sendRing();
      still();
    },
    opened() {
      if (calm) { open = 1; still(); } else openFor = .8;
    },
    // The pointer is on the button: the laptop answers.
    near(yes) { hover = yes; },
    destroy() {
      stop();
      removeEventListener('resize', resized);
      removeEventListener('pointermove', follow);
      document.documentElement.removeEventListener('pointerleave', rest);
    },
  };
}
