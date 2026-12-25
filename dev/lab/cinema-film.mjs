// Makes the test films for the cinema part, in code, with ffmpeg:  node dev/lab/cinema-film.mjs [scene]
//   dev/out/cinema-film.mp4    1920x1080, 30 pictures a second, 75 s
// Every full second the picture flashes white for 3 pictures and a beep starts at the same instant. Every picture carries
// its own number as 12 light or dark blocks along the top (lowest bit first, 40 px each, from x = 40, y = 40), so a
// measurement can tell exactly which picture was shown when, and which never was.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FPS = 30;
export const SECONDS = 75;
const W = 1920, H = 1080, RATE = 48000;
const OUT = fileURLToPath(new URL('../out/', import.meta.url));

function rect(plane, stride, x, y, w, h, v) {
  for (let r = y; r < y + h; r++) plane.fill(v, r * stride + x, r * stride + x + w);
}

function picture(n) {
  const buf = Buffer.alloc(W * H * 3 / 2, 128);
  const luma = buf.subarray(0, W * H);
  const flash = n % FPS < 3;
  // A dim "scene" with a ramp, so black detection and colours have something to work on.
  for (let y = 0; y < H; y++) luma.fill(flash ? 235 : 40 + (y * 50 / H | 0), y * W, y * W + W);
  if (!flash) {
    rect(luma, W, (n * 12) % (W - 80), 420, 80, 360, 200); // something that moves, to see stutter by eye
    // Two areas of plain colour: one warm, one cool.
    for (let y = 440; y < 520; y++) {
      const u = W * H + y * W / 2, v = u + W * H / 4;
      buf.fill(90, u + 100, u + 260); buf.fill(190, v + 100, v + 260);
      buf.fill(190, u + 700, u + 860); buf.fill(90, v + 700, v + 860);
    }
  }
  rect(luma, W, 0, 0, W, 120, 16);
  for (let b = 0; b < 12; b++) if (n >> b & 1) rect(luma, W, 40 + b * 40, 40, 40, 40, 235);
  return buf;
}

function wav() {
  const n = RATE * SECONDS;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let s = 0; s < SECONDS; s++) {
    for (let i = 0; i < RATE * 0.06; i++) {
      const v = Math.cos(2 * Math.PI * 1000 * i / RATE) * 0.7 * Math.min(1, (RATE * 0.06 - i) / 480) * 32767 | 0;
      buf.writeInt16LE(v, 44 + (s * RATE + i) * 4);
      buf.writeInt16LE(v, 46 + (s * RATE + i) * 4);
    }
  }
  return buf;
}

export async function makeFilm() {
  const out = join(OUT, 'cinema-film.mp4');
  if (existsSync(out)) return out;
  await mkdir(OUT, { recursive: true });
  const sound = join(OUT, 'cinema-film.wav');
  const part = join(OUT, 'cinema-film.part.mp4');
  await writeFile(sound, wav());
  // FLAC: the beep starts on the exact sample, no encoder delay and no pre-echo in the measurement.
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${W}x${H}`,
    '-r', String(FPS), '-i', '-', '-f', 'wav', '-i', sound, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-g', '60',
    '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:a', 'flac', '-strict', '-2', '-movflags', '+faststart', part], { stdio: ['pipe', 'inherit', 'inherit'] });
  const ended = new Promise((ok, no) => ff.on('close', c => c ? no(new Error('ffmpeg ' + c)) : ok()));
  for (let n = 0; n < FPS * SECONDS; n++) {
    if (!ff.stdin.write(picture(n))) await new Promise(r => ff.stdin.once('drain', r));
  }
  ff.stdin.end();
  await ended;
  await rename(part, out);
  return out;
}

// Something to look at for cinema-view.html: ten silent minutes of the lake that cinema-shots.mjs took as "quiet".
async function makeScene() {
  const out = join(OUT, 'cinema-scene.mp4');
  await mkdir(OUT, { recursive: true });
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-r', '24', '-i', join(OUT, 'cinema-quiet.png'),
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '600', '-vf', 'crop=1440:602:0:190,scale=1920:804', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-g', '240',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', out], { stdio: 'inherit' });
  await new Promise((ok, no) => ff.on('close', c => c ? no(new Error('ffmpeg ' + c)) : ok()));
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await (process.argv[2] === 'scene' ? makeScene() : makeFilm()));
