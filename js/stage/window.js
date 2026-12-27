// Runs inside the player window (stage.html). It holds the services' own players, and it shares itself: Chrome then asks one
// question about this one tab instead of showing its list of tabs, holds the tab's sound back on this computer, and from
// then on every link plays without a question. As long as it is shared, Chrome treats this window as seen, also minimised
// or behind others, so nothing in here falls asleep.
//
// The page that opened it (stage.js there) uses it directly, both come from the same place:
//   window.unisonStage = { phase, system, audio, video, now, position, hasPicture, onchange, ask(), load(link), clear(),
//                          left(), play(), pause(), seek(ms), next(), prev() }
//   phase   'opening' | 'asking' | 'ready' | what has to be put right with a click: 'denied' | 'no-audio' | 'stopped' |
//           'click' | 'unsupported' | and at the end 'gone'
import { RATE } from '../config.js';
import { about, fail } from './about.js';
import { HAS_PICTURE, PLAYERS } from './players.js';

const HERE = 'unison-stage'; // the same word in stage.js
const $ = id => document.getElementById(id);
const box = $('player');
const browser = / Edg\//.test(navigator.userAgent) ? 'Edge' : 'Chrome';

const SLOW_MS = 9000;       // a player that is there but does not start by now waits for a click
const DEAD_MS = 25_000;     // one that is not even there by now will not come
const ALONE_MS = 20_000;    // so long the page that opened us may take to reload before the music stops

const EMPTY = { link: null, title: '', artist: '', picture: '', duration: 0, index: 0, count: 1, paused: true, ended: false, preview: false, blocked: false };

let made = null;      // the service whose player is loaded, or being loaded: { service, ready }
let player = null;    // that player, once it is there
let heard = () => {}; // who listens to it: the link that was put on last
let turn = 0;         // counts the links; whatever an older one still brings is dropped
let settle = null;    // the link being started: { ok, no }
let stream = null, asking = false;

const stage = window.unisonStage = {
  phase: 'opening', system: false, audio: null, video: null, now: EMPTY, onchange: null,
  ask, load, clear,
  play() { player?.play(); },
  pause() { player?.pause(); },
  seek(ms) { player?.seek(Math.max(0, ms)); change({ ended: false }); },
  next() { player?.next(); },
  prev() { player?.prev(); },
  get position() { return player ? Math.min(player.position, stage.now.duration || Infinity) : 0; },
  get hasPicture() { return HAS_PICTURE.has(stage.now.link?.service); },
};

function tell() {
  draw();
  try { stage.onchange?.(); } catch { stage.onchange = null; } // a page that has been reloaded since
}
function become(phase, system = false) { Object.assign(stage, { phase, system }); tell(); }
function change(p) { stage.now = { ...stage.now, ...p }; tell(); }

// ---- sharing this window -------------------------------------------------------------------------------------------

async function ask() {
  if (asking || stage.phase === 'ready') return;
  if (!navigator.mediaDevices?.getDisplayMedia || !navigator.mediaDevices.getSupportedConstraints().suppressLocalAudioPlayback) {
    become('unsupported');
    return;
  }
  asking = true;
  become('asking');
  try {
    const got = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser', width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: 30 } },
      audio: {
        suppressLocalAudioPlayback: true, // silent here: it comes back from the other page, in time with everybody
        echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2, sampleRate: RATE,
      },
      preferCurrentTab: true, selfBrowserSurface: 'include',
    });
    const [audio] = got.getAudioTracks(), [video] = got.getVideoTracks();
    if (!audio || audio.getSettings().suppressLocalAudioPlayback !== true) {
      for (const t of got.getTracks()) t.stop();
      become(audio ? 'unsupported' : 'no-audio');
      return;
    }
    // Only the player, for the cinema. Before anybody gets the track: once it has been copied Chrome refuses.
    if (video.cropTo && window.CropTarget) await window.CropTarget.fromElement(box.parentElement).then(t => video.cropTo(t)).catch(() => {});
    stream = got;
    Object.assign(stage, { audio, video });
    audio.addEventListener('ended', () => { if (stream === got) stopped(); });
    become('ready');
  } catch (e) {
    // Chrome 159 lets a page ask by itself. Should it want a click one day, there is a button for it.
    become(e.name === 'InvalidStateError' ? 'click' : e.name === 'NotAllowedError' ? 'denied' : 'unsupported', /system/i.test(e.message));
  } finally { asking = false; }
}

// "Stop sharing" in Chrome's own bar. The player has to go: from now on it would be heard here, early.
function stopped() {
  for (const t of stream.getTracks()) t.stop();
  stream = null;
  Object.assign(stage, { audio: null, video: null });
  clear();
  become('stopped');
}

// ---- playing a link ------------------------------------------------------------------------------------------------

const replaced = () => fail('replaced', 'Something else was put on.');

