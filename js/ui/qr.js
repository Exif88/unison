// A small QR code writer: byte mode, error correction M (a finger or a reflection may cover 15 %), versions 1 to 10,
// which is up to 213 bytes and far more than a link with a room code needs. After ISO/IEC 18004.

// For error correction M, index = version.
const EC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const ALIGN = [0, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const MAX_VERSION = 10;

// Bytes a symbol holds, error correction included: every module that is not a pattern or format field.
function rawBytes(version) {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const n = Math.floor(version / 7) + 2;
    bits -= (25 * n - 10) * n - 55;
    if (version >= 7) bits -= 36;
  }
  return bits >> 3;
}
const dataBytes = version => rawBytes(version) - EC_PER_BLOCK[version] * BLOCKS[version];
const countBits = version => version < 10 ? 8 : 16;

// Multiplication in GF(256) with the QR polynomial 0x11D.
function mul(a, b) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >> 7) * 0x11D);
    z ^= ((b >> i) & 1) * a;
  }
  return z;
}

function generator(degree) {
  const g = new Uint8Array(degree);
  g[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) g[j] = mul(g[j], root) ^ (j + 1 < degree ? g[j + 1] : 0);
    root = mul(root, 2);
  }
  return g;
}

function remainder(data, gen) {
  const r = new Uint8Array(gen.length);
  for (const b of data) {
    const factor = b ^ r[0];
    r.copyWithin(0, 1);
    r[r.length - 1] = 0;
    for (let i = 0; i < gen.length; i++) r[i] ^= mul(gen[i], factor);
  }
  return r;
}

// The text as bytes with padding, cut into blocks, each with its error correction, woven together.
function codewords(bytes, version) {
  const size = dataBytes(version);
  const bits = [];
  const put = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(4, 4); // byte mode
  put(bytes.length, countBits(version));
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, size * 8 - bits.length));
  put(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xEC; bits.length < size * 8; pad ^= 0xEC ^ 0x11) put(pad, 8);
  const data = new Uint8Array(size);
  bits.forEach((bit, i) => { data[i >> 3] |= bit << (7 - (i & 7)); });

  const n = BLOCKS[version];
  const ecLen = EC_PER_BLOCK[version];
  const total = rawBytes(version);
  const shortBlocks = n - total % n; // the last few blocks carry one data byte more
  const shortLen = Math.floor(total / n) - ecLen;
  const gen = generator(ecLen);
  const blocks = [];
  for (let i = 0, at = 0; i < n; i++) {
    const len = shortLen + (i < shortBlocks ? 0 : 1);
    const part = data.subarray(at, at + len);
    blocks.push({ part, ec: remainder(part, gen) });
    at += len;
  }
  const out = [];
  for (let i = 0; i <= shortLen; i++) for (const b of blocks) if (i < b.part.length) out.push(b.part[i]);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) out.push(b.ec[i]);
  return out;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  x => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => x * y % 2 + x * y % 3 === 0,
  (x, y) => (x * y % 2 + x * y % 3) % 2 === 0,
  (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0,
];

// How hard a mask would be to read: long runs, 2x2 blocks, things that look like a finder, an uneven mix.
function penalty(m) {
  const n = m.length;
  let score = 0;
  let dark = 0;
  const line = get => {
    let run = 0;
    let bits = 0;
    for (let i = 0; i < n; i++) {
      const v = get(i);
      run = i && v === get(i - 1) ? run + 1 : 1;
      if (run === 5) score += 3;
      else if (run > 5) score += 1;
      bits = ((bits << 1) | v) & 0x7FF;
      if (i >= 10 && (bits === 0b10111010000 || bits === 0b00001011101)) score += 40;
    }
  };
  for (let a = 0; a < n; a++) {
    line(i => m[a][i]);
    line(i => m[i][a]);
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      dark += m[y][x];
      if (x && y && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x] && m[y][x] === m[y - 1][x - 1]) score += 3;
    }
  }
  return score + 10 * Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n));
}

/** The modules as rows of 0 and 1, without the quiet zone. */
export function qrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= MAX_VERSION && 4 + countBits(version) + bytes.length * 8 > dataBytes(version) * 8) version++;
  if (version > MAX_VERSION) throw new RangeError(`Too long for a QR code: ${bytes.length} bytes`);

  const n = version * 4 + 17;
  const m = Array.from({ length: n }, () => new Uint8Array(n));
  const fixed = Array.from({ length: n }, () => new Uint8Array(n));
  const set = (x, y, v) => { m[y][x] = v ? 1 : 0; fixed[y][x] = 1; };

  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < n && y >= 0 && y < n) set(x, y, ring !== 2 && ring !== 4);
      }
    }
  }
  const spots = ALIGN[version];
  const last = spots.length - 1;
  spots.forEach((cy, i) => spots.forEach((cx, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return; // finders sit there
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }));

  // Which mask and which correction level (M = 00), itself protected; twice, in case a corner is unreadable.
  const format = mask => {
    let rem = mask;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const bits = ((mask << 10) | rem) ^ 0x5412;
    const bit = i => (bits >> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
    set(8, n - 8, 1);
  };
  format(0); // reserves the places before the data goes in
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1F25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = n - 11 + i % 3;
      const b = Math.floor(i / 3);
      set(a, b, (bits >> i) & 1);
      set(b, a, (bits >> i) & 1);
    }
  }

  // The data snakes up and down in columns of two, from the right.
  const words = codewords(bytes, version);
  let at = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // the timing column
    for (let step = 0; step < n; step++) {
      for (const x of [right, right - 1]) {
        const y = ((right + 1) & 2) === 0 ? n - 1 - step : step;
        if (fixed[y][x] || at >= words.length * 8) continue;
        m[y][x] = (words[at >> 3] >> (7 - (at & 7))) & 1;
        at++;
      }
    }
  }

  const flip = mask => {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fixed[y][x] && MASKS[mask](x, y)) m[y][x] ^= 1;
  };
  let best = 0;
  let least = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask);
    format(mask);
    const p = penalty(m);
    if (p < least) { least = p; best = mask; }
    flip(mask); // twice is back to where it was
  }
  flip(best);
  format(best);
  return m;
}

/** An SVG string: square modules in currentColor on nothing. It must stand on a lighter ground to be read. */
export function qrSvg(text, { quiet = 2 } = {}) {
  const m = qrMatrix(text);
  const size = m.length + quiet * 2;
  let d = '';
  m.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      const from = x;
      while (row[x + 1]) x++;
      d += `M${from + quiet} ${y + quiet}h${x - from + 1}v1H${from + quiet}z`;
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" `
    + `role="img" aria-label="QR code"><path fill="currentColor" d="${d}"/></svg>`;
}
