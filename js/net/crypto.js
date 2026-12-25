// From the room code to a topic and a key. The meeting points are public: anybody can watch them, so all they get to
// see is a topic that says nothing and content only somebody who knows the code can read or make.
//
// The code is short (31^6, about 2^30), so the only protection against trying them all is that each try is slow. The
// salt cannot be random: the code is all two strangers have in common.

const ROUNDS = 500_000; // 45 to 80 ms on an M4 (Chrome, Safari), so under 300 ms on the oldest iPhone that can attach
const PREFIX = 'unison1/'; // our own relay carries nothing else (relay/relay.py)

const text = new TextEncoder();
const hex = bits => Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, '0')).join('');

const rooms = new Map(); // code → promise: the signal and the pipe of a page need the same room

// → { topic, pass, key }. pass goes only to our own relay: whoever saw the topic on a public broker does not have it.
export function deriveRoom(code) {
  if (!rooms.has(code)) rooms.set(code, derive(code));
  return rooms.get(code);
}

async function derive(code) {
  const { subtle } = crypto;
  const word = await subtle.importKey('raw', text.encode(code), 'PBKDF2', false, ['deriveBits']);
  // One hash block only: asking for more would double our work, but not that of somebody guessing.
  const slow = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: text.encode('unison room 1'), iterations: ROUNDS }, word, 256);
  const root = await subtle.importKey('raw', slow, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const part = info => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: text.encode(info) });
  return {
    topic: PREFIX + hex(await subtle.deriveBits(part('topic'), root, 128)),
    pass: hex(await subtle.deriveBits(part('pass'), root, 128)),
    key: await subtle.deriveKey(part('key'), root, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  };
}

// 12 random bytes, then the content. The label is not sent, but both sides have to agree on it: that ties a message to
// its place, so nobody in between can pass it off as something else.
export async function sealBytes(room, bytes, label = '') {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: text.encode(label) }, room.key, bytes);
  const out = new Uint8Array(12 + body.byteLength);
  out.set(iv);
  out.set(new Uint8Array(body), 12);
  return out;
}

// → ArrayBuffer, or null for anything not made with this room's key and label.
export async function unsealBytes(room, bytes, label = '') {
  try {
    const iv = bytes.subarray(0, 12);
    return await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: text.encode(label) }, room.key, bytes.subarray(12));
  } catch { return null; }
}

// The same for small JSON.
export const seal = (room, message) => sealBytes(room, text.encode(JSON.stringify(message)));

export async function unseal(room, bytes) {
  const body = await unsealBytes(room, bytes);
  try { return body && JSON.parse(new TextDecoder().decode(body)); } catch { return null; }
}
