#!/usr/bin/env python3
"""A computer without a screen that always holds a Unison room and plays for it: "Home".

It starts a hidden Chrome with two pages and keeps an eye on them:
  - Spotify's own web player, logged in once by the person. They pick songs in the Spotify app on their phone
    (devices, "Web Player (Chrome)"); this page only plays.
  - Unison, holding the room. It takes the sound of the Spotify tab, or of its own player window when somebody in the
    room puts on a link (YouTube, SoundCloud, ...).
Whatever was started last is heard. Nothing is played by itself, and no password ever passes through here.

Somebody in the room may also just type a song. The room's page hands the words to this program (js/session/asking.js), which
looks for them in Spotify's page and on the public search pages of SoundCloud and YouTube, and starts what was picked. For
Spotify it presses the same buttons a person would. An account plays in one place only: what is picked here ends the music
that the same account plays elsewhere.

    player.py --chrome /path/to/chrome --state /var/lib/unison-player [--site URL] [--login]

--login also opens Chrome's control port on this machine (127.0.0.1:9339), so the person can see the page and log in.
Without it Chrome is spoken to through a pipe only, and nothing else on this machine can reach the logged-in browser.

Python 3.9 or later, nothing else.
"""
import argparse
import html
import json
import os
import re
import secrets
import select
import signal
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, wait

SITE = 'https://exif88.github.io/unison/'
SPOTIFY = 'https://open.spotify.com/'
ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'  # js/config.js
LOOK = 1.0                # seconds between two looks
ALONE = 120               # seconds without anybody in the room: whatever plays is paused
STUCK = 40                # seconds without an answer from a page: load it again
WEB = 3.5                 # seconds the search pages of SoundCloud and YouTube may take
KEEP = 1800               # seconds an answer to the same words is good for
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
        self.asked = []         # what the room's page has handed over: the payloads of its calls of unisonDesk()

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
            for answer in self.messages():
                if answer.get('id') == number:
                    if 'error' in answer:
                        raise RuntimeError(answer['error'].get('message', 'refused'))
                    return answer.get('result', {})
            left = until - time.monotonic()
            if left <= 0:
                raise TimeoutError(method)
            self.read(min(left, 1))

    def messages(self):
        while b'\0' in self.buffer:
            one, self.buffer = self.buffer.split(b'\0', 1)
            message = json.loads(one)
            if message.get('method') == 'Runtime.bindingCalled':
                self.asked.append(message['params'].get('payload', ''))
            else:
                yield message

    def read(self, seconds):
        if self.process.poll() is not None:
            raise Gone(f'Chrome ended with {self.process.returncode}')
        if select.select([self.inn], [], [], seconds)[0]:
            more = os.read(self.inn, 1 << 16)
            if not more:
                raise Gone('Chrome closed the pipe')
            self.buffer += more

    def listen(self, seconds):
        """Waits so long, or until the room's page asks for something."""
        until = time.monotonic() + seconds
        while not self.asked and time.monotonic() < until:
            self.read(max(0, min(until - time.monotonic(), 1)))
            for _ in self.messages():
                pass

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
            time.sleep(0.15)
        return False


# What Spotify's page shows about itself. The button's label is the only sign that tells playing from paused. The page also
# mirrors what the same account plays on another device, a phone in somebody's pocket for example: "Playing on iPhone".
HEARS = '''(() => {
  const away = [...document.querySelectorAll('[data-testid="now-playing-bar"] button')].some(e => /^(playing|listening) on /i.test(e.textContent.trim()));
  const b = document.querySelector('[data-testid="control-button-playpause"]'), m = navigator.mediaSession.metadata;
  const clock = id => (document.querySelector(`[data-testid="${id}"]`)?.innerText || '').split(':').reduce((a, b) => a * 60 + (+b || 0), 0) * 1000;
  return { away, plays: !away && !!b && /paus/i.test(b.ariaLabel || ''), song: m?.title || '', artist: m?.artist || '',
    at: clock('playback-position'), long: +document.querySelector('[data-testid="playback-progressbar"] input')?.max || clock('playback-duration'),
    login: !document.querySelector('[data-testid="user-widget-link"]') && !!document.querySelector('[data-testid="login-button"]') };
})()'''
PAUSE = '''(() => {
  const b = document.querySelector('[data-testid="control-button-playpause"]');
  if (b && /paus/i.test(b.ariaLabel || '')) b.click();
})()'''
# A page of Spotify's is reached as by one of its own links: nothing is loaded again, and what plays goes on.
TURN = '''const turn = path => { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate', { state: {} })); };
  const wait = ms => new Promise(r => setTimeout(r, ms)), rows = () => [...document.querySelectorAll('[data-testid="tracklist-row"]')];
  const idOf = r => r.querySelector('a[href*="/track/"]')?.getAttribute('href').split('/').pop() || '';'''
