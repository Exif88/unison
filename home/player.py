#!/usr/bin/env python3
"""A computer without a screen that always holds a Unison room and plays for it: "Home".

It starts a hidden Chrome with two pages and keeps an eye on them:
  - Spotify's own web player, logged in once by the person. They pick songs in the Spotify app on their phone
    (devices, "Web Player (Chrome)"); this page only plays.
  - Unison, holding the room. It takes the sound of the Spotify tab, or of its own player window when somebody in the
    room puts on a link (YouTube, SoundCloud, ...).
Whatever was started last is heard. Nothing is played by itself, and no password ever passes through here.

    player.py --chrome /path/to/chrome --state /var/lib/unison-player [--site URL] [--login]

--login also opens Chrome's control port on this machine (127.0.0.1:9339), so the person can see the page and log in.
Without it Chrome is spoken to through a pipe only, and nothing else on this machine can reach the logged-in browser.

Python 3.9 or later, nothing else.
"""
import argparse
import json
import os
import secrets
import select
import signal
import subprocess
import sys
import time

SITE = 'https://exif88.github.io/unison/'
SPOTIFY = 'https://open.spotify.com/'
ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'  # js/config.js
LOOK = 1.0                # seconds between two looks
ALONE = 120               # seconds without anybody in the room: whatever plays is paused
STUCK = 40                # seconds without an answer from a page: load it again
FRESH = 5 * 3600          # a Spotify page that idles this long is loaded again, or the app forgets this device


def log(*words):
    print(*words, flush=True)


class Gone(Exception):
    """Chrome is not there any more."""


