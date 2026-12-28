# Unison

Play something on one device and hear it from all of them, in sync.

Everybody opens the same page and is a speaker from then on. Anybody can put something on, from any device, and take over
from somebody else; it stays in sync. No app, no account.

**Open it:** <https://exif88.github.io/unison/>

1. On one device: open a room. The others scan the code and tap *Join*. Whoever is in can bring in more: *Invite*.
2. *Play something from here*, on whichever device: paste a link, or choose what this device can play.
3. *Line up all speakers* once, on the device that opened the room, laid where you sit. Phones and Bluetooth speakers hide
   how late they are; the microphone hears it.

## Good to know

- **YouTube, SoundCloud, Spotify, Vimeo, Mixcloud:** paste the link, also on a phone. A computer with Chrome or Edge in the
  room plays it in a small player window and everybody hears it. Chrome asks once whether the window may be shared.
- **Any browser tab:** on a computer with Chrome or Edge. The tab is silenced and comes back in sync with everybody else.
  Whole songs from Spotify with your own account are best played this way, from open.spotify.com.
- **Not possible:** the sound of an app, or of the whole computer, and on a phone the sound of another app or tab. No
  browser lets a page hear those, or hold them back.
- **A phone alone** plays its own files, radio, and sound addresses that are open to web pages.
- **Films:** choose the *Film* delay, or *Watch here in sync*: the picture is then shown exactly as late as the sound.
  Services with copy protection may show a black picture there.
- **Surround:** switch to *Surround* and drag the devices to where they stand. Sound in a browser is stereo, so the back
  speakers get the room and echo that is in the recording, not a real 5.1 track.
- **Which browsers:** joining works in every current one, on iPhones from iOS 16.4. Before iOS 26 an iPhone gets the sound uncompressed, about 700 MB an hour.
- **Away from home:** devices connect directly wherever they can: the same Wi-Fi, one phone's hotspot, and some mobile
  networks. Where a mobile network blocks that, the sound goes through a small relay at the author's home, encrypted, with
  limits and no promises. Your own is one file, see [relay/](relay/README.md). Sitting together, one phone's hotspot
  is the better way: everything stays direct.

## How it works

The captured sound is late the moment it leaves the first device, so nobody plays it live. Every device, the first one
included, plays each sample at *capture time + delay* on one shared clock. The delay is the same for everybody, so nobody
hears it.

- The sound travels as time-stamped packets over WebRTC data channels, straight from device to device, encrypted.
- Each device learns the first one's clock from many small pings.
- Each player corrects itself with speed changes of at most 0.3 %, far below what anybody can hear.
- Devices find each other through public MQTT brokers, which see only encrypted noise. The code of the room is the key.

`PLAN.md` has the whole design and the contract of every part.

## For developers

Plain JavaScript modules, no build step. Serve the folder and open it:

```sh
node dev/serve.mjs 5190          # then http://localhost:5190
npm install                      # only for the tests (puppeteer-core, uses the Chrome that is installed)
node dev/e2e.mjs                 # one host, three satellites, real connections; compares what each one really plays
node --test dev/test/link.test.mjs   # the parts have their own tests
```

Measured with `dev/e2e.mjs` in Chrome, all pages on one computer: every satellite within 0.15 ms of the host, directly
and through the relay. Real speakers add their own hidden delay on top, which is what the tuning is for.
