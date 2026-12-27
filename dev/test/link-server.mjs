// A sound server with every habit real ones have, for the tests of js/audio/link-source.js. Another origin than the page.
//
//   const s = await linkServer();   s.url('open/song.mp3')   s.close()
//
//   open/…      allows other pages (CORS)          closed/…    plays, but does not allow it
//   hop/…       sends on to open/…, itself without a word about permission (as podcast counters do)
//   sly/…       sends on from open to closed       gone/…      404
//   page/…      a web page where sound should be   radio/…     never ends, no length, no ranges, like Icecast
//   radio-closed/…  the same without permission    stall/…     begins and then says nothing more
//   asleep/…    a song that is announced and never comes
//   drop/…      a station that hangs up after two seconds, again and again
//   nolength/…  a song that comes at once, but does not say how long it is
//
// The sounds are made with ffmpeg on first use and kept in dev/out/link/: 20 s of two tones, 440 Hz left, 660 Hz right.
// low.mp3 has 44.1 kHz, song.aac is bare AAC as stations send it, he.aac the same as HE-AAC, list.pls and list.m3u lead
// to radio/song.mp3.
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FOLDER = fileURLToPath(new URL('../out/link/', import.meta.url));
const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', aac: 'audio/aac', pls: 'audio/x-scpls', m3u: 'audio/x-mpegurl', flac: 'audio/flac', wav: 'audio/wav', m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t' };

function make() {
  mkdirSync(FOLDER, { recursive: true });
  const tones = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=20', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=20',
    '-filter_complex', '[0][1]join=inputs=2:channel_layout=stereo[a]', '-map', '[a]', '-metadata', 'title=Two tones', '-metadata', 'artist=Unison test'];
  const run = (...out) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...tones, ...out]);
  const kinds = { mp3: ['-b:a', '128k'], m4a: ['-c:a', 'aac', '-movflags', '+faststart'], ogg: ['-c:a', 'libopus'], flac: [], wav: [] };
  for (const [ext, args] of Object.entries(kinds)) if (!existsSync(FOLDER + 'song.' + ext)) run(...args, FOLDER + 'song.' + ext);
  if (!existsSync(FOLDER + 'low.mp3')) run('-ar', '44100', '-b:a', '128k', FOLDER + 'low.mp3');
  if (!existsSync(FOLDER + 'song.aac')) run('-ar', '44100', '-c:a', 'aac', '-b:a', '96k', '-f', 'adts', FOLDER + 'song.aac');
  // Only macOS brings an encoder for this one.
  if (!existsSync(FOLDER + 'he.aac') && existsSync('/usr/bin/afconvert')) {
    execFileSync('/usr/bin/afconvert', ['-f', 'adts', '-d', 'aach@44100', '-b', '64000', FOLDER + 'song.wav', FOLDER + 'he.aac']);
  }
  writeFileSync(FOLDER + 'list.pls', '[playlist]\nNumberOfEntries=1\nFile1=/radio/song.mp3\nTitle1=Two Tones FM\n');
  writeFileSync(FOLDER + 'list.m3u', '#EXTM3U\n#EXTINF:-1,Two Tones FM\n/radio/song.mp3\n');
  if (!existsSync(FOLDER + 'song.m3u8')) run('-c:a', 'aac', '-f', 'hls', '-hls_time', '4', '-hls_list_size', '0', FOLDER + 'song.m3u8');
}

export async function linkServer(port = 0) {
  make();
  const asked = [];
  const server = createServer((req, res) => {
    const [, habit, name = ''] = new URL(req.url, 'http://x').pathname.split('/');
    const ext = name.split('.').pop();
    asked.push({ habit, name, origin: req.headers.origin ?? null, range: req.headers.range ?? null });
    const allow = /^(open|radio|stall|page|drop|nolength|asleep)$/.test(habit) ? { 'access-control-allow-origin': '*' } : {};
    if (habit === 'hop') { res.writeHead(302, { location: `/open/${name}` }).end(); return; }
    if (habit === 'sly') { res.writeHead(302, { location: `/closed/${name}`, 'access-control-allow-origin': '*' }).end(); return; }
    if (habit === 'page') { res.writeHead(200, { ...allow, 'content-type': 'text/html' }).end('<h1>Nice song</h1>'); return; }
    let body;
    try { body = readFileSync(FOLDER + name); } catch {}
    if (habit === 'gone' || !body) { res.writeHead(404, { 'access-control-allow-origin': '*' }).end(); return; }
    const type = { ...allow, 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'no-store' };

    if (habit === 'asleep') { res.writeHead(200, { ...type, 'content-length': body.length }); res.flushHeaders(); return; }
    if (habit === 'nolength') { res.writeHead(200, type); res.write(body.subarray(0, 1000)); res.end(body.subarray(1000)); return; }
    if (/^(radio|stall|drop)/.test(habit)) {
      res.writeHead(200, { ...type, 'icy-name': 'Two Tones FM' });
      // Whole frames only: a cut one would crack. A second at a time at 128 kbit/s, two seconds ahead, as stations do.
      // (Not with the other files: there the cutting has to cope with it, as after a real break.)
      const frame = 384, second = /^(song|quiet)\.mp3$/.test(name) ? frame * Math.round(16000 / frame) : Math.round(body.length / 20);
      let at = ext === 'mp3' ? body.indexOf(Buffer.from([0xff, 0xfb])) : 0;
      const start = at < 0 ? 0 : at;
      at = start;
      const send = n => { for (let i = 0; i < n; i++) { if (at + second > body.length) at = start; res.write(body.subarray(at, at + second)); at += second; } };
      send(3);
      if (habit === 'stall') return;
      if (habit === 'drop') { setTimeout(() => res.destroy(), 2000); return; }
      const timer = setInterval(() => send(1), 1000);
      res.on('close', () => clearInterval(timer));
      return;
    }
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const from = +range[1], to = Math.min(body.length - 1, range[2] ? +range[2] : Infinity);
      res.writeHead(206, { ...type, 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${to}/${body.length}`, 'content-length': to - from + 1 });
      res.end(body.subarray(from, to + 1));
    } else res.writeHead(200, { ...type, 'accept-ranges': 'bytes', 'content-length': body.length }).end(body);
  });
  await new Promise(done => server.listen(port, '127.0.0.1', done));
  // 127.0.0.1 and localhost are two origins, and both count as safe places.
  return { asked, url: path => `http://127.0.0.1:${server.address().port}/${path}`, close() { server.closeAllConnections(); server.close(); } };
}