class Chrome:
    """Chrome's control protocol over its pipe: JSON messages with a zero byte in between."""

    def __init__(self, path, profile, login):
        to_chrome, self.out = os.pipe()
        self.inn, from_chrome = os.pipe()

        def hand_over():  # Chrome reads from 3 and writes to 4
            a, b = os.dup(to_chrome), os.dup(from_chrome)
            os.dup2(a, 3)
            os.dup2(b, 4)

        args = [path, '--headless=new', f'--user-data-dir={profile}', '--remote-debugging-pipe', '--no-first-run',
                '--no-default-browser-check', '--disable-audio-output', '--autoplay-policy=no-user-gesture-required',
                '--auto-accept-this-tab-capture', '--auto-select-tab-capture-source-by-title=Spotify', '--window-size=1280,800',
                '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
                '--disable-renderer-backgrounding', '--disable-popup-blocking', '--lang=en-US']
        if login:
            args += ['--remote-debugging-port=9339', '--remote-allow-origins=http://127.0.0.1:9339']
        self.process = subprocess.Popen(args + ['about:blank'], pass_fds=(3, 4), preexec_fn=hand_over,
                                        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(to_chrome)
        os.close(from_chrome)
        self.buffer = b''
        self.count = 0

    def call(self, method, params=None, session=None, timeout=30):
        self.count += 1
        number = self.count
        message = {'id': number, 'method': method, 'params': params or {}}
        if session:
            message['sessionId'] = session
        data = json.dumps(message).encode() + b'\0'
        while data:
            try:
                data = data[os.write(self.out, data):]
            except OSError as e:
                raise Gone(str(e))
        until = time.monotonic() + timeout
        while True:
            while b'\0' in self.buffer:
                one, self.buffer = self.buffer.split(b'\0', 1)
                answer = json.loads(one)
                if answer.get('id') == number:
                    if 'error' in answer:
                        raise RuntimeError(answer['error'].get('message', 'refused'))
                    return answer.get('result', {})
            left = until - time.monotonic()
            if left <= 0:
                raise TimeoutError(method)
            if self.process.poll() is not None:
                raise Gone(f'Chrome ended with {self.process.returncode}')
            if select.select([self.inn], [], [], min(left, 1))[0]:
                more = os.read(self.inn, 1 << 16)
                if not more:
                    raise Gone('Chrome closed the pipe')
                self.buffer += more

    def stop(self):
        try:
            self.call('Browser.close', timeout=5)  # so the login is written to disk
        except Exception:
            pass
        try:
            self.process.wait(8)
        except subprocess.TimeoutExpired:
            self.process.kill()


class Page:
    def __init__(self, chrome, url='about:blank'):
        self.chrome = chrome
        self.target = chrome.call('Target.createTarget', {'url': url})['targetId']
        self.session = chrome.call('Target.attachToTarget', {'targetId': self.target, 'flatten': True})['sessionId']

    def go(self, url):
        self.chrome.call('Page.navigate', {'url': url}, self.session)

    def run(self, expression, timeout=15):
        """The value of an expression in the page. As if clicked: a page may ask for a tab's sound only then."""
        r = self.chrome.call('Runtime.evaluate', {'expression': expression, 'userGesture': True, 'awaitPromise': True,
                                                  'returnByValue': True}, self.session, timeout)
        if 'exceptionDetails' in r:
            d = r['exceptionDetails']
            raise RuntimeError((d.get('exception') or {}).get('description', d.get('text', 'error')).split('\n')[0])
        return r.get('result', {}).get('value')

    def click(self, x, y):
        """A real click. Chrome takes one only in the page that is in front."""
        self.chrome.call('Page.bringToFront', {}, self.session)
        for kind in ('mousePressed', 'mouseReleased'):
            self.chrome.call('Input.dispatchMouseEvent', {'type': kind, 'x': x, 'y': y, 'button': 'left', 'clickCount': 1}, self.session, 10)

    def wait(self, expression, seconds):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            try:
                if self.run(expression):
                    return True
            except (RuntimeError, TimeoutError):
                pass
            time.sleep(0.5)
        return False


# What Spotify's page shows about itself. The button's label is the only sign that tells playing from paused. The page also
# mirrors what the same account plays on another device, a phone in somebody's pocket for example: "Playing on iPhone".
HEARS = '''(() => {
  const away = [...document.querySelectorAll('[data-testid="now-playing-bar"] button')].some(e => /^(playing|listening) on /i.test(e.textContent.trim()));
  const b = document.querySelector('[data-testid="control-button-playpause"]'), m = navigator.mediaSession.metadata;
  return { away, plays: !away && !!b && /paus/i.test(b.ariaLabel || ''), song: m?.title || '', artist: m?.artist || '',
    login: !document.querySelector('[data-testid="user-widget-link"]') && !!document.querySelector('[data-testid="login-button"]') };
})()'''
PAUSE = '''(() => {
  const b = document.querySelector('[data-testid="control-button-playpause"]');
  if (b && /paus/i.test(b.ariaLabel || '')) b.click();
})()'''
ROOM = '''(() => {
  const s = unison.state;
  return { by: s.playing && !s.playing.self ? 'other' : s.playing?.kind || null, live: s.phase === 'live', song: s.playing?.title || '', stage: s.stage, error: s.error?.code || null,
    here: s.devices.filter(d => !d.self && ['ok', 'late', 'syncing'].includes(d.state)).length };
})()'''


class Home:
    def __init__(self, chrome, site, state):
        self.chrome, self.site, self.state = chrome, site, state
        self.spotify = self.room = None
        self.plays = False          # Spotify, here, at the last look
        self.heard = False          # its sound has really come through here since it was started
        self.by = None              # who plays in the room, at the last look
        self.told = None            # the title given to the room
        self.offered = None
        self.fresh = self.company = time.monotonic()
        self.answered = {'spotify': time.monotonic(), 'room': time.monotonic()}

    def names(self):
        """The room's code and this device's own id: made once, kept for good."""
        path = os.path.join(self.state, 'room.json')
        try:
            with open(path) as f:
                return json.load(f)
        except (OSError, ValueError):
            names = {'room': ''.join(secrets.choice(ALPHABET) for _ in range(6)), 'id': secrets.token_hex(8)}
            with open(path, 'w') as f:
                json.dump(names, f)
            os.chmod(path, 0o600)
            return names

    def open_spotify(self):
        self.spotify = self.spotify or Page(self.chrome)
        self.spotify.go(SPOTIFY)
        # Spotify does not play in a page that nobody has touched. The upper left corner is empty.
        if self.spotify.wait("!!document.querySelector('[data-testid=\"user-widget-link\"]')", 25):
            self.spotify.click(2, 2)
        self.fresh = self.answered['spotify'] = time.monotonic()
        self.plays = False

    def open_room(self):
        names = self.names()
        self.room = self.room or Page(self.chrome)
        # A harmless file of the same address first: the code has to be in place before the page itself starts.
        self.room.go(self.site + 'manifest.webmanifest')
        if not self.room.wait(f'location.href.startsWith({json.dumps(self.site)})', 60):
            raise TimeoutError('the site does not answer')
        self.room.run(f"sessionStorage.setItem('unison.room', {json.dumps(json.dumps(names['room']))}), "
                      f"sessionStorage.setItem('unison.id', {json.dumps(json.dumps(names['id']))}), "
                      f"localStorage.setItem('unison.room', {json.dumps(json.dumps(names['room']))}), "
                      "localStorage.setItem('unison.name', JSON.stringify('Home')), 1")
        self.room.go(self.site + '?lab&host&home')
        if not self.room.wait('!!window.unison', 60):
            raise TimeoutError('the page does not start')
        self.room.run('unison.start().then(() => 1)', 30)
        # Nobody listens at this machine, so it is no speaker.
        self.room.run('unison.setDevice(unison.state.devices[0].id, { muted: true }), 1')
        try:
            self.room.run('unison.openStage().then(() => 1)', 30)
        except (RuntimeError, TimeoutError) as e:
            log('the player window did not open:', e)
        self.by = self.told = self.offered = None
        self.answered['room'] = time.monotonic()
        log('the room is open')

    def take_spotify(self):
        """The room hears the Spotify tab. It is found by its name, which is the song's name while it plays."""
        self.spotify.run("document.title = 'Spotify', 1")
        self.room.run("unison.chooseSource('tab').then(() => 1)", 25)
        problem = self.room.run('unison.state.error?.code || null')
        if problem:
            log('the sound of the Spotify tab was not to be had:', problem)
        self.told = None

    def pause_spotify(self):
        """Only what was heard here. The same button would also pause the music on the person's own phone."""
        if self.heard:
            self.spotify.run(PAUSE)
            self.heard = False

    def look(self):
        t = time.monotonic()
        try:
            s = self.spotify.run(HEARS)
            self.answered['spotify'] = t
        except (RuntimeError, TimeoutError):
            s = None
        try:
            r = self.room.run(ROOM)
            self.answered['room'] = t
        except (RuntimeError, TimeoutError):
            r = None

        if t - self.answered['room'] > STUCK:
            log('the room does not answer, it is opened again')
            self.open_room()
            return
        if t - self.answered['spotify'] > STUCK or (s and not s['plays'] and t - self.fresh > FRESH and not (r and r['here'])):
            self.open_spotify()
            return
        if not s or not r:
            return

        offers = None if s['login'] else {'spotify': 'Web Player (Chrome)'}
        if offers != self.offered:
            self.offered = offers
            self.room.run(f'unison.setOffers?.({json.dumps(offers)}), 1')
            log('Spotify is', 'ready' if offers else 'not logged in')

        if s['plays'] and not self.plays and r['by'] != 'tab':
            self.take_spotify()                       # started in the Spotify app: that is what everybody hears now
            log('Spotify plays')
        elif s['plays'] and r['by'] not in (None, 'tab') and r['by'] != self.by:
            self.pause_spotify()                      # somebody in the room put on something else
            log('something else plays, Spotify pauses')
            s['plays'] = False
        elif s['away'] and r['by'] == 'tab':
            self.room.run('unison.stopSource(), 1')   # it went on to another device
            log('Spotify plays on another device')
        self.heard = s['plays'] and (self.heard or (r['by'] == 'tab' and r['live']))
        self.plays, self.by = s['plays'], r['by']

        if r['here'] or not (r['by'] and r['live']):
            self.company = t
        elif t - self.company > ALONE:
            log('nobody listens, it pauses')
            self.company = t
            self.room.run("unison.transport?.('pause'), 1")
            self.pause_spotify()

        title = f"{s['song']}, {s['artist']}" if s['song'] and s['artist'] else s['song']
        if r['by'] == 'tab' and title and title != self.told:
            self.told = title
            self.room.run(f'unison.setTitle?.({json.dumps(title)}), 1')


def main():
    p = argparse.ArgumentParser(description='A room that is always open, and plays.')
    p.add_argument('--chrome', required=True)
    p.add_argument('--state', required=True, help='folder for the login and the code of the room')
    p.add_argument('--site', default=SITE)
    p.add_argument('--login', action='store_true', help='open the control port on this machine, to log in to Spotify')
    a = p.parse_args()
    a.site = a.site.rstrip('/') + '/'

    chrome = Chrome(a.chrome, os.path.join(a.state, 'profile'), a.login)

    def end(*_):
        chrome.stop()
        sys.exit(0)
    signal.signal(signal.SIGTERM, end)
    signal.signal(signal.SIGINT, end)

    home = Home(chrome, a.site, a.state)
    try:
        while True:  # the network may come up later than this program
            try:
                home.open_spotify()
                home.open_room()
                break
            except (RuntimeError, TimeoutError) as e:
                log('not yet:', e)
                time.sleep(10)
        while True:
            time.sleep(LOOK)
            try:
                home.look()
            except (RuntimeError, TimeoutError) as e:
                log('look again:', e)
    except Gone as e:
        log(e)           # systemd starts everything anew
        sys.exit(1)


if __name__ == '__main__':
    main()
