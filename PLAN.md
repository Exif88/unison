# Unison: the plan and the contracts

One device plays something. Other devices open the same page, attach to it, and play exactly the same sound at exactly
the same moment. Music first; films with the phones around you as surround speakers second.

Free, static, no account, no install, no build step: plain ES modules served by GitHub Pages.

## The idea that makes it work

The captured sound is late the moment it leaves the first device. So **nobody plays it live**: every device, the host
included, plays each sample at `capture time + delay` on one shared clock. The delay is the same for everybody, so
being "late" is invisible. The tab that is captured is silenced (`suppressLocalAudioPlayback`), and the host plays the
delayed copy through the same player as every satellite.

```
 tab / system / file / mic
        │  capture worklet, 10 ms frames, each stamped with a host time (pts)
        ▼
   Opus (or PCM) packets ──── WebRTC data channel, direct over the Wi-Fi ───► satellite 1..n
        │                                                                        │
        ▼                                                                        ▼
   host's own Player                                                          Player
   plays pts at host time pts + delay              plays pts at host time pts + delay (host time from its Clock)
```

**It has to work anywhere, not only in one Wi-Fi:** also outdoors, with every device on its own mobile network. Direct
connections come first (same Wi-Fi, a phone's hotspot, IPv6, friendly routers). Mobile networks often block them, so
there is a second way: our own relay (`relay/`), which passes the encrypted sound on. The change between the two happens
by itself. Mobile networks also mean more delay and more jitter (round trips of 40–150 ms, spikes to 500 ms), so the
room's delay has to be able to grow to a second or more, and small packets count: mobile data costs money.

WebRTC media tracks are not used for sound: the browser picks its own jitter buffer per device and they never line up.

## Ground rules for every module

- **Plain ES modules, no build, no framework, no CDN at run time.** A library only if really needed, vendored in
  `vendor/` with its licence. Everything must work from a sub-path (`https://x.github.io/unison/`): relative URLs only,
  worklets loaded with `new URL('./x.js', import.meta.url)`.
- **Browsers:** host = Chrome/Edge on a computer (tab capture). Satellites = Safari on iOS 16.4+, Chrome on Android,
  any current desktop browser. A phone can also be host with its own files. Feature-detect, never sniff for a feature.
- **The host page usually sits in a background tab** while somebody uses Spotify in another one. Never drive sound or
  sync from `setTimeout`, `setInterval` or `requestAnimationFrame`: drive it from worklet messages and data channel
  messages, which are not throttled. Timers are fine for slow housekeeping (1 s or longer), rAF only for drawing.
- **No allocation in the audio thread** where it can be avoided. No clicks: every jump is a short crossfade.
- **Sample rate 48000** on the wire. A context may run at another rate; the player resamples.
- Units: **milliseconds** for all times in the API, samples only inside worklets. Levels 0..1.
- Comments say why, not what. English everywhere (UI, code).
- Every module has a test under `dev/test/<module>.test.mjs` (plain `node --test`), or a lab page
  `dev/lab/<module>.html` run through `dev/lab.mjs` when it needs a browser.

## Time

`now()` in `js/time.js` = `performance.timeOrigin + performance.now()`: this device's **local ms**.
**Host ms** (room time) = the host's `now()`; when another device carries on, it counts on from there. `pts` of a packet = host ms at which its first sample was captured, smoothed so it
advances exactly like the capture clock does (no jitter from message timing).

Playing rule: the sample with `pts` leaves the speaker at host ms `pts + delay + trim`. Trim is per device (positive =
later), stored per device, set by hand or by the microphone tuning.

## Anybody can play (27 December)

What the user wants: no extra program, all sound goes through the browser. Everybody in the room can put something on,
also from a phone, and take over from somebody else without anybody reconnecting. Always in sync, as simple as possible.

Words: the **hub** is the device all others are connected to (today's "host"). People never read that word. The **player**
is the device whose sound everybody hears: any device in the room, one at a time. Every device is a speaker.

- **Only what the browser can hold back is played.** On a computer that is a browser tab (Chrome, Edge). Never a window or
  the whole computer: it would be heard early on that device.
- **Taking over:** whoever starts something is the player from then on, the one before stops. No question, no reconnect.
  A player that is not the hub encodes its sound, stamps it with the hub's time (its own `Clock`) and sends it up to the
  hub; the hub passes the same packets on to everybody else and plays them itself. The player plays its own packets too.
- **Links:** a phone cannot hear its own apps or tabs, no browser allows that. So a link (YouTube, SoundCloud, Spotify, …)
  put on by a phone is played by a computer in the room, in its player window, and heard by all. What a browser can play
  by itself (own files, radio, open streams) a phone plays alone.
- **When the hub goes** (closed, or away for good), nothing happens by itself. After about 5 seconds the others offer
  "Carry on from here"; whoever taps is the hub from then on, under the same code, with places, names, colours, trims,
  layout and delay kept. The others find it by themselves within a second. Two taps: the first one wins, the other one
  joins. The old hub comes back as a normal device. A reload of the hub (2 seconds) gives it its room back.

## Files and owners

| # | Owner | Files |
|---|---|---|
| 1 | Signal | `js/net/signal.js`, `js/net/mqtt.js`, `js/net/crypto.js`, `js/net/pipe.js`, `relay/` (own relay for the NAS) |
| 2 | Link | `js/net/link.js` |
| 3 | Clock | `js/sync/clock.js` |
| 4 | Capture (see also "Anybody can play") | `js/audio/source.js`, `js/audio/capture-worklet.js`, `js/audio/encoder.js` |
| 5 | Player | `js/audio/player.js`, `js/audio/player-worklet.js` |
| 6 | Tuning | `js/sync/tuning.js`, `js/sync/chirp.js` |
| 7 | Host view | `js/ui/home-view.js` (with `together.js`, `table-wide.js`, `table-phone.js`, `css/home.css`, `css/table.css`), `js/ui/host-view.js`, `js/ui/tooltip.js`, `css/host.css`, `fonts/` |
| 8 | Satellite view | `js/ui/sat-view.js`, `js/ui/platform.js`, `js/ui/qr.js`, `css/sat.css`, `manifest.webmanifest`, `sw.js`, `icons/` |
| 9 | Room | `js/ui/room-map.js`, `js/audio/mix.js`, `css/room.css` |
| 10 | Cinema | `js/ui/cinema.js`, `js/video/`, `css/cinema.css` |
| – | Integrator (main session) | everything else: `PLAN.md`, `README.md`, `index.html`, `js/app.js`, `js/config.js`, `js/time.js`, `js/net/packet.js`, `js/session/` (see Session below), `css/base.css`, `dev/lab.mjs`, `dev/serve.mjs`, end-to-end tests |

Touch only your own files (plus your tests). Something wrong in a contract or in somebody else's file: say so in your
report, do not edit it. Do not run git commands that write; the integrator commits.

## Contracts

### Packet (`js/net/packet.js`, done)
`encodePacket(frame, {codec, prev}) → ArrayBuffer`, `decodePacket(buf) → {codec, channels, flags, seq, pts, frames,
data: Uint8Array, prev: Uint8Array|null}`. `prev` is the payload of the packet before (cheap repair of one lost
packet). Codec 0 = PCM16 interleaved, 1 = Opus. Flag bit 0 = the stream starts anew here (new source, gap).
`withoutPrev(buf)` = the same packet without that copy, everything else untouched.

The header's last field (u16 at 22) is the **turn**: one source on one device. The lower 15 bits count (the start is
random), the highest says that this device can make no Opus, so everybody gets its PCM. `js/session/turns.js` writes and
reads it; the player ignores it. Never build a packet anew from its decoded parts on the way: the turn would be lost.

### Versions
`VERSION` in `js/config.js` travels in `hello` and in the hub's first `set`. 1 = only the host plays; 2 = every device can.
Raise it when an old and a new page would misunderstand each other. A satellite of version 2 at a hub of version 1 says
`host-old` when it wants to play. Unknown fields in messages are ignored, so additions need no new version.

### 1 Signal: finding each other without a server
```js
openSignal({ room, role: 'host'|'sat', id, relays? }) → signal
signal.send(to, data)          // to = peer id, 'host', or '*' for everybody. data = small JSON (SDP, candidates)
signal.role                    // may change: a satellite that carries on as the hub hears what is for the host
signal.onmessage = ({ from, data }) => {}
signal.onstate   = ({ up, total, relays: [{ url, state }] }) => {}
signal.close()
```
Public MQTT-over-WebSocket brokers, several at once, everything sent to all, duplicates dropped. Topic = hash of the
room code, content encrypted with a key derived from the room code (AES-GCM), so a broker sees only noise. Reconnects
by itself. `relays` may also hold `ws(s)://` URLs of our own relay (`relay/`): a single-file program for the NAS that
speaks the same small MQTT subset and can also serve the site itself.

### 1b Pipe: the second way, through our own relay
```js
openPipe({ url, room, role: 'host'|'sat', id }) → pipe        // url: SOUND_RELAY in js/config.js
pipe.send(channel, data, to)     // channel 'ctrl' | 'audio' | 'clock', data ArrayBuffer or (ctrl) object,
                                 // to = [ids] or 'host'. One upload, however many receivers: the relay fans out.
                                 // Both sides may send sound: a satellite that plays sends it to the host
pipe.onmessage = ({ channel, from, data, at }) => {}          // at = now() taken first thing on arrival
pipe.onstate = state => {}       // 'connecting' | 'open' | 'lost' (keeps trying) | 'closed'
pipe.why                         // 'full' | 'replaced': the relay has one seat for the host, the last one to come has it
pipe.buffered, pipe.waiting, pipe.dropped   // bytes and ms of sound waiting here; packets thrown away because of that
pipe.close()
```
Everything is encrypted end to end with the room key; the relay sees ids, channel and size. It never queues sound for a
slow receiver: old sound is dropped, `ctrl` is kept, `clock` goes first and is never delayed behind sound.

A relay from before 27 December does not say `up` in its member list and hangs up on a satellite that sends sound. To such
a relay Opus goes in between the small messages; PCM does not fit.

### 2 Link: one connection per satellite, a star with the host in the middle
```js
new HostHub({ signal, room, id, answerPing, waits }) → hub    // waits: away from the relay until openRelay()
hub.onjoin = peer => {}; hub.onleave = (peer, reason) => {}
peer.id, peer.state, peer.path            // path: 'direct' (same network) | 'internet' | 'relay' | 'unknown'
peer.send(obj); peer.oncontrol = obj => {}
peer.sendAudio(buf)                       // drops instead of queueing when the channel backs up
peer.onaudio = (buf, arrivalLocalMs) => {}   // the satellite plays. When the way changes, some packets come twice
peer.rtt                                  // ms, latest
peer.close()
hub.sendAudio(buf, ids)                   // the way to send sound: direct peers one by one, relayed ones in one upload
hub.delay = ms; hub.load → { dropped, waitingMs }   // how long sound may wait on a far way; how full our own way out is
hub.openRelay(); hub.onrival = () => {}   // take the host's seat at the relay; somebody else took it
hub.close()

new SatLink({ signal, room, id }) → link
link.onstate = state => {}                // 'searching' | 'connecting' | 'open' | 'lost' (it keeps trying) | 'closed'
link.oncontrol = obj => {}; link.send(obj)
link.onaudio = (buf, arrivalLocalMs) => {}
link.sendAudio(buf) → sent?               // this device plays: up to the hub, which passes it on
link.waiting, link.dropped, link.delay = ms   // of the way up
link.hurry()                              // there is a new hub: ask now
link.sendClock(buf); link.onclock = (buf, arrivalLocalMs) => {}
link.close()
```
Three data channels: `ctrl` (ordered, reliable, JSON), `audio` (unordered, short packet life), `clock` (unordered, no
retransmit). The hub answers clock pings itself, at once, with `answerPing` from the clock module. The satellite makes
the offer and repeats it until a host answers. A satellite that reloads or comes back takes over its old place (same id).

### 3 Clock
```js
answerPing(buf, arrivalLocalMs) → ArrayBuffer         // host side, stateless
new Clock({ send: buf => {} }) → clock                // satellite side
clock.start(); clock.stop(); clock.handle(buf, arrivalLocalMs)
clock.toHost(localMs); clock.toLocal(hostMs)          // continuous: never jumps once ready, it slews
clock.ready                                           // boolean
clock.stats → { offset, rtt, jitter, skewPpm, errorMs }
Clock.identity()                                      // the host's own: same interface, offset 0
```

`js/session/roomclock.js` is what player and studio really hold: the same interface over whichever clock counts. `keep()`:
this device gives the time from now on, counting on from what it knew; `follow()`: back. So room time never jumps when the
hub changes.

### 4 Capture
```js
await createSource(kind, { ctx, file, deviceId, onended }) → source
   // kind: 'tab' (getDisplayMedia: a tab, or the whole computer's sound) | 'file' | 'mic' | 'test'
source.kind, source.title, source.surface    // 'browser' | 'monitor' | 'window' | null
source.node                                  // AudioNode, stereo
source.videoTrack                            // or null
source.localMuted                            // true when the browser silences the original on this device
source.controls                              // null, or for files { play, pause, seek, duration, position, paused, next, prev, list }
source.stop()

new Encoder({ ctx }) → enc; await enc.init()
enc.setInput(node | null)
enc.want({ opus: boolean, pcm: boolean })    // which formats somebody needs right now
enc.onpacket = ({ opus: ArrayBuffer|null, pcm: ArrayBuffer|null, seq, pts, silent }) => {}   // pts in this device's own time
enc.onlevel = ({ rms, peak }) => {}
Encoder.canOpus() → Promise<boolean>
```

### 5 Player
```js
new Player({ ctx, clock, mixNode }) → player; await player.init()
player.push(packetBuf, arrivalLocalMs)
player.delay = ms; player.trim = ms; player.gain = 0..1; player.muted = bool      // all smooth, no clicks
player.onstats = s => {}     // about 4 per second, driven by the worklet:
   // { state: 'empty'|'filling'|'playing', errorMs, bufferMs, lost, late, outLatencyMs, needMs, ratePpm }
   // needMs = the smallest delay this device could manage right now (transit p99 + output latency + safety)
player.onlevel = ({ rms, peak, low }) => {}    // about 30 per second, matched to what leaves the speaker
player.playAt(samples: Float32Array, hostMs) // tuning clicks: same output path, same timing maths, ignores trim & delay
player.stop()
Player.canOpus() → Promise<boolean>
```
`player.reference` = the music as it is due on this device, also while it is muted and without tuning sounds.

A packet that starts a stream anew does not cut off what plays: the old stream is heard until the first sample of the new one
is due, then they cross over in 10 ms. The delay may be changed right after that packet and then counts for the new stream
alone.

`mixNode` comes from Room (below) and sits between the player worklet and `ctx.destination`.

### 6 Tuning: the microphone lines everybody up
```js
await tune({ ctx, micStream?, devices: [{ id, name, play(samples, hostMs) }], now, onprogress, signal: AbortSignal })
   → { [id]: { offsetMs, confidence, heard: boolean } }
```
The microphone sits on the host (where you listen). Every device plays short chirps in turn at planned host times; the
recording says how late each one really arrives. Only differences matter, so the microphone's own delay cancels out.
The session turns offsets into trims.

### 9 Room
```js
createMixNode(ctx) → { input: AudioNode, output: AudioNode, set(mix, { rampMs }) }
mixFor(role, options) → mix          // role: 'all' | 'left' | 'right' | 'center' | 'rear-left' | 'rear-right' | 'sub'
roleForPosition({ x, y }) → role     // listener at 0,0, screen at the top, x and y in -1..1
createRoomMap(el, { onmove(id, {x, y}), onselect(id), onrole(id, role) }) → { update(devices, { layout, selected }), destroy() }
```
`layout`: `'party'` (everybody plays everything) or `'surround'` (position decides).

### 10 Cinema
```js
createCinema({ host }) → cinema       // host = the session from js/session/host.js
cinema.open(container); cinema.close(); cinema.state
```
The picture, delayed by exactly the same `delay` as the sound: from the captured tab's video track, or from a film file.

### Session (integrator): what the views talk to
`createHostSession()` and `createSatSession()` return `{ state, subscribe(fn) → unsubscribe, ...actions }`. `state` is a
plain object, replaced on change. `js/session/mock.js` has the same shape with moving data: develop views with
`index.html?mock` (host) and `index.html?mock#K7MX2P` (satellite). The exact shape is documented at the top of
`js/session/mock.js`; it is the contract for the views.

| File | What for |
|---|---|
| `host.js` | the hub: devices, places, delay, whose turn it is, passing sound on, wishes, tuning. Also runs inside a satellite's page that carries on |
| `sat.js` | every other device: attaches, plays along, puts something on, carries on |
| `engine.js` | the sound of one device: player, studio, what the page shows of it |
| `studio.js` | what this device puts on: source, encoder at 48000 (in a context of its own where the card runs at another rate), stamps |
| `turns.js` | turns and numbers: many players, one stream |
| `delay.js`, `rate.js` | how late everybody plays; how many bits the way up can carry |
| `holder.js` | who holds the room together when two believe they do |
| `roomclock.js`, `lineup.js`, `stage.js` | the room's time; lining up by ear; the way to the player window |

**How a turn begins.** The first packet decides, not the word about it (`play`): the hub sees a new turn number, passes the
packet on, tells the one before `over`, and everybody `playing`. Latest wins. The hub renumbers only when it has to (two
started at the same moment), so numbers always rise. Which formats, which bit rate and which delay to begin with every
device knows beforehand (`formats`, `rate`, `start`), so nobody waits and the first seconds from far away are whole.

**Who holds the room.** Over the signal, to everybody: `{ t: 'who' }` and `{ t: 'hub', id, page, term, at }`. `term` counts how
often the room changed hands. The higher one wins, then the earlier `at` (room time). A hub that is loaded again asks before
it takes the relay's seat. What is needed to carry on (`room` in `set`: term, layout, delay, seats) everybody has, at most a
second old.

## Look

Dark room, phones glowing around you. The page itself is quiet and nearly without colour; **every colour on it is a
device**. Each device gets its own colour when it attaches: the phone's whole screen glows in it and breathes with the
music (all in unison, so you see the sync), and the same colour marks it in the host's list and in the room map, so
"the pink one, back left" needs no label. Tokens in `css/base.css`; use them, add none without a reason.

- The start page is one picture of the whole idea: devices on a dark table, lit only by their own screens, which show what
  the app shows while it plays. They start out of step, find each other, and a ring of light runs through all of them.
  Each letter of a code puts one device on. Everything is drawn in the page (`js/ui/table-wide.js`, `js/ui/table-phone.js`,
  `css/table.css`), there are no pictures to load.
- Home, the room that is always there, stands large on the start page of every device. The page is public and the name lets
  nobody in: the first tap asks for the code, which stands nowhere in public, and the device keeps it. From then on one tap is
  enough, and "Invite" on the same tile brings others in, also when nobody is in the room.
- In Home one field finds everything. A page cannot search Spotify or SoundCloud, so the room's keeper does (`home/player.py`, the
  way of a question: `js/session/asking.js`). A song stands there once, with a sign for every service that has it; a tap plays
  it from the first one, without asking. On a computer the bar is only that: what plays, the field, and the rest as words.
- Every device in a room can invite (`js/ui/invite.js`): the QR code, the letters, the link. Only the page of the computer that
  opened a room shows them all the time.
- Host view is made for a wide laptop screen: use the width, side by side, one screen without scrolling. It folds down.
- Satellite view is made for a phone in one hand: one thing on the screen, big targets.
- Rows of devices sit in one shared column grid: the same field at the same place in every row, numbers right-aligned
  with `tabular-nums`.
- Words: short and plain. "Attach", "4 devices in sync". No jargon ("jitter", "peer", "codec") outside the details panel.
- No emoji, no gradients for decoration, respects `prefers-reduced-motion`.