FIND = '''(async words => { ''' + TURN + '''
  const path = '/search/' + encodeURIComponent(words) + '/tracks', now = () => rows().map(idOf).join();
  const before = now(), isHere = location.pathname === path && before;
  if (!isHere) turn(path);
  let is = isHere;
  for (let i = 0; i < 50 && !is; i++) { await wait(60); const n = now(); is = n && n !== before; }
  if (!is) return [];
  if (!isHere) await wait(120); // the rows below the first ones
  return rows().slice(0, 8).map(r => {
    const time = (r.innerText.match(/\\b(?:\\d+:)?\\d{1,2}:\\d\\d\\b/g) || []).pop() || '';
    return { id: idOf(r), title: r.querySelector('a[href*="/track/"]')?.innerText || '', artist: [...r.querySelectorAll('a[href*="/artist/"]')].map(a => a.innerText).join(', '),
      ms: time.split(':').reduce((a, b) => a * 60 + +b, 0) * 1000, cover: r.querySelector('img')?.src || '' };
  });
})(%s)'''
# Where to press so that this plays: the row of the last search, or the large button on its own page. 'on' = it plays already.
SPOT = '''(async path => { ''' + TURN + '''
  const middle = b => { b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  const row = path.startsWith('track/') && rows().find(r => idOf(r) === path.slice(6)), first = row && row.querySelector('button[aria-label^="Play"], button[aria-label^="Pause"]');
  if (first) return /^pause/i.test(first.ariaLabel) ? 'on' : middle(first);
  const large = () => document.querySelector('[data-testid="action-bar-row"] [data-testid="play-button"]');
  if (large()) { turn('/search'); for (let i = 0; i < 30 && large(); i++) await wait(50); }
  turn('/' + path);
  for (let i = 0; i < 80 && !(large() && document.querySelector('main h1')); i++) await wait(60);
  return large() ? /^pause/i.test(large().ariaLabel) ? 'on' : middle(large()) : null;
})(%s)'''
# The list of devices, open, and in it this one.
HERE = '''(async () => {
  const button = document.querySelector('button[aria-label="Connect to a device"]');
  const row = () => [...document.querySelectorAll('li [data-testid="device-picker-row-sidepanel"]')].find(e => /this web browser$/i.test(e.textContent.trim()));
  if (!row()) button?.click();
  for (let i = 0; i < 40 && !row(); i++) await new Promise(r => setTimeout(r, 60));
  await new Promise(r => setTimeout(r, 150)); // it slides in
  const r = row()?.getBoundingClientRect();
  return r ? [r.x + r.width / 2, r.y + r.height / 2] : null;
})()'''
PRESS = '''((what, value) => {
  const b = document.querySelector('[data-testid="control-button-playpause"]'), plays = /paus/i.test(b?.ariaLabel || '');
  if (what === 'play' || what === 'pause') { if (b && plays !== (what === 'play')) b.click(); return; }
  if (what === 'seek') {
    const bar = document.querySelector('[data-testid="playback-progressbar"] input');
    if (!bar) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(bar, String(value));
    for (const e of ['input', 'change']) bar.dispatchEvent(new Event(e, { bubbles: true }));
    return;
  }
  document.querySelector(`[data-testid="control-button-skip-${what === 'next' ? 'forward' : 'back'}"]`)?.click();
})(%s, %s)'''
ROOM = '''(() => {
  const s = unison.state;
  return { by: s.playing && !s.playing.self ? 'other' : s.playing?.kind || null, live: s.phase === 'live', song: s.playing?.title || '', stage: s.stage, error: s.error?.code || null,
    here: s.devices.filter(d => !d.self && ['ok', 'late', 'syncing'].includes(d.state)).length };
})()'''


# ---- the public search pages: read like a browser reads them, without logging in anywhere ----

AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'


def fetch(url, cookie=''):
    headers = {'User-Agent': AGENT, 'Accept-Language': 'en'}
    if cookie:
        headers['Cookie'] = cookie
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=WEB) as answer:
        return answer.read(6 << 20).decode('utf-8', 'replace')


def clock_ms(text):
    """'3:27' → 207000"""
    seconds = 0
    for part in (text or '').split(':'):
        if not part.strip().isdigit():
            return 0
        seconds = seconds * 60 + int(part)
    return seconds * 1000


