// What plays, from whom, and the one thing to do: "Play a tab" where the browser can share one, a search for a song everywhere
// else. The same slab on every device, in the colour of the one whose sound everybody hears: at the top of a computer's page,
// under the thumb on a phone (css/play.css). When somebody takes over, the new colour sweeps in, on all devices at once.
import { deviceShape, h, hide, icon, put } from './bits.js';
import { createKeys, thisDevice, whoPlays } from './playing.js';
import { SERVICES, mark } from './services.js';

const TILT = 24;          // degrees, as the notes lie
const SWEEP = 620;        // ms
const BAR_STEP = 13, BAR_GAP = 5; // px
const FROM = { tab: 'Spotify', stage: { spotify: 'Spotify', soundcloud: 'SoundCloud', youtu: 'YouTube', vimeo: 'Vimeo', mixcloud: 'Mixcloud' } };
const LONG = 26;          // letters; a longer title is set smaller

const calm = matchMedia('(prefers-reduced-motion: reduce)');

/**
 * createNow({ session, sheet, mine, more, invite }) → { el, draw(state, taken), tick(), strip(isLive) }
 *   sheet   from play-sheet.js      mine   from playing.js      taken   mine.note(state)
 *   more    further things for the one who plays, beside "Stop"; they show and hide themselves
 *   invite  called by the button "Invite"; without it there is none (the page of the room shows its code all the time)
 * Where nobody holds the room together any more, the one thing to do is to carry on with it from here.
 */
