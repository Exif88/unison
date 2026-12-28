"""python3 home/test_player.py: what the home player does with what it sees. No Chrome needed."""
import unittest

import player


class FakePage:
    def __init__(self):
        self.sees, self.ran = {}, []

    def run(self, expression, timeout=15):
        if expression in (player.HEARS, player.ROOM):
            return dict(self.sees)
        self.ran.append(expression)


class Looks(unittest.TestCase):
    def setUp(self):
        player.log = lambda *_: None
        self.home = player.Home(None, player.SITE, '/nowhere')
        self.home.spotify, self.home.room = FakePage(), FakePage()
        self.see(plays=False)
        self.home.look()

    def see(self, plays=None, away=None, by='same', live=None, here=1):
        s, r = self.home.spotify.sees, self.home.room.sees
        s.update({'song': 'Song', 'artist': 'Artist', 'login': False, 'at': 5000, 'long': 200000, 'away': bool(away), 'plays': s.get('plays', False) if plays is None else plays})
        r.update({'by': r.get('by') if by == 'same' else by, 'live': r.get('live', False) if live is None else live, 'song': '', 'stage': 'open', 'error': None, 'here': here})
        self.home.spotify.ran.clear()
        self.home.room.ran.clear()

    def paused(self):
        return player.PAUSE in self.home.spotify.ran

    def took(self):
        return any("chooseSource('tab')" in e for e in self.home.room.ran)

    def test_spotify_started_here_is_taken(self):
        self.see(plays=True)
        self.home.look()
        self.assertTrue(self.took())

    def test_spotify_on_another_device_is_left_alone(self):
        self.see(plays=False, away=True)
        self.home.look()
        self.assertFalse(self.took())
        self.see(away=True, by='stage', live=True)
        self.home.look()
        self.assertFalse(self.paused())

    def test_a_link_pauses_only_what_was_heard_here(self):
        self.see(plays=True)
        self.home.look()
        self.see(by='tab', live=True)
        self.home.look()
        self.see(by='stage')
        self.home.look()
        self.assertTrue(self.paused())

    def test_never_pauses_what_never_came_through_here(self):
        # The page says that it plays, but the room stayed silent: it may well be another device.
        self.see(plays=True)
        self.home.look()
        self.see(by='tab', live=False)
        self.home.look()
        self.see(by='stage', live=True)
        self.home.look()
        self.assertFalse(self.paused())

    def test_moved_on_to_the_phone(self):
        self.see(plays=True)
        self.home.look()
        self.see(by='tab', live=True)
        self.home.look()
        self.see(plays=False, away=True)
        self.home.look()
        self.assertTrue(any('stopSource' in e for e in self.home.room.ran))
        self.assertFalse(self.paused())

    def test_pauses_when_nobody_listens(self):
        self.see(plays=True)
        self.home.look()
        self.see(by='tab', live=True, here=0)
        self.home.look()
        self.home.company -= player.ALONE + 1
        self.see()
        self.home.room.sees['here'] = 0
        self.home.look()
        self.assertTrue(self.paused())
        self.assertTrue(any('stopSource' in e for e in self.home.room.ran), 'whoever comes next finds no old song')


class Finds(unittest.TestCase):
    """The public pages, as they looked on 28 December 2026."""

    def test_youtube(self):
        one = lambda i, title, length: {'videoRenderer': {'videoId': i, 'title': {'runs': [{'text': title}]}, 'ownerText': {'runs': [{'text': 'Somebody'}]}, **({'lengthText': {'simpleText': length}} if length else {})}}
        data = {'contents': [{'a': [one('7KIHvuMl4Kk', 'The Stranglers - Golden Brown', '3:27'), one('live4567890', 'Live now', '')]}, one('ji1TIBybjp4', 'Second', '1:03:31')]}
        songs = player.youtube_songs('<script>var ytInitialData = ' + player.json.dumps(data) + ';</script><script>')
        self.assertEqual([(s['id'], s['ms']) for s in songs], [('7KIHvuMl4Kk', 207000), ('ji1TIBybjp4', 3811000)])
        self.assertEqual(player.youtube_songs('<html>another page</html>'), [])

    def test_soundcloud(self):
        page = '<ul><li><a href="/search/sounds">Search for Tracks</a></li></ul><ul><li><h2><a href="/forss/flickermood">Flicker &amp; mood</a></h2></li><li><h2><a href="/somebody">Somebody</a></h2></li></ul>'
        self.assertEqual(player.soundcloud_links(page), [('https://soundcloud.com/forss/flickermood', 'Flicker & mood')])


