// What phones do to a page that wants to be a loudspeaker, and what helps. Read from WebKit's and Chromium's source,
// because the documentation says little about it:
//
//   iPhone, ring switch on silent    Web Audio counts as "ambient" sound and is muted, media elements are not. With
//                                    navigator.audioSession.type = 'playback' (since 16.4) it plays like music does.
//   iPhone, locked or in background  Up to 17.5 WebKit stops every AudioContext that is connected to the speaker. From
//                                    17.6 on it keeps running if the type is 'playback' (WebKit bug 261554). A silent
//                                    <audio> beside it changes nothing on the older ones.
//   iPhone, call or Siri             The context goes to 'interrupted' and usually comes back by itself, but it may also
//                                    stay there, or say 'running' while its clock stands still (bugs 263627, 276687).
//   Android, locked                  Web Audio goes on, but Chrome shows no media notification for it, so Android treats
//                                    Chrome as an idle app: it may freeze it, and Android 17 silently mutes such apps.
//                                    A media element longer than 5 s brings the notification, and with it the right to
//                                    play on. It also makes the music stop for a phone call.
//
// Sending the sound itself through a media element would play on a locked iPhone before 17.6 too, but its delay is
// neither small nor known to the page, and being on time is the whole point. So the element only ever plays silence.

const wait = ms => new Promise(done => setTimeout(done, ms));
const touch = () => navigator.maxTouchPoints > 1;

// ------------------------------------------------------------------------------------------------ the sound

/**
 * Starts the context, or starts it again after a call, Siri or sleep. Call it straight from the tap: resume() has to
 * run before the first await. Resolves to true when sound really runs, false when it does not (then a tap is needed).
 */
export async function unlockAudio(ctx) {
  // Not awaited: on an iPhone the promise can stay open for as long as a call lasts, or resolve without any sound.
  // Only a clock that moves is proof.
  const start = () => { ctx.resume().catch(() => {}); };
  const from = ctx.currentTime;
  start();
  let stuck = 0;
  for (const until = performance.now() + 4000; performance.now() < until;) {
    await wait(40);
    if (ctx.state === 'closed') return false;
    if (ctx.state !== 'running') { stuck = 0; continue; }
    if (ctx.currentTime !== from) return true;
    if (++stuck % 15 === 0) { // running on paper only: off and on again is what gets it going
      await Promise.race([ctx.suspend().catch(() => {}), wait(300)]);
      start();
    }
  }
  return false;
}

/**
 * Tells the phone that this page plays music, so the ring switch does not mute it and a locked screen does not stop it.
 * Call it in the tap that starts the sound. With the context it can also do its part on Android; it ends by itself
 * when the context is closed.
 */
export function playThroughSilentSwitch(ctx) {
  if (navigator.audioSession) {
    // 'playback' also stops other apps on this phone, as a music app would.
    try { navigator.audioSession.type = 'playback'; } catch {}
  }
  if (!ctx) return;
  if ('mediaSession' in navigator && window.MediaMetadata) {
    navigator.mediaSession.metadata = new MediaMetadata({ // the words on the locked screen
      title: 'Unison',
      artwork: [{ src: new URL('../../icons/icon-512.png', import.meta.url).href, sizes: '512x512', type: 'image/png' }],
    });
  }
  // Safari shows the context itself on the locked screen; an element would only take its place. A computer needs none.
  if (navigator.audioSession || !touch()) return;
  const silence = new Audio(silentTrack());
  silence.loop = true;
  const play = () => { silence.play().catch(() => {}); };
  // The element stops for a phone call, for another music app, or when somebody presses pause in the notification. The
  // context knows nothing of that, so it follows.
  silence.onpause = () => { if (ctx.state === 'running') ctx.suspend().catch(() => {}); };
  silence.onplay = () => { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); };
  ctx.addEventListener('statechange', () => {
    if (ctx.state === 'running' && silence.paused) play();
    if (ctx.state === 'closed') {
      silence.onpause = null;
      silence.pause();
      URL.revokeObjectURL(silence.src);
      silence.removeAttribute('src');
    }
  });
  play();
}

// Ten seconds of nothing as a WAV file (8 bit, 8 kHz). Chrome shows a notification only for media longer than five.
function silentTrack() {
  const rate = 8000;
  const size = rate * 10;
  const v = new DataView(new ArrayBuffer(44 + size));
  const text = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); v.setUint32(4, 36 + size, true); text(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  text(36, 'data'); v.setUint32(40, size, true);
  new Uint8Array(v.buffer, 44).fill(128); // the middle of 8 bit sound
  return URL.createObjectURL(new Blob([v.buffer], { type: 'audio/wav' }));
}

// ------------------------------------------------------------------------------------------------ the screen

/**
 * Keeps the screen on. The browser takes the lock away whenever the page is hidden, so it is asked for again on every
 * return, and on the next tap when it was refused.
 * `held` is false where nothing can be done: no wake lock at all, or an iPhone app on the home screen before iOS 18.4,
 * which grants the lock and then ignores it (WebKit bug 254545; the old trick with a hidden video ends in the same
 * broken place). There only the phone's own auto-lock setting helps.
 */
