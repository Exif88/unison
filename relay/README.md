# Our own relay

In one Wi-Fi Unison needs none of this: devices find each other through public meeting points (`RELAYS` in
`js/config.js`) and send the sound directly. Outdoors, with every device on its own mobile network, there is often no
direct way. Then the sound needs a place in the middle that everybody can reach, and that is this one.

`relay.py` is one file and needs only Python 3.9 or later (Debian 12 has 3.11), no packages. It does three things:

| Path | What for |
|---|---|
| `/mqtt` | one more meeting point: the small messages with which two devices find each other |
| `/sound` | the sound itself, for devices without a direct way: the host sends it once, the relay passes it on to each. When another device plays, it sends its sound to the host in the same way |
| everything else | the site, with `--site`: files only, nothing hidden (`.git`), nothing outside the folder |

Everything it passes on is encrypted with a key made from the room code. It sees device ids, sizes and who gets what,
cannot read or change the content, stores nothing and logs only its start.

## Limits

| What | How much | Beyond it |
|---|---|---|
| Rooms with sound | 8, of them 2 from one internet address, and only while a host is in them | refused, the page tries again |
| Devices in a room | 12 and the host | refused, the page tries again |
| Sound from one device that plays | 2.5 Mbit/s (both formats at once) | dropped |
| Sound sent out, all rooms together | 40 Mbit/s, `--upload 20` changes it | dropped |
| Sound waiting for a slow device | 150 ms, or what the host allows (at most 1.5 s) | the oldest is dropped |
| Connections | 60 from one address, two for a device; 1000 in total | refused |
| Small messages | 32 kB each; about 50 a second from one address on `/mqtt` | read more slowly |

One device needs about 0.23 Mbit/s with Opus and 1.6 uncompressed. That is what your line at home has to send out for
each of them: twelve devices are 3 or 19 Mbit/s. On a phone Opus is about 100 MB an hour, uncompressed about 700.

**What the limits do not do:** the relay cannot tell your room from somebody else's. Whoever knows its address can open
a room and use the line within these limits. See "A path nobody guesses" below.

## Try it

```sh
python3 relay/relay.py --site .
```

Then open <http://127.0.0.1:8787/?relay=ws://127.0.0.1:8787/mqtt>. The tests in `dev/test/signal*.test.mjs` and
`dev/test/pipe.test.mjs` start it by themselves; `node dev/lab/pipe-load.mjs` measures it.

## On the NAS

Put the project into `/srv/unison`, readable for everybody, then:

```sh
sudo cp /srv/unison/relay/unison-relay.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now unison-relay
curl -I http://127.0.0.1:8787/
```

**The relay of 25 December has to be replaced** (`relay.py` changed on 27 December 2026: any device can play, not only the
host). Until then everything goes on working, with one limit: a device that plays *through the relay* gets Opus through
(up to about 100 kbit/s, squeezed in between the small messages, without the care for bad networks), but no uncompressed
sound, so an iPhone without Opus is not heard that way. Pages from before work with the new relay. To update, copy
`relay/relay.py` over the old one and `sudo systemctl restart unison-relay`.

After an update of the folder new site files are served at once. `sudo systemctl restart unison-relay` is only needed
when `relay.py` changed; devices whose sound comes through it are silent for a moment then and come back by themselves.

The unit runs as a user of its own that can only read, with at most 256 MB of memory. A `GODEBUG` set for the whole
machine does not matter: that is for programs written in Go.

## On the internet, with https

Browsers allow the microphone, tab sound and the encryption used here only on https pages, and an https page may only
talk to `wss://`. So the relay needs https in front, also at home. Tailscale Funnel gives it a public address with a
certificate, without opening a port on the router. It carries all three paths, `/sound` like the others:

```sh
sudo tailscale funnel --bg 8787       # https://<machine>.<tailnet>.ts.net/  →  127.0.0.1:8787
tailscale funnel status
sudo tailscale funnel --https=443 off
```

- Needs once: MagicDNS and HTTPS switched on in the Tailscale admin page, and the `funnel` right for this machine (the
  first call prints a link for it). The new name can take ten minutes until everybody can find it.
- `--bg` survives a restart of the machine.
- Port 443 already taken by a `tailscale serve`? Funnel would take its place. Use `--https=8443` (or `10000`), and that
  port in the addresses below.
- The guests need no Tailscale.
- Funnel tells the relay each visitor's address (`X-Forwarded-For`), which the limits per address need. The relay
  believes this header only from its own machine, so leave `--host` at 127.0.0.1.
- All sound then takes the way host → Tailscale → NAS → Tailscale → device. Tailscale limits how much Funnel carries
  and does not say how much. Try it with as many devices as you want to use before you count on it.
- A proxy takes everything at once, however slow the phone behind it is. The relay therefore does not trust the
  connection: every device confirms what has arrived, and no more is sent than can be on its way.

### A path nobody guesses

The name of the machine becomes public with its certificate, so strangers will find the address. Put the relay on a path
of its own instead, and only people with your link know it:

```sh
sudo tailscale funnel --bg --set-path=/<some long random word> 8787
```

The address is then `wss://<machine>.<tailnet>.ts.net/<some long random word>/mqtt`. Everybody you invite gets it with
the link; to lock them out later, choose another word.

### Tell the page

Open the site with the relay in its address. The link for the others carries it along:

```
https://<the site>/?relay=wss://<machine>.<tailnet>.ts.net/<some long random word>/mqtt
```

The page finds `/sound` next to `/mqtt` by itself. The site can come from the relay or stay on GitHub Pages: the relay
answers pages from any address.
