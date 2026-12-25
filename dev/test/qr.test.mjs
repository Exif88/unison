// The codes are read back by Apple's decoder (qr-decode.jxa.js), so a mistake in ours cannot agree with itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';
import { qrMatrix, qrSvg } from '../../js/ui/qr.js';

// Draws the SVG the way a browser would: the path holds nothing but one-module-high bars.
function pixels(svg) {
  const size = +svg.match(/viewBox="0 0 (\d+)/)[1];
  const rows = Array.from({ length: size }, () => new Uint8Array(size));
  let bars = 0;
  for (const [, x, y, w, back] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1H(\d+)z/g)) {
    assert.equal(x, back);
    rows[y].fill(1, +x, +x + +w);
    bars++;
  }
  assert.equal(bars, svg.split('M').length - 1, 'a bar the test does not understand');
  return rows;
}

function png(rows, scale = 6) {
  const n = rows.length * scale;
  const raw = Buffer.alloc((n + 1) * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) raw[y * (n + 1) + 1 + x] = rows[Math.floor(y / scale)][Math.floor(x / scale)] ? 0 : 255;
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(n, 0);
  head.writeUInt32BE(n, 4);
  head[8] = 8; // grey, 8 bit
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('Apple reads every length back', { skip: process.platform !== 'darwin' && 'needs macOS' }, () => {
  const filler = 'abcdefghijklmnopqrstuvwxyz0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ/#';
  const texts = ['A', 'https://exif88.github.io/unison/#K7MX2P', 'https://192.168.178.42:8443/unison/#K7MX2P', 'Grüße, 音楽 🎶'];
  // The last length of every version and the first of the next one: where counting mistakes would show.
  for (const n of [14, 15, 26, 27, 42, 43, 62, 63, 84, 85, 106, 107, 122, 123, 152, 153, 180, 181, 213]) {
    texts.push(filler.repeat(4).slice(0, n));
  }
  const dir = mkdtempSync(join(tmpdir(), 'unison-qr-'));
  try {
    const files = texts.map((t, i) => {
      const file = join(dir, `${i}.png`);
      writeFileSync(file, png(pixels(qrSvg(t, { quiet: 4 }))));
      return file;
    });
    const run = spawnSync('osascript', ['-l', 'JavaScript', fileURLToPath(new URL('./qr-decode.jxa.js', import.meta.url)), ...files], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const read = JSON.parse(run.stdout);
    texts.forEach((t, i) => {
      assert.equal(read[i]?.message, t, `length ${t.length}`);
      assert.equal(read[i].level, 'M');
      assert.equal(read[i].version, (qrMatrix(t).length - 17) / 4);
    });
    assert.deepEqual([...new Set(read.map(r => r.version))].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('smallest version that fits, and an honest no above the last', () => {
  assert.equal(qrMatrix('x'.repeat(14)).length, 21);
  assert.equal(qrMatrix('x'.repeat(15)).length, 25);
  assert.equal(qrMatrix('x'.repeat(213)).length, 57);
  assert.throws(() => qrMatrix('x'.repeat(214)), RangeError);
});

test('quiet zone is part of the drawing', () => {
  assert.match(qrSvg('A'), /viewBox="0 0 25 25"/);
  assert.match(qrSvg('A', { quiet: 0 }), /viewBox="0 0 21 21"/);
});