class Desk(unittest.TestCase):
    """What the room asks for: Spotify and the web are stood in for."""

    def setUp(self):
        player.log = lambda *_: None
        self.home = player.Home(FakeChrome(), player.SITE, '/nowhere')
        self.home.spotify, self.home.room = Spotify(), Room()
        self.home.offered = {'spotify': 'x', 'search': 'y'}
        self.asked = []
        self.home.web = self
        self.web = {'soundcloud': [{'id': 's'}], 'youtube': [{'id': 'y'}]}

    def start(self, words):
        self.asked.append(words)
        return {}

    def collect(self, jobs, until):
        return self.web

    def ask(self, **m):
        self.home.chrome.asked.append(player.json.dumps(m))
        self.home.serve()
        said = [e for e in self.home.room.ran if 'deskSays' in e]
        return player.json.loads(said[-1][len('unison.deskSays('):-len('), 1')]) if said else None

    def test_search_answers_once_for_the_same_words(self):
        a = self.ask(n=1, search='  golden   brown ')
        self.assertEqual(a, {'n': 1, 'found': {'spotify': [{'id': 'found'}], **self.web}})
        self.assertEqual(self.ask(n=2, search='Golden Brown')['n'], 2)
        self.assertEqual(self.asked, ['golden brown'])

    def test_search_goes_on_when_one_page_is_silent(self):
        self.home.spotify.broken = True
        self.assertEqual(self.ask(n=1, search='x')['found']['spotify'], [])
        self.home.spotify.broken = False
        self.assertEqual(self.ask(n=2, search='x')['found']['spotify'], [{'id': 'found'}], 'and is asked again')

    def test_a_song_is_fetched_here_first(self):
        self.home.spotify.away = True
        self.assertEqual(self.ask(n=3, play='track/' + 'a' * 22), {'n': 3, 'ok': True})
        self.assertEqual(self.home.spotify.pressed, ['this device', 'song'])
        self.assertTrue(any("chooseSource('tab')" in e for e in self.home.room.ran))

    def test_the_same_song_once_more(self):
        self.home.spotify.same = True                   # it was paused, and goes on under the same name
        t = player.time.monotonic()
        self.assertEqual(self.ask(n=3, play='track/' + 'a' * 22)['ok'], True)
        self.assertLess(player.time.monotonic() - t, 1)
        self.assertEqual(self.home.spotify.buttons, ['"seek"'], 'from its beginning')

    def test_nothing_is_pressed_while_it_stays_elsewhere(self):
        self.home.spotify.away = self.home.spotify.stays = True
        self.assertEqual(self.ask(n=4, play='track/' + 'a' * 22), {'n': 4, 'code': 'link-failed'})
        self.assertEqual(self.home.spotify.pressed, ['this device'])

    def test_only_addresses_of_spotify(self):
        self.assertEqual(self.ask(n=5, play='track/../../x')['code'], 'link-failed')
        self.assertEqual(self.home.spotify.pressed, [])

    def test_buttons_reach_spotify_only_while_it_is_heard(self):
        self.ask(press='pause')
        self.assertEqual(self.home.spotify.buttons, [])
        self.home.by = 'tab'
        self.ask(press='pause')
        self.ask(press='explode')
        self.assertEqual(self.home.spotify.buttons, ['"pause"'])


class FakeChrome:
    def __init__(self):
        self.asked = []


class Room(FakePage):
    def run(self, expression, timeout=15):
        if expression == player.ROOM:
            return {'by': None, 'live': False, 'here': 1}
        self.ran.append(expression)


class Spotify:
    away = stays = broken = plays = same = False

    def __init__(self):
        self.pressed, self.buttons, self.next = [], [], None

    def run(self, expression, timeout=15):
        if expression == player.HEARS:
            return {'away': self.away, 'plays': self.plays and not self.away, 'song': 'New' if self.plays and not self.same else 'Old', 'artist': 'A', 'at': 5000 if self.same else 0, 'long': 1000, 'login': False}
        if expression == player.HERE:
            self.next = 'this device'
            return [1, 1]
        if self.broken:
            raise RuntimeError('silent')
        if 'const path = \'/search/\'' in expression:
            return [{'id': 'found'}]
        if 'const middle' in expression:
            self.next = 'song'
            return [2, 2]
        if 'control-button-skip-' in expression:
            self.buttons.append(expression.rsplit('(', 1)[1].split(',')[0])

    def click(self, x, y):
        self.pressed.append(self.next)
        if self.next == 'this device':
            self.away = self.stays
        else:
            self.plays = True

    def wait(self, expression, seconds):
        return not self.away


if __name__ == '__main__':
    unittest.main()