export function createNow({ session, sheet, mine, more = [], invite }) {
  const keys = createKeys(session);
  const title = h('h1', { class: 'now-title' });
  const shape = deviceShape('phone');
  const from = h('span');
  const tab = h('button', { class: 'now-go', type: 'button', onclick: () => sheet.tab() }, icon('tab', 26), 'Play a tab');
  const find = h('button', { class: 'now-find', type: 'button', onclick: () => sheet.search() }, icon('search', 24), 'Search a song');
  const carry = h('button', { class: 'now-go', type: 'button', hidden: true, onclick: () => session.carryOn() }, 'Carry on from here');
  const sign = h('span', {}, 'Search a song');
  find.lastChild.replaceWith(sign);
  const bring = invite && h('button', { class: 'now-inv', type: 'button', 'aria-label': 'Invite', onclick: invite }, icon('invite', 22), h('span', {}, 'Invite'));
  // In a room that is always there: the services by name. Spotify is told in its own app where to play; from the others comes
  // a link, so "Paste" waits behind their app.
  const service = (id, act) => h('a', { class: 'now-app', href: SERVICES[id].app, target: '_blank', rel: 'noopener', onclick: act }, mark(id, 30), SERVICES[id].name);
  const spotify = service('spotify');
  const apps = h('div', { class: 'now-apps', hidden: true }, spotify, service('soundcloud', () => sheet.paste('soundcloud')), service('youtube', () => sheet.paste('youtube')));
  const how = h('p', { class: 'now-how', hidden: true });
  const small = (label, act, name = 'now-plain') => h('button', { class: name, type: 'button', onclick: act }, label);
  const stop = small('Stop', () => session.stopSource(), 'now-more');
  const again = small('Play mine again', () => sheet.run(() => mine.again()), 'now-more');
  const whole = small('Whole songs', () => sheet.preview(), 'now-more');
  const other = small('More', () => sheet.more());
  const files = small('Own files', () => sheet.pick());
  const radio = small('Radio', () => sheet.radio());
  const aTab = small('Play a tab', () => sheet.tab());
  const bringToo = invite && h('button', { class: 'now-plain now-bring', type: 'button', onclick: invite }, icon('invite', 21), 'Invite');
  const canvas = h('canvas', { 'aria-hidden': 'true' });
  const pen = canvas.getContext('2d');
  const el = h('section', { class: 'now', 'aria-label': 'What plays' },
    h('div', { class: 'now-words', 'aria-live': 'polite' }, title, h('p', { class: 'now-from' }, shape, from)),
    keys.el,
    apps, how,
    h('div', { class: 'now-do' }, tab, find, carry, bring),
    h('div', { class: 'now-quiet' }, again, stop, whole, more, aTab, bringToo, other, files, radio),
    canvas);

  let color = null;       // on the slab now; '' = nobody plays
  function paint(next) {
    if (next === color) return;
    const first = color === null;
    color = next;
    el.style.setProperty('--by', next || 'var(--bg)');
    const old = [...el.querySelectorAll('.now-wash')];
    const wash = h('i', { class: 'now-wash', style: `background:${next || 'var(--bg)'}` });
    el.prepend(...old, wash);
    const gone = () => old.forEach(o => o.remove());
    if (first || calm.matches || document.hidden) { gone(); return; }
    wash.animate([{ transform: `translateX(-125%) skewX(-${TILT}deg)` }, { transform: `translateX(0) skewX(-${TILT}deg)` }],
      { duration: SWEEP, easing: 'cubic-bezier(.3, .7, .2, 1)' }).onfinish = gone;
  }

  // In Home everything comes from the same device: what tells more is the service.
  function fromHome({ playing, wish, offers }) {
    const { stage } = FROM, link = wish?.state === 'playing' ? wish.link : '';
    const service = playing.kind === 'tab' ? offers?.spotify && FROM.tab : playing.kind === 'stage' && stage[Object.keys(stage).find(k => link.includes(k))];
    return `${playing.controls?.paused ? 'Paused, from' : 'From'} ${playing.name}${service ? `, ${service}` : ''}`;
  }

  const seen = {};
  function draw(state, taken) {
    const who = whoPlays(state);
    const { playing, source, orphan } = state, { waiting } = sheet;
    const canTab = state.can.tab && state.can.tabMute, isHome = state.home && !canTab;
    const isOne = state.home && canTab && !!state.offers?.search && !orphan; // a computer in Home: one field finds everything
    const mute = state.phase === 'paused' && source && !playing?.controls;
    // Spotify without a login gives 30 seconds of each song. Only a tab with one's own account has all of it.
    const isPreview = !!(playing?.controls?.preview || source?.controls?.preview);
    const key = [who?.id, who?.name, who?.color, who?.through, playing?.title, mute, taken, source?.kind, isPreview, canTab, orphan && state.hostName, waiting?.title, waiting?.on, isHome, isOne, state.home && playing && fromHome(state), state.offers?.spotify].join('|');
    keys.draw(state);
    if (key === seen.key) return;
    seen.key = key;
    paint(who?.color || '');
    el.dataset.who = !who ? 'none' : who.self ? 'self' : 'other';
    el.classList.toggle('taken', !!taken);
    put(title, orphan ? `${state.hostName || 'The first device'} is gone` : waiting ? waiting.title : who ? playing.title : 'Nothing is playing');
    title.classList.toggle('long', title.textContent.length > LONG);
    hide(shape, !who || waiting);
    if (who) shape.className = `shape shape-${who.kind}`;
    put(from, orphan ? 'The room can go on without it.'
      : waiting ? waiting.on ? `Press Play on ${waiting.on}` : 'Coming'
        : !who ? isOne ? 'Pick a song. Everybody hears it.' : canTab ? 'Everything in the tab goes to all devices.' : 'Every device here plays along.'
          : isPreview ? 'Only a preview, 30 seconds'
            : state.home && playing.name === state.hostName ? fromHome(state)
            : who.self ? mute ? 'No sound yet. Press play in the tab.' : `From ${thisDevice(state)}`
              : taken ? `${who.name} took over` : `From ${who.name}`);
    el.classList.toggle('waits', !!waiting);
    el.classList.toggle('asks', !!waiting?.on);
    hide(keys.el, !playing?.controls || !!waiting); // they belong to the song that is on its way out
    hide(tab, orphan || !canTab || isOne);
    hide(find, orphan || (canTab && !isOne));
    put(sign, isOne ? 'Song or artist, or paste a link' : 'Search a song');
    hide(aTab, !isOne);
    if (bringToo) hide(bringToo, !isOne);
    hide(carry, !orphan);
    if (bring) hide(bring, orphan || isOne);
    hide(stop, !source);
    hide(again, !taken || orphan);
    hide(whole, !isPreview || !canTab);
    hide(other, orphan || !(canTab || isHome));
    hide(files, orphan || canTab || isHome);
    hide(radio, orphan || canTab || isHome);
    hide(apps, !isHome);
    hide(spotify, !state.offers?.spotify);
    hide(how, !isHome || !state.offers?.spotify);
    put(how, `In Spotify, pick “${state.offers?.spotify}”.`);
    el.classList.toggle('home', !!isHome);
    el.classList.toggle('one', isOne);
  }

  // The sound of the room from bass to treble, cut out of the lower edge of the slab.
  let bars = new Float32Array(0);
  function strip(isLive) {
    const { clientWidth: w, clientHeight: tall } = canvas;
    if (!w) return;
    const ratio = devicePixelRatio;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(tall * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(tall * ratio);
    }
    const n = Math.max(12, Math.floor((w + BAR_GAP) / BAR_STEP));
    if (bars.length !== n) bars = new Float32Array(n);
    if (isLive) session.bands(bars); else bars.fill(0);
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    pen.clearRect(0, 0, w, tall);
    pen.fillStyle = color ? '#0E0F11' : '#3C4148';
    const step = (w + BAR_GAP) / n;
    for (let i = 0; i < n; i++) {
      const high = 3 + bars[i] * (tall - 3);
      pen.fillRect(i * step, tall - high, step - BAR_GAP, high);
    }
  }

  return { el, draw, strip, tick: keys.tick };
}
