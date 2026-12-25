# Unison

Play something on one device and hear it from all of them, in sync.

One device plays: a browser tab (Spotify's web player, YouTube, anything), the whole computer, your own files, a
microphone or line-in. The others open the same page, scan the code and are speakers from then on. No app, no account.

**Open it:** <https://exif88.github.io/unison/>

1. On the notebook, in Chrome or Edge: *Choose what to play*, then a tab. Leave *Also share tab audio* on.
2. On each phone: scan the code and tap *Attach*.
3. *Tune with the microphone* once, with the notebook where you sit. Phones and Bluetooth speakers hide how late they
   are; the microphone hears it.

## Good to know

- **Spotify:** use the web player in a tab. The tab is silenced and comes back in sync with everybody else. The Spotify
  app works through *the whole computer*, but its own sound cannot be silenced from a page: turn the notebook's volume
  to zero and let the other devices play.
- **Films:** choose the *Film* delay, or *Watch here in sync*: the picture is then shown exactly as late as the sound.
  Services with copy protection may show a black picture there.
- **Surround:** switch to *Surround* and drag the devices to where they stand. Sound in a browser is stereo, so the back
  speakers get the room and echo that is in the recording, not a real 5.1 track.
- **Who can play:** Chrome or Edge on a computer for tabs. A phone can play its own files. Attaching works in every
  current browser, on iPhones from iOS 16.4. Before iOS 26 an iPhone gets the sound uncompressed, about 700 MB an hour.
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
