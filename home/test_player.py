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
        s.update({'song': 'Song', 'artist': 'Artist', 'login': False, 'away': bool(away), 'plays': s.get('plays', False) if plays is None else plays})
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


if __name__ == '__main__':
    unittest.main()
