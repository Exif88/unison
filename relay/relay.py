#!/usr/bin/env python3
"""Unison's own meeting point, for a computer at home. One file, nothing to install (Python 3.9 or later).

    python3 relay.py                              the relay alone, on http://127.0.0.1:8787/mqtt
    python3 relay.py --site /srv/unison --port 8787    and the site itself on the same address

/mqtt    Devices send each other a few short encrypted messages until they have found the direct way. It speaks the few
         pieces of MQTT 3.1.1 over WebSocket that js/net/mqtt.js uses, so to a browser it is one more broker, but one
         that carries only Unison's topics.
/sound   Where there is no direct way, the encrypted sound itself: the host sends it once, the relay passes it on to
         every device that needs it (js/net/pipe.js, which also describes the messages). Any other device that plays
         sends its sound to the host, which passes it on in turn.

It keeps nothing and writes nothing about anybody down. It speaks plain http and belongs behind something that adds
https (see README.md).
"""
import argparse
import asyncio
import base64
import hashlib
import ipaddress
import json
import os
import re
import time
from collections import deque
from email.utils import formatdate
from urllib.parse import quote, unquote

TOPIC = re.compile(rb'unison1/[0-9a-f]{32}')

MAX_PACKET = 32 * 1024     # one message; a connection offer has 1 to 6 kB
MAX_OPEN = 1000            # connections in total
MAX_PER_ADDRESS = 60       # sockets, two for a device; one household is one address, and so are many phones of one network
MAX_TOPICS = 4             # per socket
MAX_BACKLOG = 512 * 1024   # waiting for one slow device, then it has to connect again
# What one address may send to /mqtt: a store of credit that fills up again. A message costs 1 and 1 more per kB.
# Whoever is faster is read more slowly, so nothing is lost and nobody is thrown out.
CREDIT = 400
CREDIT_PER_S = 50

HELLO_S = 10               # to say what you want
IDLE_S = 120               # without a sign of life; the page of a paused host may speak only once a minute
STALL_S = 30               # to take a piece of a file

# Sound. Opus is about 0.2 Mbit/s for each device, uncompressed 1.6.
MAX_ROOMS = 8              # with a host in it; without one a room carries nothing
MAX_ROOMS_PER_ADDRESS = 2
MAX_SATS = 12              # devices in a room besides the host
SEATS = 16                 # more than devices, so a place that becomes free is not given away again at once
HOST = 255                 # the seat of the host
UP = 2_500_000 // 8        # bytes per second from the one that plays: both formats at once
SMALL = 30_000             # bytes per second of everything but sound, from one device
MAX_HOLD_MS = 1500
CTRL, AUDIO, CLOCK, ACK, BEAT = range(5)
REPLACED, FULL = 4001, 4002
# These as in pipe.js.
ACK_MS = 50
LITTLE_MS = 100
WINDOW_MS = 160
TRAVEL_MAX_MS = 600
STILL_MS = 300
EMPTY_EVERY_MS = 4000

TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
    '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm',
}


class Refuse(Exception):
    """The other side breaks the rules, or there is no room for it: hang up. Carries the code for the goodbye."""


class Credit:
    """A store that fills up again by itself."""

    def __init__(self, per_s, most):
        self.per_s = per_s
        self.most = self.left = most
        self.at = time.monotonic()

    def refill(self):
        now = time.monotonic()
        self.left = min(self.most, self.left + (now - self.at) * self.per_s)
        self.at = now
        return self.left

    async def pay(self, cost):
        """Waits when there is not enough."""
        self.refill()
        self.left -= cost
        if self.left < 0:
            await asyncio.sleep(-self.left / self.per_s)

    def take(self, cost):
        """Only when there is enough."""
        if self.refill() < cost:
            return False
        self.left -= cost
        return True


class Address:
    """Everybody behind one internet address together."""

    def __init__(self):
        self.sockets = 0
        self.hosts = 0
        self.credit = Credit(CREDIT_PER_S, CREDIT)


