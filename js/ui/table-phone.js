// The picture of the start page on a phone: three of the six devices on a dark table, big, and the light of the other three coming in
// from outside. Their screens are the only lamps. The same story as on a wide screen (table-wide.js). Everything is drawn here.
//
//   tablePhone(stage, { words, join, input, typing }) → { typed(n), joined(), opened(), near(), destroy() }
//     stage   an empty .tp (css/table.css)          words   what stands below: the scene takes the room above it
//     join    the part with the places for a code, and its input: both move above the keyboard while somebody types
//     typing(yes)   somebody types and the keyboard covers the lower half
import { DEVICES, clock, isCalm } from './together.js';

export function tablePhone(stage, { words, join, input, typing }) {
  const calm = isCalm();
  stage.innerHTML = '<div class="plane"><div class="table"><canvas data-light></canvas><i class="ring"></i><canvas data-grain></canvas></div></div>';
  const $ = s => stage.querySelector(s);
  const make = (tag, cls, to, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    to.append(el);
    return el;
  };
  const RGB = DEVICES.map(d => [1, 3, 5].map(i => parseInt(d.color.slice(i, i + 2), 16)));
  const ink = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  // ---------------------------------------------------------------- the scene in numbers (the same ones as in the css)
  const W = 194, L = 402, R = 29, T = 23;               // a phone: wide, long, corner, thick
  const P = 1100, TILT = 46 * Math.PI / 180, SPIN = 18 * Math.PI / 180;
  // The camera seen from the table: it stands below and a little to the left, so it sees the lower and the left sides.
  const EYE = { x: -P * Math.sin(TILT) * Math.sin(SPIN), y: P * Math.sin(TILT) * Math.cos(SPIN), z: P * Math.cos(TILT) };
  const TABLE = { x: -400, y: -520, w: 861, h: 1141 };
  // Which device lies where. lamps: whose light reaches it, its own first.
  const PHONES = [
    { i: 2, x: -224, y: -30, turn: -1, size: 56, lines: 1, lamps: [2, 0, 1, 5] },
    { i: 4, x: 236, y: 18, turn: 15, size: 60, lines: 1, lamps: [4, 0, 1, 3] },
    { i: 1, x: 4, y: 2, turn: 7, size: 46, lines: 2, lamps: [1, 0, 2, 4, 3, 5] },
  ];
  // The other three of the six lie outside the picture; only their light comes in: the notebook stands behind the table,
  // the iPad lies at the lower right, the last phone at the upper left. high: how far the light is above the table.
  const AWAY = {
    0: { x: 261, y: -513, high: 170, wide: 330, from: 130, spread: 80 },
    3: { x: 157, y: 314, high: 70, wide: 100, from: 92, spread: 40 },
    5: { x: -250, y: -420, high: 70, wide: 110, from: 107, spread: 40 },
  };
  const GAIN = [.22, 1.4, 1.4, .26, 1.3, .27];     // how strongly each one lights the table
  const HERO = 1;

  const turned = (p, x, y) => { // a point of the table as this phone sees it
    const c = Math.cos(p.turn * Math.PI / 180), s = Math.sin(p.turn * Math.PI / 180);
    return { x: (x - p.x) * c + (y - p.y) * s, y: (y - p.y) * c - (x - p.x) * s };
  };
  const laid = (p, x, y) => { // and the other way round
    const c = Math.cos(p.turn * Math.PI / 180), s = Math.sin(p.turn * Math.PI / 180);
    return { x: p.x + x * c - y * s, y: p.y + x * s + y * c };
  };
  const placeOf = i => AWAY[i] || PHONES.find(p => p.i === i);

  // ---------------------------------------------------------------- the phones as elements
  const plane = $('.plane');
  for (const p of PHONES) {
    const d = DEVICES[p.i];
    p.eye = turned(p, EYE.x, EYE.y);
    p.el = make('div', 'phone', plane);
    // Never two phones at exactly the same height: a browser could not tell which one to draw first.
    const z = T + PHONES.indexOf(p) * .2;
    for (const [k, v] of [['--device', d.color], ['--x', p.x], ['--y', p.y], ['--z', z], ['--turn', p.turn], ['--size', p.size]]) p.el.style.setProperty(k, v);
    p.body = make('canvas', '', p.el);
    p.lit = make('div', 'lit', make('div', 'screen', p.el));
    p.mid = make('i', 'mid', p.lit);
    p.head = make('i', 'head', p.lit);
    p.glare = make('i', 'glare', p.lit);
    make('div', 'line', p.lit);
    const name = make('p', 'name', p.lit);
    (p.lines > 1 ? d.name.split(' ') : [d.name]).forEach(part => make('span', '', name, part));
    make('p', 'state', p.lit, 'In sync with 5 others');
    make('i', 'island', p.el);
    make('i', 'glass', p.el);
    p.tints = p.lamps.map(i => ({ i, el: make('canvas', 'tint', p.el), was: -1 }));
    p.was = { on: -1, mid: -1, head: -1, glare: -1 };
  }

  // ---------------------------------------------------------------- painting a phone
  // The side of a phone is the sum of its slices: each one, h below the glass, is seen a little nearer to the eye.
  function outline(ctx, inset) {
    const x = W / 2 - inset, y = L / 2 - inset, r = R - inset;
    ctx.beginPath();
    ctx.moveTo(0, -y);
    ctx.arcTo(x, -y, x, y, r); ctx.arcTo(x, y, -x, y, r); ctx.arcTo(-x, y, -x, -y, r); ctx.arcTo(-x, -y, x, -y, r);
    ctx.closePath();
  }
  const near = h => h / (EYE.z - T + h);
  const seen = (eye, x, y, h) => { const k = near(h); return [x + (eye.x - x) * k, y + (eye.y - y) * k]; };
  function slice(ctx, eye, h, draw) {
    const k = near(h);
    ctx.save();
    ctx.translate(eye.x * k, eye.y * k);
    ctx.scale(1 - k, 1 - k);
    draw(ctx);
    ctx.restore();
  }
  // The frame is rounded at the top and more at the bottom, so it stands on a line of shadow.
  function shrink(v) {
    if (v < .14) return 1.1 * (1 - Math.sqrt(1 - ((.14 - v) / .14) ** 2));
    if (v > .78) return 3.4 * (1 - Math.sqrt(Math.max(0, 1 - ((v - .78) / .22) ** 2)));
    return 0;
  }
  const between = (table, v) => {
    let i = 1;
    while (i < table.length - 1 && table[i][0] < v) i++;
    const [a, x] = table[i - 1], [b, y] = table[i];
    return x + (y - x) * Math.min(1, Math.max(0, (v - a) / (b - a)));
  };
  const METAL = [[0, 142], [.06, 112], [.13, 60], [.5, 47], [.78, 32], [.93, 15], [1, 7]];  // from the glass down to the table
  const c = R / W;
  // From left to right along the lower side: the corners turn, so each has one streak of light.
  const TURN = [[0, .85], [c * .28, 1], [c * .46, 2.1], [c * .7, 1.1], [c, .74], [.5, 1.02], [1 - c, .74], [1 - c * .56, 1.3], [1 - c * .36, 1.9], [1 - c * .16, .9], [1, .62]];
  const grey = n => { const v = Math.min(236, n); return `rgb(${Math.round(v)},${Math.round(v * 1.005)},${Math.round(v * 1.03)})`; };
  const BUTTONS = [[-1, 74, 89], [-1, 104, 132], [-1, 140, 168], [1, 118, 162]];            // side, from, to (from the top)

  function sheet(canvas, scale) { // same frame for all of a phone's canvases; 0,0 is the middle of its glass
    canvas.width = Math.round(210 * scale);
    canvas.height = Math.round(440 * scale);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(canvas.width / 210, 0, 0, canvas.height / 440, canvas.width / 210 * (W / 2 + 8), canvas.height / 440 * (L / 2 + 8));
    return ctx;
  }

  function paintBody(p, scale) {
    const ctx = sheet(p.body, scale), eye = p.eye;
    for (let h = T; h >= 0; h -= .5) {
      const v = h / T, level = between(METAL, v);
      const g = ctx.createLinearGradient(-W / 2, 0, W / 2, 0);
      for (const [at, m] of TURN) g.addColorStop(at, grey(level * m));
      if (v > .26 && v < .74) {
        ctx.fillStyle = grey(level * (v < .32 ? 2 : 1.35));
        slice(ctx, eye, h, () => BUTTONS.forEach(([side, a, b]) => ctx.fillRect(side < 0 ? -W / 2 - 1.5 : W / 2 - 3, a - L / 2, 4.5, b - a)));
      }
      ctx.fillStyle = g;
      slice(ctx, eye, h, () => outline(ctx, shrink(v)));
      ctx.fill();
    }
    // What is cut into the lower side: antenna lines, the socket, the speaker.
    ctx.strokeStyle = 'rgba(6,6,7,.42)'; ctx.lineWidth = 2;
    for (const x of [-64, 64]) {
      ctx.beginPath(); ctx.moveTo(...seen(eye, x, L / 2, 2)); ctx.lineTo(...seen(eye, x, L / 2, T * .92)); ctx.stroke();
    }
    const [ux, uy] = seen(eye, 0, L / 2, T * .5);
    const pill = (dy, colour) => {
      ctx.fillStyle = colour; ctx.beginPath(); ctx.moveTo(ux - 9.4, uy + dy - 3.1);
      ctx.arcTo(ux + 12.5, uy + dy - 3.1, ux + 12.5, uy + dy + 3.1, 3.1); ctx.arcTo(ux + 12.5, uy + dy + 3.1, ux - 12.5, uy + dy + 3.1, 3.1);
      ctx.arcTo(ux - 12.5, uy + dy + 3.1, ux - 12.5, uy + dy - 3.1, 3.1); ctx.arcTo(ux - 12.5, uy + dy - 3.1, ux + 12.5, uy + dy - 3.1, 3.1);
      ctx.fill();
    };
    pill(.8, 'rgba(239,237,232,.3)'); pill(0, '#050506');
    for (const side of [-1, 1]) for (let n = 0; n < 5; n++) {
      const [x, y] = seen(eye, side * (25 + n * 7.2), L / 2, T * .5);
      ctx.fillStyle = 'rgba(239,237,232,.2)'; ctx.beginPath(); ctx.ellipse(x, y + .6, 1.75, 1.4, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#050506'; ctx.beginPath(); ctx.ellipse(x, y, 1.75, 1.4, 0, 0, 7); ctx.fill();
    }
    // From above: the metal frame, its one bright line on the far side, the black border of the glass.
    const top = ctx.createLinearGradient(W * .2, -L / 2, -W * .1, L / 2);
    [[0, 128], [.1, 84], [.4, 50], [.85, 42], [1, 74]].forEach(([at, n]) => top.addColorStop(at, grey(n)));
    ctx.fillStyle = top; outline(ctx, .9); ctx.fill();
    const edge = ctx.createLinearGradient(W * .3, -L / 2, -W * .2, L / 2);
    [[0, .8], [.06, .6], [.3, .2], [.8, .1], [1, .34]].forEach(([at, a]) => edge.addColorStop(at, ink(RGB[0], a)));
    ctx.strokeStyle = edge; ctx.lineWidth = .8; outline(ctx, 1.5); ctx.stroke();
    ctx.fillStyle = '#050506'; outline(ctx, 3); ctx.fill();
    ctx.strokeStyle = ink(RGB[0], .1); ctx.lineWidth = .6; outline(ctx, 3.5); ctx.stroke();
  }

  // The same phone, but only what one lamp adds to it. The page moves nothing but the opacity of these.
  function paintTint(p, tint, scale) {
    const ctx = sheet(tint.el, scale), colour = RGB[tint.i], own = tint.i === p.i;
    let light = ink(colour, 1);
    if (!own) {
      const lamp = placeOf(tint.i), at = turned(p, lamp.x, lamp.y);
      const r0 = Math.hypot(Math.max(0, Math.abs(at.x) - W / 2), Math.max(0, Math.abs(at.y) - L / 2));
      light = ctx.createRadialGradient(at.x, at.y, r0, at.x, at.y, r0 + (tint.i ? 240 : 400));
      [[0, 1], [.2, .62], [.5, .2], [1, 0]].forEach(([s, a]) => light.addColorStop(s, ink(colour, a)));
    }
    ctx.fillStyle = light;
    for (let h = T; h >= 0; h -= .5) {
      const v = h / T;
      slice(ctx, p.eye, h, () => outline(ctx, shrink(v)));
      ctx.globalCompositeOperation = 'destination-out'; ctx.globalAlpha = 1; ctx.fillStyle = '#000'; ctx.fill();
      // Its own light comes back from the table, so from below; a neighbour's from the side.
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = own ? .1 + .62 * v * v * (v > .9 ? (1 - v) * 10 : 1) : .5 - .3 * v; ctx.fillStyle = light; ctx.fill();
    }
    ctx.globalCompositeOperation = 'destination-out'; ctx.globalAlpha = 1; ctx.fillStyle = '#000'; outline(ctx, .9); ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = ctx.fillStyle = light;
    if (!own) { // on the black border only: over the screen five neighbours together would bleach its colour
      ctx.globalAlpha = .1; outline(ctx, 3); ctx.fill();
      ctx.globalCompositeOperation = 'destination-out'; ctx.globalAlpha = 1; ctx.fillStyle = '#000'; outline(ctx, 8); ctx.fill();
      ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = light;
    }
    ctx.globalAlpha = own ? .2 : .95; ctx.lineWidth = own ? 1 : 1.9; outline(ctx, 1.7); ctx.stroke();
  }

  // ---------------------------------------------------------------- the table
  // Grain, shadows and the dark ground under the words: one still picture above the light.
  function paintTable() {
    const N = 256, tile = document.createElement('canvas');
    tile.width = tile.height = N;
    const t = tile.getContext('2d'), img = t.createImageData(N, N), row = new Float32Array(N);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) row[x] = Math.random();
      let s = .5; // short strokes along the table, closed at the seam by going round twice
      for (let x = 0; x < N * 2; x++) {
        s = s * .86 + row[x % N] * .14;
        if (x >= N) img.data[(y * N + x - N) * 4 + 3] = 255 * Math.min(.62, Math.max(0, .02 + .26 * Math.random() + 1.15 * (s - .42)));
      }
    }
    t.putImageData(img, 0, 0);

    const cv = $('[data-grain]');
    cv.width = TABLE.w; cv.height = TABLE.h;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = ctx.createPattern(tile, 'repeat');
    ctx.fillRect(0, 0, cv.width, cv.height);
    // Drawn far outside, only the shadow falls into the picture (works in every browser, unlike filter).
    const FAR = 4000, shadow = (p, dx, dy, blur, a, inset) => {
      ctx.save();
      ctx.shadowColor = `rgba(0,0,0,${a})`; ctx.shadowBlur = blur; ctx.shadowOffsetX = FAR + dx; ctx.shadowOffsetY = dy;
      ctx.fillStyle = '#000';
      ctx.translate(p.x - TABLE.x - FAR, p.y - TABLE.y); ctx.rotate(p.turn * Math.PI / 180);
      outline(ctx, inset); ctx.fill();
      ctx.restore();
    };
    for (const p of PHONES) {
      shadow(p, -5, 15, 46, .28, 0);  // the wide one, away from the light behind the table
      shadow(p, -1, 3, 9, .85, 1);    // where it touches
    }
    // Along the line of sight the table sinks into the ground of the page: from the foot of the middle phone to the headline.
    const X = -TABLE.x, Y = -TABLE.y, sx = -Math.sin(SPIN), sy = Math.cos(SPIN);
    const dark = ctx.createLinearGradient(X + sx * 200, Y + sy * 200, X + sx * 256, Y + sy * 256);
    [[0, 0], [.3, .1], [.6, .42], [.85, .8], [1, .92]].forEach(([at, a]) => dark.addColorStop(at, `rgba(14,15,17,${a})`));
    ctx.fillStyle = dark;
    ctx.fillRect(0, 0, cv.width, cv.height);
  }

  // How much light each lamp brings to each spot of the table, once; per frame only the six strengths change.
  // Coarse (7 steps a spot): light is soft, the canvas is stretched. The phones stand in the way of each other's light.
  const STEP = 7, NX = Math.ceil(TABLE.w / STEP), NY = Math.ceil(TABLE.h / STEP), SPOTS = NX * NY;
  function lightMap(lamps, high, wide, own, one) {
    const { sqrt, abs, cos, sin, PI } = Math, HW = W / 2, HL = L / 2;
    const map = new Float32Array(SPOTS), w2 = wide * wide, third = T / high / 3;
    const fall = (x, y, l) => { const f = 1 / (1 + ((x - l.x) ** 2 + (y - l.y) ** 2) / w2); return f * sqrt(f); };
    const scale = 1 / lamps.reduce((n, l) => n + fall(one.x, one.y, l), 0);
    const inWay = PHONES.filter(p => p.i !== own).map(p => ({ x: p.x, y: p.y, c: cos(p.turn * PI / 180), s: sin(p.turn * PI / 180) }));
    for (let j = 0, n = 0; j < NY; j++) {
      const y = TABLE.y + (j + .5) * STEP;
      for (let i = 0; i < NX; i++, n++) {
        const x = TABLE.x + (i + .5) * STEP;
        let sum = 0;
        for (let q = 0; q < lamps.length; q++) {
          const l = lamps[q];
          let f = fall(x, y, l);
          if (f * scale > .004) for (let m = 0; m < inWay.length; m++) {
            const b = inWay[m];
            let hit = 0;
            for (let k = 1; k < 4; k++) { // the first part of the way up to the lamp runs lower than a phone is thick
              const px = x + (l.x - x) * third * k - b.x, py = y + (l.y - y) * third * k - b.y;
              if (abs(px * b.c + py * b.s) < HW && abs(py * b.c - px * b.s) < HL) hit++;
            }
            f *= 1 - hit * .3;
          }
          sum += f;
        }
        map[n] = sum * scale;
      }
    }
    return map;
  }
  const MAPS = DEVICES.map((_, i) => {
    const a = AWAY[i];
    if (a) {
      const along = k => ({ x: a.x + Math.cos(SPIN) * a.spread * k, y: a.y + Math.sin(SPIN) * a.spread * k });
      return lightMap([along(-1), along(0), along(1)], a.high, a.wide, -1, { x: a.x, y: a.y + a.from });
    }
    const p = placeOf(i), lamps = [];
    for (const x of [-48, 48]) for (const y of [-168, -84, 0, 84, 168]) lamps.push(laid(p, x, y));
    return lightMap(lamps, 62, 78, i, laid(p, W / 2 + 2, 0));
  });
  const hero = placeOf(HERO);
  const FLOOD = lightMap([laid(hero, 0, -110), laid(hero, 0, 0), laid(hero, 0, 110)], 84, 330, HERO, laid(hero, W / 2 + 2, 0));

  const lightCanvas = $('[data-light]');
  lightCanvas.width = NX; lightCanvas.height = NY;
  const lightPen = lightCanvas.getContext('2d', { willReadFrequently: true });
  const lightImage = lightPen.createImageData(NX, NY), px = lightImage.data;
  const NOISE = new Float32Array(SPOTS); // keeps the dark steps from showing as bands
  for (let n = 0; n < SPOTS; n++) { NOISE[n] = Math.random() - .5; px[n * 4 + 3] = 255; }
  // Coral, blue and pink added up in equal parts are a dull grey. So the nearest phone owns its spot of wood: clear colours that
  // meet in a short seam. Around the wordmark the table stays calm.
  const SHOWN = PHONES.map(p => p.i);
  for (let n = 0; n < SPOTS; n++) {
    const x = TABLE.x + (n % NX + .5) * STEP, y = TABLE.y + (Math.floor(n / NX) + .5) * STEP;
    const across = x * Math.cos(SPIN) + y * Math.sin(SPIN), away = y * Math.cos(SPIN) - x * Math.sin(SPIN);
    const mark = 1 / (1 + (((across + 195) / 130) ** 2 + ((away + 268) / 95) ** 2) ** 2);
    let all = 1e-9;
    for (const i of SHOWN) all += MAPS[i][n] ** 4;
    for (const i of SHOWN) MAPS[i][n] *= MAPS[i][n] ** 4 / all * (1 - .8 * mark);
    FLOOD[n] *= 1 - .7 * mark;
    MAPS[0][n] *= 1 - .45 * mark;
    MAPS[5][n] *= 1 - .45 * mark;
  }
  // What wood gives back of a lamp is a little deeper than the lamp itself.
  const WOOD = RGB.map((c, i) => c.map(v => (v / 255) ** (AWAY[i] ? 1 : 1.35)));
  const mix = new Float32Array(18), pour = new Float32Array(3);
  function paintLight(glow, flood) {
    for (let i = 0; i < 6; i++) for (let k = 0; k < 3; k++) mix[i * 3 + k] = glow[i] * GAIN[i] * WOOD[i][k];
    for (let k = 0; k < 3; k++) pour[k] = flood * 1.5 * WOOD[HERO][k];
    const [A, B, C, D, E, F] = MAPS;
    const [a0, a1, a2, b0, b1, b2, c0, c1, c2, d0, d1, d2, e0, e1, e2, f0, f1, f2] = mix, [g0, g1, g2] = pour;
    for (let n = 0, o = 0; n < SPOTS; n++, o += 4) {
      const a = A[n], b = B[n], c = C[n], d = D[n], e = E[n], f = F[n], g = FLOOD[n];
      const red = a * a0 + b * b0 + c * c0 + d * d0 + e * e0 + f * f0 + g * g0;
      const green = a * a1 + b * b1 + c * c1 + d * d1 + e * e1 + f * f1 + g * g1;
      const blue = a * a2 + b * b2 + c * c2 + d * d2 + e * e2 + f * f2 + g * g2;
      // Bright spots are held back as a whole, so they keep their colour. 18.5 .. 21.7 is the page's ground under the grain.
      const soft = 255 / (1 + .3 * (red > green ? (red > blue ? red : blue) : green > blue ? green : blue));
      px[o] = 18.5 + red * soft + NOISE[n];
      px[o + 1] = 20.1 + green * soft + NOISE[n];
      px[o + 2] = 21.7 + blue * soft + NOISE[n];
    }
    lightPen.putImageData(lightImage, 0, 0);
  }

  // ---------------------------------------------------------------- fitting the scene above the headline
  let u = 0, painted = 0;
  function fit() {
    const w = stage.clientWidth, high = stage.clientHeight;
    if (!w || !high) return;
    const free = words.offsetTop;
    u = Math.max(.2, Math.min(w / 430 * 1.12, free / 394));
    stage.style.setProperty('--u', `${u.toFixed(4)}px`);
    stage.style.setProperty('--oy', `${(free - 202 * u - (free - 394 * u) * .35).toFixed(1)}px`);
    const scale = Math.min(2, devicePixelRatio || 1) * u;
    if (Math.abs(scale - painted) > .004) {
      painted = scale;
      for (const p of PHONES) { paintBody(p, scale); p.tints.forEach(t => paintTint(p, t, scale)); }
    }
    align();
    if (calm && last) draw(last);
  }
  // The first letters of the three lines stand on one edge with the button: take away the air a letter brings along.
  const pen = document.createElement('canvas').getContext('2d');
  function align() {
    const h1 = words.querySelector('h1'), style = getComputedStyle(h1);
    pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    for (const line of [...h1.children].slice(0, 3)) { // the fourth goes on in the third line
      const letter = line.textContent[0];
      line.style.marginLeft = `${(pen.measureText(letter).actualBoundingBoxLeft - (letter === 'E' ? 0 : .5)).toFixed(2)}px`;
    }
  }

  // ---------------------------------------------------------------- what happens
  const on = new Float32Array(6).fill(1), speed = new Float32Array(6);   // 1 = this screen is lit; springs
  const hit = new Float32Array(6), flash = new Float32Array(6);          // a stroke, and the light that follows it
  const level = new Float32Array(6), glow = new Float32Array(6);         // light on the neighbours' edges, light on the table
  const passed = new Uint8Array(6);
  const REACH = DEVICES.map((_, i) => Math.hypot(placeOf(i).x - hero.x, placeOf(i).y - hero.y));
  const RING = 1300, WIDEST = 620;
  const ring = $('.ring');
  let typed = 0, met = false, code = 0, ringAt = -1, floodAt = -1, held = 0, before = 0, last = null;

  const inSync = yes => PHONES.forEach(p => p.el.classList.toggle('sync', yes));
  function strike() { ringAt = 0; passed.fill(0); }

  function put(p, key, el, prop, value, write) { // only what really changed goes to the page
    if (Math.abs(p.was[key] - value) < .0015) return;
    p.was[key] = value;
    el.style[prop] = write ? write(value) : value.toFixed(3);
  }
  const noted = v => `rotate(-24deg) scale(${(v * 2).toFixed(4)})`;

  function draw(s) {
    last = s;
    const gone = calm ? 0 : Math.max(0, s.t - before); // real time, so ring and flood are on time in a slow browser too
    const dt = Math.min(34, gone);                     // the springs take small steps only
    before = s.t;
    const sec = dt / 1000, sink = Math.exp(-dt / 330), rise = 1 - Math.exp(-dt / 28);

    if (s.together && !met) {
      met = true;
      if (calm) inSync(true); else if (!typed) strike();
    }

    // The ring: from the middle phone through all of them. It wakes every device it passes.
    if (ringAt >= 0) {
      ringAt += gone;
      const x = ringAt / RING;
      const r = WIDEST * (1 - (1 - Math.min(1, x)) ** 2);
      for (let i = 0; i < 6; i++) if (!passed[i] && r >= REACH[i]) {
        passed[i] = 1;
        hit[i] = Math.max(hit[i], .75);
        const p = PHONES.find(q => q.i === i);
        if (p) p.el.classList.add('sync');
      }
      ring.style.transform = `scale(${(r / 310).toFixed(4)})`;
      ring.style.opacity = x >= 1 ? 0 : (Math.min(1, x * 9) * (1 - x) ** 1.1 * .95).toFixed(3);
      if (x >= 1) ringAt = -1;
    }

    let flood = held;
    if (floodAt >= 0) {
      floodAt += gone;
      // Two thirds after 100 ms, all of it at 350, held for a moment, then it runs off.
      flood = floodAt < 350 ? 1 - (1 - floodAt / 350) ** 3 : floodAt < 560 ? 1 : Math.exp(-(floodAt - 560) / 240);
      if (floodAt > 1900) { floodAt = -1; flood = 0; }
    }

    code += ((typed ? 1 : 0) - code) * (calm ? 1 : 1 - Math.exp(-dt / 160)); // 1 = somebody is typing: the lamps outside count more
    for (let i = 0; i < 6; i++) {
      const goal = !typed || i < typed ? 1 : 0;
      if (calm) on[i] = goal;
      else {
        speed[i] += ((goal - on[i]) * 190 - speed[i] * (goal ? 17 : 28)) * sec;
        on[i] = Math.max(0, on[i] + speed[i] * sec);
      }
      hit[i] *= sink;
      flash[i] += (hit[i] - flash[i]) * rise;
      const b = s.breaths[i], least = .34 + .3 * code; // a letter's lamp must be seen at once, wherever its breath is
      const far = AWAY[i] ? 1 + 1.6 * code : 1, yields = i === HERO ? 1 : 1 - .6 * flood; // a room opens: the middle phone takes over
      level[i] = (on[i] * (least + (1 - least) * b) * far + flash[i] * .85) * yields;
      // On the table the light of the three never sinks below half of its best.
      const low = AWAY[i] ? least : Math.max(.55, least);
      glow[i] = (on[i] * (low + (1 - low) * b) * far + flash[i] * (AWAY[i] ? .85 : .5)) * yields;
    }
    if (!u) return;
    paintLight(glow, flood);

    for (const p of PHONES) {
      const i = p.i, b = s.breaths[i], mine = i === HERO ? flood : 0;
      const grow = .36 * flash[i] + .56 * mine; // enough to reach all four corners
      put(p, 'on', p.lit, 'opacity', Math.min(1, on[i] * 1.5) * (1 - .45 * (flood - mine)));
      put(p, 'head', p.head, 'transform', on[i] * (.5 + .46 * b) + grow, noted);
      put(p, 'mid', p.mid, 'transform', on[i] * (.66 + .5 * b) + grow, noted);
      put(p, 'glare', p.glare, 'opacity', Math.min(1, Math.max(flash[i], mine) * .8));
      for (const t of p.tints) {
        const v = Math.min(1, level[t.i] * .85 + (t.i === HERO ? flood : 0));
        if (Math.abs(t.was - v) < .003) continue;
        t.was = v;
        t.el.style.opacity = v.toFixed(3);
      }
    }
  }
  const still = () => { if (calm && last) draw(last); };

  // ---------------------------------------------------------------- the keyboard of a real phone
  // It covers the lower half. The places move right above it, the scene stays in view: that is where the letters light up.
  const NOTE = 34; // the line about a wrong letter stands under the places
  const seenPart = window.visualViewport;
  function makeRoom() {
    const covered = innerHeight - seenPart.height;
    const now = document.activeElement === input && covered > 120 && Math.abs(seenPart.scale - 1) < .02;
    typing(now);
    if (!now) { join.style.transform = stage.style.transform = ''; return; }
    const bottom = seenPart.offsetTop + seenPart.height;
    join.style.transform = `translateY(${Math.round(bottom - NOTE - words.offsetTop - join.offsetTop - join.offsetHeight)}px)`;
    const spare = seenPart.height - join.offsetHeight - NOTE - stage.clientHeight * .5;
    stage.style.transform = `translateY(${Math.round(seenPart.offsetTop + Math.min(0, spare))}px)`;
  }
  const left = () => setTimeout(makeRoom, 60);
  if (seenPart) {
    seenPart.addEventListener('resize', makeRoom);
    seenPart.addEventListener('scroll', makeRoom);
    input.addEventListener('blur', left);
  }

  // ---------------------------------------------------------------- begin
  paintTable();
  fit();
  let waiting = 0;
  const resized = () => { cancelAnimationFrame(waiting); waiting = requestAnimationFrame(fit); };
  addEventListener('resize', resized);
  const taller = new ResizeObserver(resized); // the words take more or less room: a room was forgotten, the code is asked for
  taller.observe(words);
  document.fonts?.ready.then(align);
  const stop = clock(draw);

  return {
    // So many letters of the code stand there: as many screens are on. None = nobody types, all are on.
    typed(n) {
      if (n > typed) for (let i = typed; i < n; i++) hit[i] = 1;
      if (n !== typed) inSync(calm ? !n || n === 6 : !n && met);
      typed = n;
      still();
    },
    joined() {
      if (calm) return;
      hit.fill(1.15);
      strike();
    },
    opened() {
      if (calm) { held = .8; still(); } else floodAt = 0;
    },
    near() {}, // no pointer here
    destroy() {
      stop();
      cancelAnimationFrame(waiting);
      taller.disconnect();
      removeEventListener('resize', resized);
      seenPart?.removeEventListener('resize', makeRoom);
      seenPart?.removeEventListener('scroll', makeRoom);
      typing(false);
    },
  };
}
