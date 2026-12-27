// The official players of the services, all made to answer to the same few words. They stay as they are and in plain sight:
// that is what the services ask for, and why they let anybody embed them without a key.
//
//   const player = await PLAYERS[service](box, report)
//   player.load(link)      starts it. link as from parseLink(), never a short one
//   player.play() pause() seek(ms) next() prev()      player.position → ms      player.destroy()
//   report({ … })          any of: paused, ended, duration, index, count, title, artist, picture, preview, moved (jumped to
//                          another place), blocked (the browser wants a click first), error
import { about, gone, refused, fail } from './about.js';
import { parseLink } from './link.js';

export const PLAYERS = { youtube, soundcloud, spotify, vimeo, mixcloud };
export const HAS_PICTURE = new Set(['youtube', 'vimeo']);

const scripts = new Map();
function script(src) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((ok, no) => {
      const el = Object.assign(document.createElement('script'), { src, async: true, onload: ok });
      el.onerror = () => { scripts.delete(src); el.remove(); no(fail('link-failed', 'The player of this service did not load.')); };
      document.head.append(el);
    }));
  }
  return scripts.get(src);
}
// Two of the scripts say through a function of a fixed name that they are ready.
const calls = {};
const called = name => calls[name] ||= new Promise(ok => { window[name] = ok; });

function frame(box, src) {
  const el = Object.assign(document.createElement('iframe'), { src, allow: 'autoplay; encrypted-media; fullscreen; picture-in-picture' });
  box.replaceChildren(el);
  return el;
}

// Most players tell their position a few times a second; in between it is counted on.
function ticker() {
  let at = 0, since = 0, runs = false;
  const read = () => at + (runs ? Math.min(1500, performance.now() - since) : 0);
  return {
    read,
    // Says whether this was a jump rather than playing on.
    set(ms, running = runs) {
      const jumped = Math.abs(ms - read()) > 1500;
      at = ms; since = performance.now(); runs = running;
      return jumped;
    },
  };
}

// ---- YouTube: IFrame Player API ----------------------------------------------------------------------------------

async function youtube(box, report) {
  const ready = called('onYouTubeIframeAPIReady');
  await script('https://www.youtube.com/iframe_api');
  await ready;
  const el = document.createElement('div');
  box.replaceChildren(el);

  let wanted = null;   // the link whose playlist is being looked up
  let shown = '';      // the video the title belongs to
  let lookup = 0;
  const one = link => { wanted = null; clearTimeout(lookup); p.loadVideoById({ videoId: link.id, startSeconds: link.at / 1000 }); };
  const list = () => p.getPlaylist?.() || [];

  function changed({ data }) {
    if (data === 5 && wanted?.list) { // the playlist is there, now the right one in it
      const link = wanted, i = link.kind === 'video' ? list().indexOf(link.id) : link.index || 0;
      wanted = null;
      clearTimeout(lookup);
      if (i < 0) one(link); else p.loadPlaylist({ listType: 'playlist', list: link.list, index: i, startSeconds: link.at / 1000 });
    } else if (data === 1) {
      report({ paused: false, ended: false, moved: true, duration: p.getDuration() * 1000, count: list().length || 1, index: Math.max(0, p.getPlaylistIndex()) });
      name();
    } else if (data === 2) report({ paused: true });
    else if (data === 0 && p.getPlaylistIndex() >= list().length - 1) report({ paused: true, ended: true });
  }
  // In a playlist, and when somebody picks another video in the player itself.
  async function name() {
    const link = parseLink(p.getVideoUrl());
    if (!link || link.id === shown) return;
    shown = link.id;
    const told = await about({ ...link, url: `https://www.youtube.com/watch?v=${link.id}` }).catch(() => null);
    if (told && shown === link.id) report({ title: told.title, artist: told.artist, picture: told.picture });
  }
  function failed({ data }) {
    if (wanted) { if (wanted.kind === 'video') one(wanted); else report({ error: gone() }); return; }
    if (list().length > 1 && p.getPlaylistIndex() < list().length - 1) { p.nextVideo(); return; } // one of many
    report({ error: data === 101 || data === 150 ? refused() : data === 100 || data === 2 ? gone() : fail('link-failed', `YouTube could not play this (${data}).`) });
  }

  const p = await new Promise(ok => {
    const made = new window.YT.Player(el, {
      width: '100%', height: '100%', playerVars: { playsinline: 1, rel: 0, origin: location.origin },
      events: { onReady: () => ok(made), onStateChange: changed, onError: failed, onAutoplayBlocked: () => report({ blocked: true }) },
    });
  });
  return {
    load(link) {
      shown = link.kind === 'video' ? link.id : '';
      if (!link.list) { one(link); return; }
      wanted = link;
      p.cuePlaylist({ listType: 'playlist', list: link.list });
      clearTimeout(lookup);
      lookup = setTimeout(() => { if (wanted === link) failed({}); }, 6000); // a private list sometimes gives no answer
    },
    play() { p.playVideo(); },
    pause() { p.pauseVideo(); },
    seek(ms) { p.seekTo(ms / 1000, true); },
    next() { p.nextVideo(); },
    prev() { if (p.getCurrentTime() > 3 || p.getPlaylistIndex() < 1) p.seekTo(0, true); else p.previousVideo(); },
    get position() { return (p.getCurrentTime?.() || 0) * 1000; },
    destroy() { clearTimeout(lookup); p.destroy(); },
  };
}