class Relay:
    def __init__(self, site, upload_mbit):
        self.site = os.path.realpath(site) if site else None
        self.open = 0
        self.addresses = {}
        self.sockets = set()
        self.topics = {}  # topic -> set of sockets on /mqtt
        self.rooms = {}   # (topic, pass) -> Room on /sound
        self.hosts = 0
        self.upload = Credit(upload_mbit * 125_000, upload_mbit * 125_000)

    async def serve(self, reader, writer):
        if self.open >= MAX_OPEN:
            writer.close()
            return
        self.open += 1
        try:
            while await self.request(reader, writer):
                pass
        except (Refuse, ConnectionError, EOFError, asyncio.LimitOverrunError, asyncio.TimeoutError, TimeoutError):
            pass
        finally:
            self.open -= 1
            writer.close()

    # ---- HTTP

    async def request(self, reader, writer):
        """Answers one request. True when the connection may carry another one."""
        head = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), HELLO_S)
        first, *lines = head[:-4].decode('latin-1').split('\r\n')
        headers = {}
        for line in lines:
            name, colon, value = line.partition(':')
            if not colon:
                raise Refuse
            headers[name.strip().lower()] = value.strip()
        parts = first.split(' ')
        if len(parts) != 3 or not parts[1].startswith('/') or parts[2] not in ('HTTP/1.1', 'HTTP/1.0'):
            await self.answer(writer, '400 Bad Request')
            return False
        method, target, _ = parts
        path = target.partition('?')[0]
        # Nobody has a reason to send us a body, and guessing where one ends is how requests get smuggled in.
        if method not in ('GET', 'HEAD') or 'transfer-encoding' in headers or headers.get('content-length', '0') != '0':
            await self.answer(writer, '405 Method Not Allowed')
            return False
        if path in KINDS:
            await self.socket(reader, writer, headers, *KINDS[path])
            return False
        await self.file(writer, path, headers, method == 'HEAD')
        return parts[2] == 'HTTP/1.1' and headers.get('connection', '').lower() != 'close'

    async def answer(self, writer, status, headers=(), body=b''):
        lines = [f'HTTP/1.1 {status}', *headers]
        if not status.startswith('304'):
            lines.append(f'Content-Length: {len(body)}')
        writer.write('\r\n'.join(lines).encode('latin-1') + b'\r\n\r\n' + body)
        await asyncio.wait_for(writer.drain(), STALL_S)

    def find(self, path):
        """The file for a path, or None. Never outside the site, not even through a link, and nothing hidden (.git)."""
        path = unquote(path)
        names = [n for n in path.split('/') if n]
        if not self.site or '\0' in path or '\\' in path or any(n.startswith('.') for n in names):
            return None
        full = os.path.realpath(os.path.join(self.site, *names))
        if full != self.site and not full.startswith(self.site.rstrip(os.sep) + os.sep):
            return None
        if os.path.isdir(full):
            return os.path.join(full, 'index.html') if path.endswith('/') else full
        return None if path.endswith('/') else full

    async def file(self, writer, path, headers, head_only):
        def look():
            full = self.find(path)
            if full and os.path.isdir(full):
                return full, None, None
            if not full or not os.path.isfile(full):
                return None, None, None
            f = open(full, 'rb')
            return full, f, os.fstat(f.fileno())

        try:
            # In a thread: a disk that has gone to sleep takes seconds, and the relay must not stand still for it.
            full, f, info = await asyncio.to_thread(look)
        except OSError:
            full = None
        if not full:
            await self.answer(writer, '404 Not Found', ['Content-Type: text/plain'], b'' if head_only else b'not found')
            return
        if not f:
            # A folder without its slash: relative links on the page would point one level too high.
            name = quote(unquote(path).rstrip('/').rpartition('/')[2])
            await self.answer(writer, '301 Moved Permanently', [f'Location: ./{name}/'])
            return
        with f:
            tag = f'"{info.st_mtime_ns:x}-{info.st_size:x}"'
            common = [f'ETag: {tag}', 'Cache-Control: no-cache']  # always ask, so an update shows at once
            if tag in headers.get('if-none-match', ''):
                await self.answer(writer, '304 Not Modified', common)
                return
            kind = TYPES.get(os.path.splitext(full)[1].lower(), 'application/octet-stream')
            writer.write('\r\n'.join([
                'HTTP/1.1 200 OK', f'Content-Type: {kind}', f'Content-Length: {info.st_size}', *common,
                f'Last-Modified: {formatdate(info.st_mtime, usegmt=True)}', 'X-Content-Type-Options: nosniff', '', '',
            ]).encode('latin-1'))
            left = 0 if head_only else info.st_size
            while left:
                piece = await asyncio.to_thread(f.read, min(left, 128 * 1024))
                if not piece:
                    raise Refuse  # it got shorter meanwhile, the promised length is wrong
                left -= len(piece)
                writer.write(piece)
                await asyncio.wait_for(writer.drain(), STALL_S)
            await asyncio.wait_for(writer.drain(), STALL_S)

    # ---- WebSocket

    def address(self, writer, headers):
        peer = (writer.get_extra_info('peername') or ('0.0.0.0',))[0]
        name = peer
        # Behind Tailscale or another proxy on this machine everybody comes from here; the proxy says who it was. From
        # anywhere else the header is only a claim.
        if ipaddress.ip_address(peer).is_loopback and 'x-forwarded-for' in headers:
            name = headers['x-forwarded-for'].split(',')[-1].strip()
        try:
            ip = ipaddress.ip_address(name)
        except ValueError:
            ip = ipaddress.ip_address(peer)
        if ip.version == 6 and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        if ip.version == 6:
            ip = ipaddress.ip_network((ip, 64), strict=False)  # one household has a whole /64
        return self.addresses.setdefault(str(ip), Address())

    async def socket(self, reader, writer, headers, protocol, kind):
        key = headers.get('sec-websocket-key', '')
        offered = [p.strip() for p in headers.get('sec-websocket-protocol', '').split(',')]
        if (headers.get('upgrade', '').lower() != 'websocket' or headers.get('sec-websocket-version') != '13'
                or not key or protocol not in offered):
            await self.answer(writer, '426 Upgrade Required', ['Upgrade: websocket', 'Connection: Upgrade'])
            return
        address = self.address(writer, headers)
        if address.sockets >= MAX_PER_ADDRESS:
            await self.answer(writer, '429 Too Many Requests')
            return
        accept = base64.b64encode(hashlib.sha1(key.encode() + b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest()).decode()
        writer.write((f'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                      f'Sec-WebSocket-Accept: {accept}\r\nSec-WebSocket-Protocol: {protocol}\r\n\r\n').encode())
        address.sockets += 1
        socket = kind(self, reader, writer, address)
        self.sockets.add(socket)
        try:
            await socket.run()
        finally:
            address.sockets -= 1
            self.sockets.discard(socket)

    async def tidy(self):
        while True:
            await asyncio.sleep(5)
            now = time.monotonic()
            for socket in list(self.sockets):
                if now - socket.heard > socket.idle:
                    socket.writer.transport.abort()
            for name, address in list(self.addresses.items()):
                if not address.sockets and address.credit.refill() >= CREDIT:
                    del self.addresses[name]


def frame(opcode, data):
    n = len(data)
    if n < 126:
        return bytes((0x80 | opcode, n)) + data
    if n < 65536:
        return bytes((0x80 | opcode, 126)) + n.to_bytes(2, 'big') + data
    return bytes((0x80 | opcode, 127)) + n.to_bytes(8, 'big') + data


def packet(first, body):
    size = bytearray()
    n = len(body)
    while True:
        size.append((n & 127) | (128 if n > 127 else 0))
        n >>= 7
        if not n:
            return bytes((first,)) + bytes(size) + body


class Socket:
    """One WebSocket. What is said on it is up to talk(). asyncio switches TCP_NODELAY on by itself."""

    def __init__(self, relay, reader, writer, address):
        self.relay = relay
        self.reader = reader
        self.writer = writer
        self.address = address
        self.heard = time.monotonic()
        self.idle = HELLO_S

    async def run(self):
        code = 1000
        try:
            await self.talk()
        except Refuse as why:
            code = why.args[0] if why.args else 1008
        finally:
            self.gone()
        self.hang_up(code)

    def hang_up(self, code):
        if not self.writer.is_closing():
            self.writer.write(frame(8, code.to_bytes(2, 'big')))
            self.writer.close()

    async def message(self):
        """The next message as (text or binary, content), None at the end."""
        kind, whole = 0, b''
        while True:
            first, second = await self.reader.readexactly(2)
            opcode, size = first & 15, second & 127
            if first & 0x70 or not second & 128:
                raise Refuse
            if size > 125:
                size = int.from_bytes(await self.reader.readexactly(2 if size == 126 else 8), 'big')
            if len(whole) + size > MAX_PACKET + 16 or (opcode >= 8 and size > 125):
                raise Refuse
            mask = await self.reader.readexactly(4)
            data = await self.reader.readexactly(size)
            self.heard = time.monotonic()
            key = (mask * (size // 4 + 1))[:size]
            data = (int.from_bytes(data, 'big') ^ int.from_bytes(key, 'big')).to_bytes(size, 'big')
            if opcode == 8:
                return None
            if opcode == 9:
                await self.address.credit.pay(1)
                self.write(frame(10, data))
            elif opcode in (1, 2) and not kind or opcode == 0 and kind:
                kind = kind or opcode
                whole += data
                if first & 0x80:
                    return kind, whole
            elif opcode != 10:
                raise Refuse

    def write(self, data):
        if self.writer.is_closing():
            return
        # A phone that fell asleep takes nothing any more. It must not fill our memory.
        if self.writer.transport.get_write_buffer_size() > MAX_BACKLOG:
            self.writer.transport.abort()
            return
        self.writer.write(data)


class Client(Socket):
    """A device on /mqtt. MQTT is one stream of bytes, whatever messages it comes in."""

    def __init__(self, *args):
        super().__init__(*args)
        self.topics = set()
        self.greeted = False

    async def talk(self):
        data = bytearray()
        while True:
            more = await self.message()
            if more is None:
                return
            if more[0] != 2:
                raise Refuse
            data += more[1]
            while await self.next(data):
                pass

    def gone(self):
        for topic in self.topics:
            others = self.relay.topics[topic]
            others.discard(self)
            if not others:
                del self.relay.topics[topic]

    async def next(self, data):
        """Takes one MQTT packet off the front of data. False when there is no complete one."""
        size, at = 0, 1
        while True:
            if at > 4:
                raise Refuse
            if at >= len(data):
                return False
            size |= (data[at] & 127) << (7 * (at - 1))
            at += 1
            if data[at - 1] < 128:
                break
        if size > MAX_PACKET:
            raise Refuse
        if len(data) < at + size:
            return False
        first, body = data[0], bytes(data[at:at + size])
        del data[:at + size]
        await self.address.credit.pay(1 + size // 1024)
        self.handle(first, body)
        return True

    def handle(self, first, body):
        if first == 0x10 and not self.greeted:
            # Name, version 4, flags, keep-alive. Who it is does not interest us.
            if body[:7] != b'\x00\x04MQTT\x04' or len(body) < 12:
                raise Refuse
            self.greeted = True
            self.idle = min(int.from_bytes(body[8:10], 'big') * 1.5 or IDLE_S, IDLE_S)
            self.mqtt(0x20, b'\x00\x00')
        elif not self.greeted:
            raise Refuse
        elif first == 0x30:
            end = 2 + int.from_bytes(body[:2], 'big')
            topic = body[2:end]
            if not TOPIC.fullmatch(topic):
                raise Refuse
            for other in list(self.relay.topics.get(topic, ())):
                other.mqtt(0x30, body)
        elif first == 0x82:
            self.subscribe(body)
        elif first == 0xc0:
            self.mqtt(0xd0, b'')
        elif first == 0xe0:
            self.writer.close()
        else:
            raise Refuse

    def subscribe(self, body):
        answer, at = bytearray(), 2
        while at < len(body):
            end = at + 2 + int.from_bytes(body[at:at + 2], 'big')
            topic = body[at + 2:end]
            at = end + 1
            if at > len(body):
                raise Refuse
            ok = TOPIC.fullmatch(topic) and (topic in self.topics or len(self.topics) < MAX_TOPICS)
            if ok:
                self.topics.add(topic)
                self.relay.topics.setdefault(topic, set()).add(self)
            answer.append(0 if ok else 0x80)
        if not answer:
            raise Refuse
        self.mqtt(0x90, body[:2] + bytes(answer))

    def mqtt(self, first, body):
        self.write(frame(2, packet(first, body)))


class Flow:
    """Sound towards one receiver. TCP keeps everything and delivers it late, and what is handed over cannot be taken
    back, least of all from a proxy in front of us. So no more goes out than can be on its way at one time; the receiver
    says what has arrived. The rest waits here, where the oldest can still be thrown away. pipe.js does the same."""

    def __init__(self, write):
        self.write = write
        self.waiting = deque()  # (since, frame, ms of sound, ms it may wait)
        self.way = deque()      # (number, since, ms of sound)
        self.on_way = 0         # their ms together
        self.count = 0
        self.ack_at = 0
        self.travel = TRAVEL_MAX_MS  # there and back, the quickest since it was last measured on an empty road
        self.emptying = False
        self.emptied_at = 0

    def push(self, data, ms, hold):
        self.waiting.append((time.monotonic() * 1000, data, ms, hold))
        self.pump()

    def acked(self, count):
        now, last = time.monotonic() * 1000, None
        self.ack_at = now
        while self.way and self.way[0][0] <= count:
            last = self.way.popleft()
            self.on_way -= last[2]
        if last:
            self.travel = min(self.travel, now - last[1])
        self.pump()

    def pump(self):
        now = time.monotonic() * 1000
        while self.waiting and now - self.waiting[0][0] > self.waiting[0][3]:
            self.waiting.popleft()
            # Things arrive, but not fast enough. Either the road got longer or it is too thin, and only an empty road
            # tells which: let it run empty once and measure again. Sound is being lost anyway.
            if now - self.ack_at < STILL_MS and now - self.emptied_at > EMPTY_EVERY_MS:
                self.emptying = True
                self.emptied_at = now
        if self.emptying:
            if self.on_way > ACK_MS:
                return
            self.emptying = False
            self.travel = TRAVEL_MAX_MS
        most = self.travel + WINDOW_MS
        while self.waiting:
            # Little on the way is always fine: after a pause the last ones are old, but only confirmed a little late.
            if self.on_way > LITTLE_MS and now - self.way[0][1] > most or self.on_way > most * 2:
                return
            _, data, ms, _ = self.waiting.popleft()
            self.count += 1
            self.way.append((self.count, now, ms))
            self.on_way += ms
            self.write(data)


class Room:
    def __init__(self):
        self.host = None
        self.sats = {}  # seat -> Member
        self.last = -1

    def seat(self):
        while True:
            self.last = (self.last + 1) % SEATS
            if self.last not in self.sats:
                return self.last

    def announce(self):
        """Everybody learns whom they can reach: the host its satellites, a satellite the host."""
        if self.host:
            self.host.tell([[seat, sat.id] for seat, sat in self.sats.items()])
        for sat in self.sats.values():
            sat.tell([[HOST, self.host.id]] if self.host else [])


class Member(Socket):
    """A device on /sound."""

    def __init__(self, *args):
        super().__init__(*args)
        self.room = None
        self.seat = None
        self.flow = Flow(self.write)
        self.small = Credit(SMALL, SMALL * 3)
        self.up = Credit(UP, UP * 2)  # after a hole in the network two seconds may come at once
        self.sounds = 0
        self.acked = 0
        self.ack_timer = None

    async def talk(self):
        hello = await self.message()
        if not hello:
            return
        self.greet(hello[1])
        while True:
            message = await self.message()
            if message is None or not self.room:  # said goodbye, or replaced meanwhile
                return
            opcode, data = message
            if opcode != 2 or not data:
                raise Refuse
            if data[0] == AUDIO:
                self.sound(data)
                continue
            await self.small.pay(100 + len(data))
            if data[0] in (CTRL, CLOCK):
                self.pass_on(data)
            elif data[0] == ACK:
                self.flow.acked(int.from_bytes(data[1:5], 'big'))
            elif data[0] == BEAT:
                self.write(frame(2, data))
            else:
                raise Refuse

    def greet(self, data):
        try:
            hello = json.loads(data)
            topic, word, role, name = (hello[k] for k in ('room', 'pass', 'role', 'id'))
            fine = (TOPIC.fullmatch(topic.encode()) and re.fullmatch('[0-9a-f]{32}', word)
                    and role in ('host', 'sat') and re.fullmatch('[!-~]{1,64}', name))
        except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
            fine = False
        if not fine:
            raise Refuse
        relay, key = self.relay, (topic, word)
        room = relay.rooms.get(key) or Room()
        if role == 'host':
            old = room.host
            if not old and (relay.hosts >= MAX_ROOMS or self.address.hosts >= MAX_ROOMS_PER_ADDRESS):
                raise Refuse(FULL)
        else:
            old = next((sat for sat in room.sats.values() if sat.id == name), None)
            if not old and len(room.sats) >= MAX_SATS:
                raise Refuse(FULL)
        if old:
            # Usually its own old connection from before a change of network, which looks alive for minutes.
            old.leave()
            old.hang_up(REPLACED)
        self.id, self.key, self.room = name, key, room
        relay.rooms[key] = room
        if role == 'host':
            self.seat = HOST
            room.host = self
            relay.hosts += 1
            self.address.hosts += 1
        else:
            self.seat = room.seat()
            room.sats[self.seat] = self
        self.idle = IDLE_S
        room.announce()

    def leave(self):
        room, self.room = self.room, None
        if self.ack_timer:
            self.ack_timer.cancel()
        if self.seat == HOST:
            room.host = None
            self.relay.hosts -= 1
            self.address.hosts -= 1
        else:
            del room.sats[self.seat]
        if not room.host and not room.sats:
            del self.relay.rooms[self.key]
        return room

    def gone(self):
        if self.room:
            self.leave().announce()

    def tell(self, members):
        # up: a satellite may send sound as well. Pages from before that do not look at it.
        self.write(frame(1, json.dumps({'members': members, 'up': 1}).encode()))

    def receivers(self, mask):
        if self.seat != HOST:
            return [self.room.host] if self.room.host else []
        return [sat for seat, sat in self.room.sats.items() if mask >> seat & 1]

    def pass_on(self, data):
        """Small and never held back, so it overtakes all sound that waits."""
        if len(data) < 3:
            raise Refuse
        out = frame(2, bytes((data[0], self.seat)) + data[3:])
        for member in self.receivers(int.from_bytes(data[1:3], 'big')):
            member.write(out)

    def sound(self, data):
        if len(data) < 5:
            raise Refuse
        self.sounds += 1
        if time.monotonic() * 1000 - self.acked >= ACK_MS:
            self.ack()
        elif not self.ack_timer:
            self.ack_timer = asyncio.get_running_loop().call_later(ACK_MS / 1000, self.ack)
        to = self.receivers(int.from_bytes(data[1:3], 'big'))
        if not self.up.take(len(data)) or not self.relay.upload.take(len(data) * len(to)):
            return
        out = frame(2, bytes((AUDIO, self.seat)) + data[5:])
        for member in to:
            member.flow.push(out, data[3], min(data[4] * 10, MAX_HOLD_MS))

    def ack(self):
        if self.ack_timer:
            self.ack_timer.cancel()
        self.ack_timer = None
        self.acked = time.monotonic() * 1000
        self.write(frame(2, bytes((ACK,)) + self.sounds.to_bytes(4, 'big')))


KINDS = {'/mqtt': ('mqtt', Client), '/sound': ('unison-sound', Member)}


async def main():
    args = argparse.ArgumentParser(description='Meeting point for Unison, and its web server.')
    args.add_argument('--port', type=int, default=8787)
    args.add_argument('--host', default='127.0.0.1', help='default: only this machine, for a proxy with https in front')
    args.add_argument('--site', help='folder with index.html; without it only the relay runs')
    args.add_argument('--upload', type=int, default=40, metavar='MBIT',
                      help='the most sound sent out per second, all rooms together (default: 40)')
    args = args.parse_args()
    if args.site and not os.path.isfile(os.path.join(args.site, 'index.html')):
        raise SystemExit(f'no index.html in {args.site}')
    relay = Relay(args.site, args.upload)
    server = await asyncio.start_server(relay.serve, args.host, args.port, limit=16 * 1024)
    print('unison relay on http://%s:%d' % server.sockets[0].getsockname()[:2], flush=True)
    await asyncio.gather(server.serve_forever(), relay.tidy())


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
