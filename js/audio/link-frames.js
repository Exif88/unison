// Cuts a stream of bytes into the frames an AudioDecoder takes: mp3 (MPEG audio, layer 3) and AAC (ADTS). One joins a
// station anywhere, so the beginning is searched for: a header counts only when the next one is where it says.
const MP3_RATES = [44100, 48000, 32000];
const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
const KBITS_1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]; // MPEG 1
const KBITS_2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];     // MPEG 2 and 2.5

// { size, head, frames, rate, format, config } or null. `size` in bytes, `head` = how much of it the decoder must not see.
export function readHeader(b, i) {
  if (i + 7 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const layer = b[i + 1] >> 1 & 3;
  if (layer === 1) {
    const version = b[i + 1] >> 3 & 3, kbit = b[i + 2] >> 4, r = b[i + 2] >> 2 & 3;
    if (version === 1 || !kbit || kbit === 15 || r === 3) return null;
    const isOne = version === 3, rate = MP3_RATES[r] / (isOne ? 1 : version === 2 ? 2 : 4);
    const size = Math.floor((isOne ? 144 : 72) * (isOne ? KBITS_1 : KBITS_2)[kbit] * 1000 / rate) + (b[i + 2] >> 1 & 1);
    const channels = b[i + 3] >> 6 === 3 ? 1 : 2;
    return { size, head: 0, frames: isOne ? 1152 : 576, rate, format: `mp3 ${rate} ${channels}`, config: { codec: 'mp3', sampleRate: rate, numberOfChannels: channels } };
  }
  if (layer === 0 && (b[i + 1] & 0xf0) === 0xf0) {
    const r = b[i + 2] >> 2 & 15, rate = AAC_RATES[r], object = (b[i + 2] >> 6) + 1;
    const channels = (b[i + 2] & 1) << 2 | b[i + 3] >> 6;
    const size = (b[i + 3] & 3) << 11 | b[i + 4] << 3 | b[i + 5] >> 5, head = b[i + 1] & 1 ? 7 : 9;
    if (!rate || size <= head || !channels || channels > 2) return null;
    // The decoder gets the bare frames and the two bytes that say what they are: every browser takes that.
    const description = new Uint8Array([object << 3 | r >> 1, (r & 1) << 7 | channels << 3]);
    return { size, head, frames: 1024, rate, format: `aac ${object} ${rate} ${channels}`, config: { codec: 'mp4a.40.' + object, sampleRate: rate, numberOfChannels: channels, description } };
  }
  return null;
}

export class FrameCutter {
  skipped = 0;                   // bytes that belonged to no frame since the last good one
  #have = new Uint8Array(0);
  #locked = '';                  // the format we are in: then a header needs no second one as a witness

  // Returns whole frames: { data, format, config, frames, rate }. What is left waits for the next bytes.
  push(bytes) {
    const b = new Uint8Array(this.#have.length + bytes.length);
    b.set(this.#have);
    b.set(bytes, this.#have.length);
    const out = [];
    let i = 0;
    while (i + 7 <= b.length) {
      if (b[i] === 0x49 && b[i + 1] === 0x44 && b[i + 2] === 0x33) { // "ID3": titles and pictures at the start of a file
        if (i + 10 > b.length) break;
        const size = 10 + (b[i + 6] << 21 | b[i + 7] << 14 | b[i + 8] << 7 | b[i + 9]);
        if (i + size > b.length && size < 5_000_000) break;
        i += size;
        continue;
      }
      const h = readHeader(b, i);
      if (h && i + h.size > b.length) break;
      const next = h && i + h.size + 7 <= b.length ? readHeader(b, i + h.size) : undefined;
      if (h && (h.format === this.#locked || next?.format === h.format)) {
        out.push({ data: b.slice(i + h.head, i + h.size), format: h.format, config: h.config, frames: h.frames, rate: h.rate });
        this.#locked = h.format;
        this.skipped = 0;
        i += h.size;
      } else if (h && next === undefined) break; // the witness has not arrived yet
      else { this.#locked = ''; this.skipped++; i++; }
    }
    this.#have = b.slice(Math.min(i, b.length));
    return out;
  }
}
