// Many players, one stream (js/session/turns.js), and the bit rate of whoever plays (js/session/rate.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Stamp, Stream, firstTurn, newerTurn, nextTurn, readTurn } from '../../js/session/turns.js';
import { FAR, NEAR, Rate } from '../../js/session/rate.js';
import { CODEC_OPUS, CODEC_PCM, FLAG_START, decodePacket, encodePacket } from '../../js/net/packet.js';

const packet = (seq, pts, { codec = CODEC_PCM, flags = 0 } = {}) => encodePacket({ seq, pts, frames: 480, flags, data: new Uint8Array(8) }, { codec });

test('turns count on, also over the end, and an older one is known as older', () => {
  assert.ok(newerTurn(5, null) && newerTurn(6, 5) && !newerTurn(5, 5) && !newerTurn(4, 5));
  assert.equal(nextTurn(0x7fff), 0);
  assert.ok(newerTurn(0, 0x7fff) && !newerTurn(0x7fff, 0));
  assert.ok(firstTurn() >= 0 && firstTurn() <= 0x7fff);
});

test('the packets of a turn carry it, their number in the room, and room time', () => {
  const stamp = new Stamp({ toRoom: ms => ms + 1000, turn: 77, high: 500, rawOnly: true });
  const a = packet(9, 100), b = packet(9, 93.5, { codec: CODEC_OPUS });
  assert.equal(stamp.put(9, 100, [b, a]), 750);
  const pcm = decodePacket(a), opus = decodePacket(b);
  assert.deepEqual([pcm.seq, pcm.pts, pcm.flags & FLAG_START], [750, 1100, FLAG_START]);
  assert.deepEqual([opus.seq, opus.pts], [750, 1093.5]);
  assert.deepEqual(readTurn(a), { n: 77, rawOnly: true, isRaw: true });
  assert.deepEqual(readTurn(b), { n: 77, rawOnly: true, isRaw: false });
  const c = packet(10, 110);
  assert.equal(stamp.put(10, 110, [null, c]), 751);
  assert.equal(decodePacket(c).flags, 0);
});

test('a corrected clock does not tear the stream, one that jumped starts it anew', () => {
  let off = 0;
  const stamp = new Stamp({ toRoom: ms => ms + off, turn: 1, high: -1, rawOnly: false });
  const pts = [], starts = [];
  for (let i = 0; i < 6000; i++) {
    if (i === 1000) off = 8;    // another path: what is known of the other clock was 8 ms wrong
    if (i === 5000) off = 300;  // this device slept
    const p = packet(i, i * 10);
    stamp.put(i, i * 10, [null, p]);
    const d = decodePacket(p);
    pts.push(d.pts);
    if (d.flags & FLAG_START) starts.push(i);
  }
  assert.deepEqual(starts, [0, 5000]);
  for (let i = 1; i < 5000; i++) assert.ok(Math.abs(pts[i] - pts[i - 1] - 10) < 0.0051, `${i}: ${pts[i] - pts[i - 1]}`);
  assert.ok(Math.abs(pts[4900] - 49_008) < 0.01, 'and it gets there');
  assert.equal(pts[5000], 50_300);
});

test('one line of rising numbers from everybody, each packet once', () => {
  const s = new Stream();
  const pass = (seq, turn, more) => { const p = packet(seq, 0, more); return s.pass(p, turn) ? decodePacket(p).seq : null; };
  assert.deepEqual([0, 1, 2].map(n => pass(n, 'a1')), [0, 1, 2]);
  assert.equal(pass(2, 'a1'), null, 'the same packet over the other way');
  assert.equal(pass(2, 'a1', { codec: CODEC_OPUS }), 2, 'the other form of it');
  // b has heard up to 1 and so starts at 251: fits as it is.
  assert.deepEqual([251, 252].map(n => pass(n, 'b1')), [251, 252]);
  // c started at the same moment, knowing as little: moved behind b.
  assert.deepEqual([251, 252, 254, 253].map(n => pass(n, 'c1')), [502, 503, 505, 504]);
  assert.equal(s.high, 505);
  // a, which was away for long, goes on with old numbers.
  assert.deepEqual([40, 39, 41].map(n => pass(n, 'a2')), [755, 754, 756]);
});

// A way up that carries `kbit`: what does not fit waits, and more than 200 ms of it is thrown away.
function drive(rate, kbit, seconds, state = { t: 0, waiting: 0, dropped: 0 }) {
  const seen = [];
  let bits = rate.bits;
  for (let i = 0; i < seconds * 4; i++) {
    state.t += 250;
    state.waiting = Math.max(0, state.waiting + 250 * (bits / 1000 / kbit - 1));
    if (state.waiting > 200) { state.dropped += Math.round((state.waiting - 200) / 10); state.waiting = 200; }
    bits = rate.look({ dropped: state.dropped, waitingMs: state.waiting }, state.t);
    seen.push({ bits, dropped: state.dropped });
  }
  return { seen, state };
}

test('a thin way up: fewer bits within seconds, then nothing is lost any more', () => {
  const rate = new Rate();
  rate.begin(0);
  const { seen } = drive(rate, 80, 60);
  const settled = seen.findIndex(s => s.bits < 80_000);
  assert.ok(settled < 4 * 6, `after ${settled / 4} s`);
  const tail = seen.slice(settled + 8), lost = tail.at(-1).dropped - tail[0].dropped;
  assert.ok(lost < 30, `${lost} packets in the rest of the minute`);
  assert.ok(seen.at(-1).bits >= 40_000);
});

test('a good way up keeps all bits, and gets them back after a bad moment', () => {
  const rate = new Rate();
  rate.begin(0);
  assert.ok(drive(rate, 2000, 30).seen.every(s => s.bits === NEAR));
  const { state } = drive(rate, 60, 8);
  assert.ok(rate.bits < 100_000);
  drive(rate, 2000, 120, state);
  assert.equal(rate.bits, NEAR);
  rate.cap = FAR;
  assert.equal(rate.bits, FAR);
});
