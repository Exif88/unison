// What a camera reads in a picture of the page: the words of the QR code in it, or null. Apple's decoder (qr-decode.jxa.js).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function readQr(png) {
  const folder = mkdtempSync(join(tmpdir(), 'unison-qr-'));
  try {
    const file = join(folder, 'page.png');
    writeFileSync(file, png);
    const run = spawnSync('osascript', ['-l', 'JavaScript', fileURLToPath(new URL('./qr-decode.jxa.js', import.meta.url)), file], { encoding: 'utf8' });
    if (run.status) throw new Error(run.stderr);
    return JSON.parse(run.stdout)[0]?.message ?? null;
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