// Resolves when it plays, or when only a click in here can start it (now.blocked). When it cannot be played, this rejects
// with a code ('link-refused', 'link-gone', 'link-short', 'link-failed'), and what was on before goes on.
async function load(link) {
  const mine = ++turn;
  settle?.no(replaced());
  const told = await about(link); // what is on plays on meanwhile
  if (mine !== turn) throw replaced();
  const before = stage.now.link && { ...stage.now, at: stage.position };
  try {
    await start({ ...told.link, at: told.link.at || link.at }, told, mine);
  } catch (e) {
    if (mine === turn) {
      if (before) start({ ...before.link, at: before.at }, before, mine).catch(() => {}); else clear();
    }
    throw e;
  }
}

function start(link, { title, artist, picture }, mine) {
  return new Promise((resolve, reject) => {
    let slow = 0;
    const end = done => value => { clearTimeout(slow); clearTimeout(dead); if (settle === one) settle = null; done(value); };
    const one = settle = { ok: end(resolve), no: end(reject) };
    const dead = setTimeout(() => one.no(fail('link-failed', 'The service does not answer.')), DEAD_MS);

    heard = ({ error, moved, ...news }) => {
      if (error) {
        if (settle === one) one.no(error); else change({ paused: true, ended: true });
        return;
      }
      for (const k of ['title', 'artist', 'picture']) if (!news[k]) delete news[k]; // better the name we had
      if (news.paused === false) news.blocked = false;
      change(news);
      if (news.paused === false || news.blocked) one.ok();
    };
    change({ ...EMPTY, link, title, artist, picture });
    playerFor(link.service).then(p => {
      if (mine !== turn) return;
      slow = setTimeout(() => { change({ blocked: true }); one.ok(); }, SLOW_MS);
      return p.load(link);
    }).catch(e => one.no(e.code ? e : fail('link-failed', e.message)));
  });
}

// The same player goes on for the next link of the same service: that is quicker, and needs no new permission to play.
function playerFor(service) {
  if (made?.service === service) return made.ready;
  drop();
  const room = document.createElement('div');
  room.dataset.service = service;
  box.replaceChildren(room);
  const one = made = { service, ready: null };
  one.ready = PLAYERS[service](room, news => { if (made === one) heard(news); }).then(p => {
    if (made !== one) { p.destroy(); throw replaced(); }
    return player = p;
  });
  one.ready.catch(() => { if (made === one) made = null; }); // the next try starts from nothing
  return one.ready;
}

function drop() {
  player?.destroy();
  player = made = null;
  box.replaceChildren();
}

function clear() {
  turn++;
  settle?.no(replaced());
  heard = () => {};
  drop();
  change(EMPTY);
}

// ---- what it says --------------------------------------------------------------------------------------------------

const SAYS = {
  opening: ['Opening the player', ''],
  asking: ['Press Allow', `${browser} asks this once. Leave “Also allow tab audio” switched on.`],
  denied: ['One “Allow” is missing', 'Without it the other devices hear nothing. Nothing is recorded.', 'Ask again'],
  'no-audio': ['The sound switch was off', 'Leave “Also allow tab audio” switched on, then press Allow.', 'Ask again'],
  stopped: ['Sharing was stopped', 'The other devices hear nothing until it runs again.', 'Share again'],
  click: ['Start the player', `${browser} then asks once: press Allow.`, 'Start'],
  unsupported: ['Not in this browser', 'Chrome and Edge on a computer can pass this sound on.'],
};

function draw() {
  const { phase, system, now } = stage;
  let [title, words, act] = SAYS[phase] || ['Ready', 'Put on a link from any device in the room.'];
  if (phase === 'denied' && system) words = `Allow ${browser} to record in the settings of this computer first.`;
  if (phase === 'ready' && now.link) {
    title = now.title || 'Playing';
    words = now.blocked ? 'Press play in the player above, this one time.'
      : !now.preview ? now.artist
        : now.link.service === 'spotify' ? 'Only 30 seconds. Log in to Spotify in this browser for whole songs.'
          : 'Only a short part of this song is free.';
  }
  document.body.dataset.phase = phase;
  document.body.toggleAttribute('data-playing', !!now.link);
  if ($('title').textContent !== title) $('title').textContent = title;
  if ($('words').textContent !== words) $('words').textContent = words;
  $('act').hidden = !act;
  if (act) $('act').textContent = act;
  document.title = now.title ? `${now.title} · Unison player` : 'Unison player';
}
$('act').onclick = ask;

// ---- the page it belongs to ----------------------------------------------------------------------------------------

if (window.opener) {
  const hello = () => window.opener?.postMessage(HERE, location.origin);
  new BroadcastChannel(HERE).onmessage = hello; // a page that has been reloaded looks for its window
  addEventListener('pagehide', () => become('gone'));

  let alone = 0;
  stage.left = () => { stage.onchange = null; alone = performance.now(); };
  setInterval(() => {
    if (!window.opener || window.opener.closed) window.close();
    else if (stage.onchange) alone = 0;
    else if (alone && performance.now() - alone > ALONE_MS) { alone = 0; player?.pause(); }
  }, 1000);

  draw();
  hello();
  // Once this page can be seen, so that the question does not stand in front of nothing.
  addEventListener('load', () => requestAnimationFrame(() => setTimeout(ask, 300)));
} else {
  location.replace('./'); // somebody opened this address by hand
}