def youtube_songs(page):
    m = re.search(r'var ytInitialData = (\{.*?\});</script>', page, re.S)
    songs, stack = [], [json.loads(m.group(1))] if m else []
    while stack:                                       # in the order of the page
        x = stack.pop()
        if isinstance(x, dict):
            v = x.get('videoRenderer')
            if isinstance(v, dict):
                text = lambda part: ''.join(r.get('text', '') for r in (part or {}).get('runs', []))
                ms = clock_ms((v.get('lengthText') or {}).get('simpleText'))
                if v.get('videoId') and ms:            # one without a length is a live stream
                    songs.append({'id': v['videoId'], 'title': text(v.get('title')), 'artist': text(v.get('ownerText')), 'ms': ms,
                                  'cover': f"https://i.ytimg.com/vi/{v['videoId']}/default.jpg"})
                continue
            stack.extend(reversed(list(x.values())))
        elif isinstance(x, list):
            stack.extend(reversed(x))
    return songs[:8]


def soundcloud_links(page):
    """[(address, title)]: only songs, no people and no playlists."""
    found = re.findall(r'<h2><a href="/([\w-]+)/([\w-]+)">([^<]+)</a></h2>', page)
    return [(f'https://soundcloud.com/{who}/{what}', html.unescape(title)) for who, what, title in found if who != 'search' and what != 'sets'][:6]


def search_youtube(words):
    # The cookie says no to everything the page would like to store.
    return youtube_songs(fetch('https://www.youtube.com/results?' + urllib.parse.urlencode({'search_query': words, 'hl': 'en'}), 'SOCS=CAI'))


def about_soundcloud(link, title):
    """Who made it and its picture; None when no other page may play it."""
    try:
        a = json.loads(fetch('https://soundcloud.com/oembed?' + urllib.parse.urlencode({'format': 'json', 'url': link})))
        return {'id': link, 'title': title, 'artist': a.get('author_name') or '', 'ms': 0, 'cover': a.get('thumbnail_url') or ''}
    except (OSError, ValueError):
        return None


class Web:
    """Both pages at the same time, beside everything else."""

    def __init__(self):
        self.pool = ThreadPoolExecutor(12, thread_name_prefix='search')

    def soundcloud(self, words):
        links = soundcloud_links(fetch('https://soundcloud.com/search/sounds?' + urllib.parse.urlencode({'q': words})))
        return [s for s in self.pool.map(lambda x: about_soundcloud(*x), links) if s]

    def start(self, words):
        return {'soundcloud': self.pool.submit(self.soundcloud, words), 'youtube': self.pool.submit(search_youtube, words)}

    @staticmethod
    def collect(jobs, until):
        wait(jobs.values(), max(0, until - time.monotonic()))
        found = {}
        for name, job in jobs.items():
            try:
                found[name] = job.result(0) if job.done() else []
            except Exception as e:                     # a page of somebody else may look different any day
                log(name, 'could not be searched:', type(e).__name__)
                found[name] = []
        return found


