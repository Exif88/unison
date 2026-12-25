// A short sound as text (16 bit), so a chirp can travel inside the JSON channel.
export function packSamples(samples) {
  const v = new DataView(new ArrayBuffer(samples.length * 2));
  for (let i = 0; i < samples.length; i++) v.setInt16(i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  const bytes = new Uint8Array(v.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

export function unpackSamples(text) {
  const s = atob(text);
  const v = new DataView(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) v.setUint8(i, s.charCodeAt(i));
  return Float32Array.from({ length: s.length >> 1 }, (_, i) => v.getInt16(i * 2, true) / 32767);
}