// ---- SoundCloud: Widget API --------------------------------------------------------------------------------------

async function soundcloud(box, report) {
  await script('https://w.soundcloud.com/player/api.js');
  const { Widget } = window.SC, E = Widget.Events;
  const time = ticker();
  let widget = null, start = 0;
  const get = what => new Promise(ok => widget['get' + what](ok));

  async function playing() {
    if (start) { widget.seekTo(start); time.set(start); start = 0; }
    report({ paused: false, ended: false });
    const [sound, sounds, index, duration] = await Promise.all([get('CurrentSound'), get('Sounds'), get('CurrentSoundIndex'), get('Duration')]);
    if (!sound) return;
    report({
      title: sound.title || '', artist: sound.user?.username || '', picture: (sound.artwork_url || sound.user?.avatar_url || '').replace('-large.', '-t500x500.'),
      duration, index, count: sounds.length, preview: sound.policy === 'SNIP',
    });
  }
  const bind = () => {
    widget.bind(E.PLAY, playing);
    widget.bind(E.PAUSE, () => { time.set(time.read(), false); report({ paused: true }); });
    widget.bind(E.PLAY_PROGRESS, e => { if (time.set(e.currentPosition, true)) report({ moved: true }); });
    widget.bind(E.SEEK, e => { time.set(e.currentPosition); report({ moved: true }); });
    widget.bind(E.FINISH, async () => {
      const [sounds, index] = await Promise.all([get('Sounds'), get('CurrentSoundIndex')]);
      if (index >= sounds.length - 1) { time.set(time.read(), false); report({ paused: true, ended: true }); }
    });
    widget.bind(E.ERROR, () => report({ error: gone() }));
  };
  return {
    load(link) {
      time.set(0, false);
      start = link.at;
      if (widget) { widget.load(link.url, { auto_play: true, visual: true, hide_related: true }); return; }
      widget = Widget(frame(box, `https://w.soundcloud.com/player/?url=${encodeURIComponent(link.url)}&auto_play=true&visual=true&hide_related=true`));
      bind();
    },
    play() { widget.play(); },
    pause() { widget.pause(); },
    seek(ms) { time.set(ms); widget.seekTo(ms); },
    next() { widget.next(); },
    prev() { if (time.read() > 3000) this.seek(0); else widget.prev(); },
    get position() { return time.read(); },
    destroy() { widget = null; box.replaceChildren(); },
  };
}

// ---- Spotify: iFrame API -----------------------------------------------------------------------------------------

// Whole songs only for people who are logged in to Spotify in this browser, else 30 seconds. The length gives it away.
const PREVIEW_MS = 30_500;

