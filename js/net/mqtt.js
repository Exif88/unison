// The part of MQTT 3.1.1 we need, over a WebSocket: connect, subscribe, publish without receipts, keep alive.
//
//   const c = new MqttClient('wss://…/mqtt');
//   c.onmessage = (topic, bytes) => {};  c.onclose = reason => {};      // onclose comes exactly once, also when open() fails
//   await c.open();  await c.subscribe(topic);  c.publish(topic, bytes);  c.probe();  c.close();
//
// A broker that wants a name gets it in the address: wss://name:password@host/path.
// One client is one connection. Connecting again is up to the caller (signal.js).

const CONNACK = 2, PUBLISH = 3, SUBACK = 9;

const KEEPALIVE_S = 60;      // what we promise; brokers cut us off after 1.5 times this
const PING_MS = 25_000;      // a hidden tab runs timers only once a minute, which still keeps the promise
const REPLY_MS = 10_000;
const PROBE_MS = 4_000;
const MAX_PACKET = 256 * 1024; // anybody can publish to a public broker: never buffer without an end

const text = new TextEncoder();
const EMPTY = new Uint8Array(0);

function str(s) {
  const b = text.encode(s);
  return [b.length >> 8, b.length & 255, ...b];
}

export function packet(first, head = [], payload = EMPTY) {
  const len = [];
  let n = head.length + payload.length;
  do { len.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7; } while (n);
  const out = new Uint8Array(1 + len.length + head.length + payload.length);
  out[0] = first;
  out.set(len, 1);
  out.set(head, 1 + len.length);
  out.set(payload, 1 + len.length + head.length);
  return out;
}

// Packets may arrive split over several WebSocket messages, or several in one. Calls take(first byte, body) for each
// complete one and returns what is left over.
export function parse(buf, take) {
  let at = 0;
  for (;;) {
    let len = 0, i = at + 1, shift = 0, b;
    do {
      if (shift > 21) throw new Error('bad length');
      if (i >= buf.length) return buf.subarray(at);
      b = buf[i++];
      len += (b & 127) << shift;
      shift += 7;
    } while (b & 128);
    if (len > MAX_PACKET) throw new Error('packet too big');
    if (i + len > buf.length) return buf.subarray(at);
    take(buf[at], buf.subarray(i, i + len));
    at = i + len;
  }
}

export class MqttClient {
  onmessage = null;
  onclose = null;
  #url; #ws = null; #left = EMPTY; #wait = null; #pinger = 0; #unanswered = false; #probe = 0; #over = null;

  constructor(url) { this.#url = url; }

  async open() {
    const reply = this.#reply(CONNACK);
    try {
      const url = new URL(this.#url);
      const login = [url.username, url.password].filter(Boolean).map(decodeURIComponent);
      url.username = url.password = '';
      const ws = this.#ws = new WebSocket(url.href, 'mqtt');
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        const id = 'u' + Array.from(crypto.getRandomValues(new Uint8Array(9)), b => b.toString(16).padStart(2, '0')).join('');
        const flags = 2 /* clean session */ | [0, 0x80, 0xc0][login.length];
        ws.send(packet(0x10, [...str('MQTT'), 4, flags, KEEPALIVE_S >> 8, KEEPALIVE_S & 255, ...str(id), ...login.flatMap(str)]));
      };
      ws.onmessage = e => this.#data(new Uint8Array(e.data));
      ws.onerror = () => this.#end('unreachable');
      ws.onclose = () => this.#end('closed by the relay');
    } catch (e) { this.#end(e.message); } // not a URL, or ws:// from an https page
    if ((await reply)[1] !== 0) throw this.#end('refused');
    this.#pinger = setInterval(() => {
      if (this.#unanswered) return this.#end('no answer');
      this.#ping();
    }, PING_MS);
  }

  async subscribe(topic) {
    const reply = this.#reply(SUBACK);
    this.#send(packet(0x82, [0, 1, ...str(topic), 0]));
    if ((await reply)[2] & 128) throw this.#end('topic refused');
  }

  publish(topic, payload) { this.#send(packet(PUBLISH << 4, str(topic), payload)); }

  // Is it still there? After sleep or a change of network a socket can look open for minutes although it is dead.
  probe() {
    if (this.#over || this.#probe) return;
    this.#ping();
    this.#probe = setTimeout(() => this.#end('no answer'), PROBE_MS);
  }

  close() {
    this.onclose = null;
    this.#send(packet(0xe0));
    this.#end('closed');
  }

  #ping() {
    this.#unanswered = true;
    this.#send(packet(0xc0));
  }

  #send(bytes) { if (this.#ws?.readyState === 1) this.#ws.send(bytes); }

  #reply(type) {
    if (this.#over) return Promise.reject(this.#over);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#end('no answer'), REPLY_MS);
      const settle = fn => value => { clearTimeout(timer); this.#wait = null; fn(value); };
      this.#wait = { type, resolve: settle(resolve), reject: settle(reject) };
    });
  }

  #data(chunk) {
    this.#unanswered = false; // whatever it says, it is alive
    clearTimeout(this.#probe);
    this.#probe = 0;
    if (this.#left.length) {
      const both = new Uint8Array(this.#left.length + chunk.length);
      both.set(this.#left);
      both.set(chunk, this.#left.length);
      chunk = both;
    }
    try { this.#left = parse(chunk, (first, body) => this.#packet(first, body)); } catch (e) { this.#end(e.message); }
  }

  #packet(first, body) {
    const type = first >> 4;
    if (this.#over) return;
    if (type === this.#wait?.type) return this.#wait.resolve(body.slice());
    // Retained = stored by the broker some time ago. Nothing we send is stored, so that is somebody else's.
    if (type !== PUBLISH || first & 1) return;
    const end = 2 + (body[0] << 8 | body[1]);
    const start = end + (first & 6 ? 2 : 0); // a packet id, only with receipts
    if (start > body.length) return;
    this.onmessage?.(new TextDecoder().decode(body.subarray(2, end)), body.slice(start));
  }

  // Does not wait for the browser's own close event: on a dead connection that can take a minute.
  #end(reason) {
    if (this.#over) return this.#over;
    this.#over = new Error(reason);
    clearInterval(this.#pinger);
    clearTimeout(this.#probe);
    if (this.#ws) {
      this.#ws.onopen = this.#ws.onmessage = this.#ws.onerror = this.#ws.onclose = null;
      try { this.#ws.close(); } catch {}
    }
    this.#wait?.reject(this.#over);
    this.onclose?.(reason);
    return this.#over;
  }
}