export function keepAwake() {
  const ignored = navigator.standalone === true && !('outputLatency' in AudioContext.prototype); // both came with 18.4
  let lock = null;
  let asking = false;
  let over = false;
  async function ask() {
    if (over || lock || asking || document.hidden || !navigator.wakeLock) return;
    asking = true;
    try {
      const got = await navigator.wakeLock.request('screen');
      if (over) got.release().catch(() => {});
      else {
        lock = got;
        got.addEventListener('release', () => { if (lock === got) lock = null; });
      }
    } catch { /* low battery, or no tap yet */ }
    asking = false;
  }
  document.addEventListener('visibilitychange', ask);
  addEventListener('click', ask);
  ask();
  return {
    get held() { return !!lock && !ignored; },
    release() {
      over = true;
      document.removeEventListener('visibilitychange', ask);
      removeEventListener('click', ask);
      lock?.release().catch(() => {});
      lock = null;
    },
  };
}

// ------------------------------------------------------------------------------------------------ coming back

/**
 * Calls fn when this device was away and is back: the page was hidden, the phone locked, the page frozen, the notebook
 * closed. fn gets { awayMs, stoodMs }: how long, and for how much of it performance.now() stood still. Many devices stop
 * that clock while they sleep, and then everything learned about the host's clock is wrong by that much.
 */
export function onReturn(fn) {
  let wall = Date.now();
  let mono = performance.now();
  let hiddenAt = document.hidden ? wall : 0;
  let last = -Infinity;
  let stood = 0;

  // Sleep does not always hide the page (a closed notebook, a tab nobody looks at): there only the two clocks tell.
  function look() {
    const w = Date.now();
    const m = performance.now();
    const gap = w - wall;
    const still = gap - (m - mono);
    wall = w; mono = m;
    if (Math.abs(still) > 1000) stood += still;
    return gap;
  }
  function back(awayMs) {
    // One return arrives as up to three events.
    if (performance.now() - last < 600 && !stood) return;
    last = performance.now();
    const stoodMs = Math.max(0, stood);
    stood = 0;
    fn({ awayMs: Math.max(awayMs, stoodMs), stoodMs });
  }
  function shown() {
    look();
    if (document.hidden) { hiddenAt ||= Date.now(); return; }
    const from = hiddenAt || Date.now();
    hiddenAt = 0;
    back(Date.now() - from);
  }
  const timer = setInterval(() => {
    const gap = look();
    if (stood || (!document.hidden && gap > 8000)) back(gap);
  }, 2000);
  const pageshow = e => { if (e.persisted) shown(); };
  document.addEventListener('visibilitychange', shown);
  document.addEventListener('resume', shown); // Chrome: the page was frozen
  addEventListener('pageshow', pageshow);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', shown);
    document.removeEventListener('resume', shown);
    removeEventListener('pageshow', pageshow);
  };
}

// ------------------------------------------------------------------------------------------------ what is this device

// Samsung tells its order number instead of a name. The two lines people have most can be read from it.
function samsung(model) {
  const s = /^SM-S(9\d)(1|6|8|7)/.exec(model);
  if (s) return `Galaxy S${+s[1] - 68}${{ 1: '', 6: '+', 7: ' Edge', 8: ' Ultra' }[s[2]]}`; // S901 = S22, S921 = S24
  const a = /^SM-A(\d\d)/.exec(model);
  if (a) return `Galaxy A${a[1]}`;
  if (/^SM-(X|T|P)/.test(model)) return 'Galaxy Tab';
  if (/^SM-F/.test(model)) return 'Galaxy Z';
  return /^(SM|GT)-/.test(model) ? 'Galaxy' : '';
}

/** From what a browser says about itself to { kind, name }. Apart from the page, so it can be tested. */
export function describeDevice({ ua = '', uaData = null, model = '', touchPoints = 0, width = 0, height = 0 }) {
  const platform = uaData?.platform || '';
  if (/iPhone|iPod/.test(ua)) return { kind: 'phone', name: 'iPhone' };
  // An iPad pretends to be a Mac. No Mac has a touch screen.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return { kind: 'tablet', name: 'iPad' };
  if (platform === 'Android' || /Android/.test(ua)) {
    const phone = uaData?.mobile ?? /Mobile/.test(ua);
    // Only a model that reads like a name is one: "Pixel 9", "moto g54", but not "CPH2581".
    const name = samsung(model) || (/[a-z]{3}/.test(model) ? model.slice(0, 24) : '');
    return { kind: phone ? 'phone' : 'tablet', name: name || (phone ? 'Android phone' : 'Android tablet') };
  }
  const wide = height ? width / height : 1.6;
  // Apple builds its notebooks 16:10 or a little squarer, everything that stands on a desk 16:9.
  if (platform === 'macOS' || /Macintosh/.test(ua)) return wide < 1.7 ? { kind: 'laptop', name: 'MacBook' } : { kind: 'desktop', name: 'Mac' };
  if (platform === 'Windows' || /Windows/.test(ua)) return { kind: 'laptop', name: 'Windows PC' };
  if (/CrOS|Chrome OS/.test(platform + ua)) return { kind: 'laptop', name: 'Chromebook' };
  return { kind: 'laptop', name: 'Computer' };
}

// Chrome gives the model only when asked, a moment later. Asked while this module loads, so the name is there at once
// for everybody who imports it.
const model = globalThis.navigator?.userAgentData?.mobile === undefined ? '' : await Promise.race([
  navigator.userAgentData.getHighEntropyValues(['model']).then(v => v.model || '', () => ''),
  wait(400).then(() => ''),
]);

const here = () => describeDevice({
  ua: navigator.userAgent, uaData: navigator.userAgentData, model, touchPoints: navigator.maxTouchPoints,
  width: Math.max(screen.width, screen.height), height: Math.min(screen.width, screen.height),
});

/** 'phone' | 'tablet' | 'laptop' | 'desktop' */
export const deviceKind = () => here().kind;

/** "iPhone", "Pixel 9", "MacBook": a first guess the person can change. */
export const suggestName = () => here().name;