async function spotify(box, report) {
  const ready = called('onSpotifyIframeApiReady');
  await script('https://open.spotify.com/embed/iframe-api/v1');
  const api = await ready;
  const time = ticker();
  let c = null, last = { uri: '', paused: null, duration: 0 }, near = false;

  function update({ data: { isPaused, duration, position, playingURI } }) {
    if (!playingURI || !duration) return;
    const jumped = time.set(position, !isPaused);
    if (playingURI !== last.uri) {
      const link = parseLink(playingURI);
      about(link).then(told => { if (last.uri === playingURI) report({ title: told.title, artist: told.artist, picture: told.picture }); }, () => {});
    }
    // At its end a song jumps back to the beginning and stands still.
    const ended = isPaused && near && position < 1000;
    near = duration - position < 1500;
    if (playingURI !== last.uri || isPaused !== last.paused || duration !== last.duration || jumped) {
      report({ paused: isPaused, ended, moved: true, duration, preview: !/:episode:/.test(playingURI) && duration < PREVIEW_MS });
    }
    last = { uri: playingURI, paused: isPaused, duration };
  }
  return {
    load(link) {
      last = { uri: '', paused: null, duration: 0 };
      near = false;
      time.set(0, false);
      if (c) { c.loadEntity(link.url, false, link.at / 1000); c.play(); return; }
      const el = document.createElement('div');
      box.replaceChildren(el);
      api.createController(el, { url: link.url, width: '100%', height: '100%' }, made => {
        c = made;
        c.addListener('ready', () => { c.play(); if (link.at) c.seek(Math.round(link.at / 1000)); });
        c.addListener('playback_update', update);
      });
    },
    play() { c?.resume(); },
    pause() { c?.pause(); },
    seek(ms) { time.set(ms); c?.seek(Math.round(ms / 1000)); },
    next() {},
    prev() { this.seek(0); },
    get position() { return time.read(); },
    destroy() { c?.destroy(); box.replaceChildren(); },
  };
}

// ---- Vimeo: Player SDK -------------------------------------------------------------------------------------------

async function vimeo(box, report) {
  await script('https://player.vimeo.com/api/player.js');
  const time = ticker();
  let p = null, turn = 0;
  const bad = e => report(e.name === 'NotAllowedError' ? { blocked: true }
    : { error: e.name === 'PrivacyError' || e.name === 'PasswordError' ? refused() : e.name === 'NotFoundError' ? gone() : fail('link-failed', 'Vimeo could not play this.') });

  function make(url) {
    const el = document.createElement('div');
    box.replaceChildren(el);
    p = new window.Vimeo.Player(el, { url, responsive: false, width: box.clientWidth, height: box.clientHeight });
    p.on('playing', d => { time.set(d.seconds * 1000, true); report({ paused: false, ended: false, moved: true, duration: d.duration * 1000 }); });
    p.on('pause', d => { time.set(d.seconds * 1000, false); report({ paused: true }); });
    p.on('ended', () => { time.set(time.read(), false); report({ paused: true, ended: true }); });
    p.on('timeupdate', d => { if (time.set(d.seconds * 1000)) report({ moved: true }); });
  }
  return {
    async load(link) {
      const mine = ++turn;
      time.set(0, false);
      try {
        if (p) await p.loadVideo(link.url); else { make(link.url); await p.ready(); }
        if (mine !== turn) return;
        if (link.at) await p.setCurrentTime(link.at / 1000);
        await p.play();
      } catch (e) { if (mine === turn) bad(e); }
    },
    play() { p.play().catch(bad); },
    pause() { p.pause().catch(() => {}); },
    seek(ms) { time.set(ms); p.setCurrentTime(ms / 1000).catch(() => {}); },
    next() {},
    prev() { this.seek(0); },
    get position() { return time.read(); },
    destroy() { turn++; p?.destroy().catch(() => {}); box.replaceChildren(); },
  };
}

// ---- Mixcloud: Widget API ----------------------------------------------------------------------------------------

async function mixcloud(box, report) {
  await script('https://widget.mixcloud.com/media/js/widgetApi.js');
  const time = ticker();
  let w = null, duration = 0;

  function bind(widget) {
    w = widget;
    w.events.play.on(() => { time.set(time.read(), true); report({ paused: false, ended: false }); });
    w.events.pause.on(() => { time.set(time.read(), false); report({ paused: true }); });
    w.events.ended.on(() => { time.set(time.read(), false); report({ paused: true, ended: true }); });
    w.events.error.on(() => report({ error: gone() }));
    w.events.progress.on((position, length) => {
      const jumped = time.set(position * 1000);
      if (length !== duration) report({ duration: (duration = length) * 1000 });
      if (jumped) report({ moved: true });
    });
  }
  return {
    async load(link) {
      time.set(0, false);
      duration = 0;
      if (w) { w.load(link.id, true); return; }
      const widget = window.Mixcloud.PlayerWidget(frame(box, `https://player-widget.mixcloud.com/widget/iframe/?hide_cover=1&autoplay=1&feed=${encodeURIComponent(link.id)}`));
      await widget.ready;
      bind(widget);
      w.play();
    },
    play() { w?.play(); },
    pause() { w?.pause(); },
    seek(ms) { time.set(ms); w?.seek(ms / 1000); },
    next() {},
    prev() { this.seek(0); },
    get position() { return time.read(); },
    destroy() { w = null; box.replaceChildren(); },
  };
}
