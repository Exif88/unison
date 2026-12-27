// One sound packet on the wire. Little endian, 24 bytes of header:
//   0 u8  kind (1 = sound)      1 u8  codec (0 PCM16, 1 Opus)   2 u8 channels   3 u8 flags
//   4 u32 seq                   8 f64 pts (host ms of the first sample)
//  16 u16 frames per channel   18 u16 length of the main payload   20 u16 length of prev   22 u16 turn: whose sound it is
//                                                              (js/session/turns.js, which writes it)
// then the payload, then the payload of the packet before (or nothing).

export const KIND_AUDIO = 1;
export const CODEC_PCM = 0;
export const CODEC_OPUS = 1;
export const FLAG_START = 1; // the stream starts anew here: forget everything before it
const HEAD = 24;

const bytesOf = d => d instanceof Uint8Array ? d : ArrayBuffer.isView(d)
  ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d);

export function encodePacket({ seq, pts, frames, channels = 2, flags = 0, data }, { codec, prev = null } = {}) {
  const main = bytesOf(data);
  const old = prev ? bytesOf(prev) : null;
  const out = new ArrayBuffer(HEAD + main.length + (old ? old.length : 0));
  const v = new DataView(out);
  v.setUint8(0, KIND_AUDIO);
  v.setUint8(1, codec);
  v.setUint8(2, channels);
  v.setUint8(3, flags);
  v.setUint32(4, seq >>> 0, true);
  v.setFloat64(8, pts, true);
  v.setUint16(16, frames, true);
  v.setUint16(18, main.length, true);
  v.setUint16(20, old ? old.length : 0, true);
  const bytes = new Uint8Array(out);
  bytes.set(main, HEAD);
  if (old) bytes.set(old, HEAD + main.length);
  return out;
}

// The same packet without its copy of the one before. Everything else stays, whoever wrote it.
export function withoutPrev(buf) {
  const v = new DataView(buf), end = HEAD + v.getUint16(18, true);
  if (!v.getUint16(20, true)) return buf;
  const out = buf.slice(0, end);
  new DataView(out).setUint16(20, 0, true);
  return out;
}

export function decodePacket(buf) {
  if (!buf || buf.byteLength < HEAD) return null;
  const v = new DataView(buf);
  if (v.getUint8(0) !== KIND_AUDIO) return null;
  const len = v.getUint16(18, true);
  const oldLen = v.getUint16(20, true);
  if (HEAD + len + oldLen > buf.byteLength) return null;
  return {
    codec: v.getUint8(1),
    channels: v.getUint8(2),
    flags: v.getUint8(3),
    seq: v.getUint32(4, true),
    pts: v.getFloat64(8, true),
    frames: v.getUint16(16, true),
    // Copies, so an Int16Array view on them is always aligned.
    data: new Uint8Array(buf.slice(HEAD, HEAD + len)),
    prev: oldLen ? new Uint8Array(buf.slice(HEAD + len, HEAD + len + oldLen)) : null,
  };
}
