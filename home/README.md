# Home: a room that is always open

For when there are only phones. A phone's browser cannot take the sound out of another app, so something else has to play:
a small computer at home without a screen. It holds a room under a fixed code, and everybody who opens its link is a
speaker, at home or anywhere else.

- **Spotify:** pick a song in Spotify's own app, with the device *Web Player (Chrome)*. One Premium account, logged in once
  on that computer.
- **Or just type:** the search in the room finds songs on Spotify, SoundCloud and YouTube and shows each one once. A tap plays it
  from Spotify, else from SoundCloud, else from YouTube; the signs beside it choose another one. Pause and next work, too.
- **YouTube, SoundCloud, ...:** paste a link in the room.
- Whatever was started last is heard. When nobody is in the room for two minutes, it stops.

`player.py` starts a hidden Chrome with Spotify's web player and with Unison, and looks after both. It needs Python 3.9 and
Google Chrome (Chromium lacks the part for protected music), nothing else. About 40 % of one core of an Intel N100 and
800 MB of memory.

## Set up (Debian)

```sh
# Chrome in a folder of its own, nothing installed into the system
curl -fsSLO https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo dpkg-deb -x google-chrome-stable_current_amd64.deb /srv/unison/chrome
```

Put this folder to `/srv/unison/home`, set the path of Chrome in `unison-player.service`, then:

```sh
sudo cp unison-player.service /etc/systemd/system/
echo UNISON_ARGS=--login | sudo tee /srv/unison/home/player.env
sudo systemctl daemon-reload && sudo systemctl enable --now unison-player
```

**Log in once.** With `--login` Chrome's control port listens on that computer (127.0.0.1:9339, nowhere else). Bring it to
yours, e.g. `ssh -N -L 9339:127.0.0.1:9339 <that computer>`, open <http://127.0.0.1:9339/json>, take the page of
open.spotify.com and open its `devtoolsFrontendUrl` there: you see the page and can log in. Then close the door again:

```sh
sudo rm /srv/unison/home/player.env && sudo systemctl restart unison-player
```

The code of the room is made at the first start: `/var/lib/unison-player/room.json`. Another code: delete the file and
restart.

## Know this

- A Spotify account plays in one place only. Whoever picks a song in the room fetches Spotify there: what the same account plays
  on another device ends.
- The search reads the services' own pages like a browser (Spotify's with your login, the others without). Their terms do not
  allow that for programs, and a page may look different any day; then that service finds nothing until `player.py` is mended.
- Whoever has the link hears what you play. Give it to people you know.
- The start page shows the name of this room to everybody (`HOME` in `js/config.js`), the code to nobody. The first device gets
  in with the link; from then on every device that has been in there can *Invite* others, also from the start page.
- The services' terms are written for one listener at a time. Among a few friends, at your own risk; not for the public.
- That Chrome does not update itself. Repeat the first step now and then.