class Home:
    def __init__(self, chrome, site, state):
        self.chrome, self.site, self.state = chrome, site, state
        self.spotify = self.room = None
        self.plays = False          # Spotify, here, at the last look
        self.heard = False          # its sound has really come through here since it was started
        self.by = None              # who plays in the room, at the last look
        self.told = None            # the title given to the room
        self.offered = None
        self.web = Web()
        self.known = {}             # words → (when, what was found)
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
        if not self.room:
            self.room = Page(self.chrome)
            self.chrome.call('Runtime.enable', {}, self.room.session)
            self.chrome.call('Runtime.addBinding', {'name': 'unisonDesk'}, self.room.session)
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
        self.room.run('unison.setDesk?.(m => unisonDesk(JSON.stringify(m))), 1')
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

    # ---- somebody in the room asks for something ----

    def serve(self):
        """Everything that was asked meanwhile, in its order."""
        while self.chrome.asked:
            try:
                m = json.loads(self.chrome.asked.pop(0))
            except ValueError:
                continue
            if 'press' in m:
                self.press(m['press'], m.get('value'))
                continue
            answer = {'n': m.get('n')}
            try:
                if 'search' in m:
                    answer['found'] = self.search(str(m['search']))
                elif 'play' in m:
                    self.play(str(m['play']))
                    answer['ok'] = True
            except (RuntimeError, TimeoutError) as e:
                log('it did not work:', e)
                answer['code'] = 'link-failed' if 'play' in m else 'search-failed'
            self.room.run(f'unison.deskSays({json.dumps(answer)}), 1')

    def search(self, words):
        words = ' '.join(words.split())[:120]
        key, t = words.lower(), time.monotonic()
        if key in self.known and t - self.known[key][0] < KEEP:
            return self.known[key][1]
        jobs = self.web.start(words)
        songs = []
        if self.offered and 'spotify' in self.offered:
            try:
                songs = self.spotify.run(FIND % json.dumps(words), 6) or []
            except (RuntimeError, TimeoutError) as e:
                log('Spotify could not be searched:', e)
        found = {'spotify': songs, **self.web.collect(jobs, t + WEB)}
        if all(found.values()):                        # one that did not answer may do so the next time
            self.known[key] = (t, found)
            for old in list(self.known)[:-300]:
                del self.known[old]
        return found

    def play(self, path):
        """Something on Spotify, 'track/…': on this device, whatever the account did elsewhere before."""
        if not re.fullmatch(r'(track|album|playlist|artist)/[A-Za-z0-9]{22}', path):
            raise RuntimeError('not something of Spotify')
        if self.spotify.run(HEARS)['away']:
            at = self.spotify.run(HERE, 10)
            if not at:
                raise RuntimeError('this device is not in the list')
            self.spotify.click(*at)
            if not self.spotify.wait(f'!({HEARS}).away', 8):
                raise RuntimeError('it stays on the other device')
            log('fetched from another device')
        was = self.spotify.run(HEARS)
        at = self.spotify.run(SPOT % json.dumps(path), 12)
        if not at:
            raise RuntimeError('there is nothing to press')
        if at == 'on':
            self.spotify.run(PRESS % ('"play"', 'null'))
        else:
            self.spotify.click(*at)
        until = time.monotonic() + 8
        while True:
            s = self.spotify.run(HEARS)
            # The same song once more counts as well, from its beginning or from where it was paused.
            if s['plays'] and (not was['plays'] or at == 'on' or s['song'] != was['song'] or s['at'] < was['at']):
                break
            if time.monotonic() > until:
                raise RuntimeError('it does not start')
            time.sleep(0.08)
        if s['at'] > 3000:                             # it was paused in the middle some time ago; now somebody wants to hear it
            self.spotify.run(PRESS % ('"seek"', '0'))
            s['at'] = 0
        if self.room.run(ROOM)['by'] != 'tab':
            self.take_spotify()
        self.plays, self.by = True, 'tab'
        self.tell(s)
        log('Spotify plays what somebody picked')

    def press(self, what, value=None):
        if what in ('play', 'pause', 'next', 'prev', 'seek') and self.by == 'tab':
            self.spotify.run(PRESS % (json.dumps(what), json.dumps(value if isinstance(value, (int, float)) else None)))
            time.sleep(0.2)
            self.tell(self.spotify.run(HEARS))

    def tell(self, s):
        """The room learns what Spotify plays, and gets its buttons."""
        title = f"{s['song']}, {s['artist']}" if s['song'] and s['artist'] else s['song']
        if title and title != self.told:
            self.told = title
            self.room.run(f'unison.setTitle?.({json.dumps(title)}), 1')
        buttons = {'paused': not s['plays'], 'position': s['at'], 'duration': s['long']}
        self.room.run(f'unison.setControls?.({json.dumps(buttons)}), 1')

    # ---- once a second ----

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

        offers = {'search': 'SoundCloud, YouTube'} if s['login'] else {'spotify': 'Web Player (Chrome)', 'search': 'Spotify, SoundCloud, YouTube'}
        if offers != self.offered:
            self.offered = offers
            self.room.run(f'unison.setOffers?.({json.dumps(offers)}), 1')
            log('Spotify is', 'ready' if 'spotify' in offers else 'not logged in')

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

        if r['here'] or not r['by']:
            self.company = t
        elif t - self.company > ALONE:
            log('nobody listens, it stops')
            self.company = t
            if r['by'] != 'tab':
                self.room.run("unison.transport?.('pause'), 1")
            self.pause_spotify()
            self.room.run('unison.stopSource(), 1')   # whoever comes next finds an empty room, not an old song
            return

        if r['by'] == 'tab' and not s['away']:
            self.tell(s)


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
        looked = 0
        while True:
            chrome.listen(LOOK)
            try:
                home.serve()
                if time.monotonic() - looked >= LOOK * .9:
                    looked = time.monotonic()
                    home.look()
            except (RuntimeError, TimeoutError) as e:
                log('look again:', e)
    except Gone as e:
        log(e)           # systemd starts everything anew
        sys.exit(1)


if __name__ == '__main__':
    main()
