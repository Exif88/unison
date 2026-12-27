// Many devices can play, one after the other, but everybody hears one stream. So its packets carry numbers that only ever
// rise, whoever they come from: the players then throw away by themselves whatever is late from the one before.
//
// A turn = one source on one device. Every packet says which turn it belongs to, in the spare field of its header
// (packet.js), so the first one that arrives is enough to know that somebody new plays. Pages from before do not look at it.
import { CODEC_PCM, FLAG_START } from '../net/packet.js';

const FLAGS = 3, SEQ = 4, PTS = 8, TURN = 22;
const RAW_ONLY = 0x8000;      // this device cannot make Opus, so everybody gets PCM
const MOST = 0x7fff;

// Between two turns. More than ever is on its way at one time; but less than the 5 s after which the player takes a late
// packet for a new stream, and more than the 2 s up to which it counts a hole as lost packets.
const GAP = 250;
const SEEN = 1024;

const SLEW = 5e-4;            // what the players follow without a hitch (player.js)
const STEP = 40;              // ms: beyond this it is a clock that jumped, not one that was corrected

export const readTurn = buf => {
  const v = new DataView(buf), field = v.getUint16(TURN, true);
  return { n: field & MOST, rawOnly: (field & RAW_ONLY) !== 0, isRaw: v.getUint8(1) === CODEC_PCM };
};
export const newerTurn = (n, than) => than == null || (n !== than && ((n - than) & MOST) < 0x4000);
export const firstTurn = () => Math.floor(Math.random() * MOST);
export const nextTurn = n => (n + 1) & MOST;

// On the device that plays: from its own count and its own time to the room's. `toRoom` = its clock. That clock is
// corrected all the time and sometimes jumps; what goes out follows softly, because everybody plays by it.
export class Stamp {
  #toRoom; #field; #base; #first = null; #shift = null; #at = 0;

  constructor({ toRoom, turn, high, rawOnly }) {
    this.#toRoom = toRoom;
    this.#field = turn | (rawOnly ? RAW_ONLY : 0);
    this.#base = high < 0 ? 0 : high + GAP;
  }

  // Both forms of one frame. Returns its number in the room.
  put(seq, ptsLocal, bufs) {
    const want = this.#toRoom(ptsLocal) - ptsLocal;
    const off = this.#shift === null ? Infinity : want - this.#shift;
    const jumps = Math.abs(off) > STEP;
    const most = Math.max(0, ptsLocal - this.#at) * SLEW;
    this.#shift = jumps ? want : this.#shift + Math.max(-most, Math.min(most, off));
    this.#at = ptsLocal;
    this.#first ??= seq;
    const number = this.#base + seq - this.#first;
    for (const buf of bufs) {
      if (!buf) continue;
      const v = new DataView(buf);
      v.setUint32(SEQ, number, true);
      v.setFloat64(PTS, v.getFloat64(PTS, true) + this.#shift, true);
      v.setUint16(TURN, this.#field, true);
      if (jumps) v.setUint8(FLAGS, v.getUint8(FLAGS) | FLAG_START);
    }
    return number;
  }
}

// In the middle of the room: what goes out to everybody.
export class Stream {
  high = -1;                  // the newest number given out
  #turn = null; #shift = 0;
  #seen = new Float64Array(SEEN).fill(-1);

  // False for a packet that was here before: when the way changes, some come twice. Mostly the numbers fit already, the one
  // who plays has heard the stream so far. They do not when two start at the same moment, or somebody was away meanwhile.
  pass(buf, turn) {
    const v = new DataView(buf), seq = v.getUint32(SEQ, true);
    if (turn !== this.#turn) {
      this.#turn = turn;
      this.#shift = seq > this.high ? 0 : this.high + GAP - seq;
    }
    const number = seq + this.#shift, key = number * 2 + (v.getUint8(1) === CODEC_PCM ? 0 : 1);
    if (number < 0 || this.#seen[key % SEEN] === key) return false;
    this.#seen[key % SEEN] = key;
    this.high = Math.max(this.high, number);
    if (this.#shift) v.setUint32(SEQ, number, true);
    return true;
  }
}
