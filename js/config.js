export const VERSION = 2; // 2: every device can be the one that plays
export const RATE = 48000;
export const FRAME = 480; // 10 ms: short enough for films, long enough for Opus

// No 0/O, 1/I/L: people read these to each other across a room.
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LENGTH = 6;

// Lining the devices up while the music plays (js/sync/check.js), instead of with chirps. Off: in the lab it has moved a
// device by 1.5 ms that was right before. It must never do that.
export const LINE_UP_DURING_MUSIC = false;

export const DELAY = {
  min: 40,
  max: 2000,
  music: 350,  // rides out a bad second of Wi-Fi
  film: 90,    // below what people notice between lips and voice
};

// Our relay (relay/): a small computer at home, reachable through Tailscale Funnel. Sometimes it is off.
const HOME_RELAY = 'wss://atlas.tail34c2da.ts.net:8443/mqtt';

// Another one can be given in the address as ?relay=wss://… It then replaces all others, and the link for the other
// devices carries it along.
export const OWN_RELAY = new URLSearchParams(globalThis.location?.search).get('relay');

// Public MQTT brokers over secure WebSockets. All are used at once; one that answers is enough.
export const RELAYS = OWN_RELAY ? [OWN_RELAY] : [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://public:public@public.cloud.shiftr.io/',
  'wss://broker.emqx.io:8084/mqtt',
  'wss://iot.coreflux.cloud/mqtt',
  HOME_RELAY,
];

// Where sound may go when two devices cannot reach each other directly (often so on mobile networks). Only our own
// relay, never the public brokers above. null = direct connections only.
export const SOUND_RELAY = OWN_RELAY || HOME_RELAY;

// Only used to find the direct way between two devices. No sound passes through them.
export const ICE_SERVERS = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] },
];

// The room that is always there (home/). Its name stands on the start page of every device, for everybody to see; that lets nobody
// in. Its code does, so it never stands in here or anywhere else in public: a device asks for it once and remembers it.
export const HOME = 'Home';

// The address that opens a room.
export const linkFor = code =>
  `${location.origin}${location.pathname.replace(/index\.html$/, '')}${OWN_RELAY ? '?relay=' + encodeURIComponent(OWN_RELAY) : ''}#${code}`;

// One per device, in the order they attach. The host keeps the first one.
export const COLORS = [
  { id: 'chalk', hex: '#E9E6DF' },
  { id: 'coral', hex: '#FF6B57' },
  { id: 'sky', hex: '#5AB8FF' },
  { id: 'lime', hex: '#B8E04A' },
  { id: 'pink', hex: '#FF7AC6' },
  { id: 'amber', hex: '#FFB52E' },
  { id: 'mint', hex: '#3FDCA5' },
  { id: 'violet', hex: '#A48BFF' },
  { id: 'rust', hex: '#D9793D' },
];

export function newCode() {
  const bytes = crypto.getRandomValues(new Uint32Array(CODE_LENGTH));
  return Array.from(bytes, b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

// Forgiving: lower case, spaces and dashes are fine. Letters no code contains are dropped, so a typing mistake shows.
export function cleanCode(text) {
  return [...String(text || '').toUpperCase()].filter(c => CODE_ALPHABET.includes(c)).join('').slice(0, CODE_LENGTH);
}

export function isCode(text) {
  return text.length === CODE_LENGTH && [...text].every(c => CODE_ALPHABET.includes(c));
}
