// The player window ("stage"), seen from the page that opens it. There is one per page.
//
//   stage.state            'closed' | 'opening' | 'open'. Stays 'opening' while the browser asks, and when something has to be
//                          put right; the window itself then shows what, with one button
//   stage.problem          null | 'denied' (Cancel was pressed) | 'no-audio' (the sound switch was off) | 'stopped' ("Stop
//                          sharing") | 'click' | 'unsupported'
//   stage.onstate = (state, problem) => {}
//   await stage.open()     from a click. Opens the window, or asks again in the one that is there. Resolves when it is open,
//                          also when that took a second try in the window. Rejects with a code:
//                          'stage-blocked'  the browser opened no window: this was not called from a click
//                          'stage-closed'   the window was closed; `problem` on the error says what was wrong before
//   stage.resume()         after a reload of this page: takes the window that is still there. No question, no click
//   stage.close()
//
//   await createStageSource({ ctx, link, onended })     createSource('stage', …). link: any text parseLink() understands, or
//                          none, then it is whatever plays there already. Further codes: 'link-refused' (its owner allows
//                          it only on the service's own page), 'link-gone', 'link-short', 'link-failed', 'not-for-stage'
import { parseLink } from './link.js';
import { fail } from './about.js';

const HERE = 'unison-stage'; // the same word in window.js
const SIZE = { width: 900, height: 620 };
const PROBLEMS = new Set(['denied', 'no-audio', 'stopped', 'click', 'unsupported']);

class Stage {
  state = 'closed'; problem = null; onstate = null;
  #win = null; #api = null; #waiting = []; #watch = 0; #user = null; #listens = false;

  // Only where there can be a window: most devices load this file and never need it.
  #listen() {
    if (this.#listens) return;
    this.#listens = true;
    addEventListener('message', e => { if (e.data === HERE && e.origin === location.origin) this.#take(e.source); });
    addEventListener('pagehide', () => { try { this.#api?.left(); } catch {} });
  }

  open() {
    this.#listen();
    if (this.#win && !this.#win.closed) {
      if (this.state !== 'open') {
        this.#win.focus();
        this.#api?.ask();
      }
    } else {
      const { width, height } = SIZE;
      // In the corner, so that the page with the code for the others stays in sight.
      const left = screen.availLeft + screen.availWidth - width - 24, top = screen.availTop + screen.availHeight - height - 60;
      const win = window.open(new URL('../../stage.html', import.meta.url), HERE, `popup,width=${width},height=${height},left=${left},top=${top}`);
      if (!win) return Promise.reject(fail('stage-blocked', 'The browser did not open the player window.'));
      this.#watchOver(win);
      this.#set('opening');
    }
    if (this.state === 'open') return Promise.resolve();
    return new Promise((ok, no) => this.#waiting.push({ ok, no }));
  }

  resume() {
    this.#listen();
    const channel = new BroadcastChannel(HERE);
    channel.postMessage(null);
    channel.close();
  }

  close() { this.#win?.close(); this.#gone(); }

  // Whoever plays through the window. Only one at a time: the next one takes it over.
  async use(user, link) {
    const before = this.#user;
    this.#user = user;
    try {
      // A window that is closed while it loads answers no more.
      if (link) await Promise.race([this.#api.load(link), new Promise((_, no) => { user.lost = no; })]);
    } catch (e) {
      if (this.#user === user) this.#user = before; // the window went back to it, too
      throw e;
    }
    if (this.#user !== user) throw fail('replaced', 'Something else was put on.');
    return this.#api;
  }
  leave(user) {
    if (this.#user !== user) return; // somebody else plays there by now
    this.#user = null;
    this.#api?.clear();
  }

  #take(win) {
    const api = win?.unisonStage;
    if (!api) return;
    if (win !== this.#win) this.#watchOver(win);
    this.#api = api;
    api.onchange = () => { if (api === this.#api) this.#changed(); };
    this.#changed();
  }

  #changed() {
    const { phase } = this.#api;
    if (phase === 'gone') { this.#gone(); return; }
    if (phase === 'ready') this.#set('open'); else this.#set('opening', PROBLEMS.has(phase) ? phase : null);
    if (phase === 'ready') { for (const w of this.#waiting.splice(0)) w.ok(); this.#user?.onchange(); } else this.#end();
  }

  #gone() {
    if (this.state === 'closed') return;
    const { problem } = this;
    clearInterval(this.#watch);
    this.#win = this.#api = null;
    this.#set('closed');
    for (const w of this.#waiting.splice(0)) w.no(fail('stage-closed', 'The player window was closed.', { problem }));
    this.#end();
  }

  #end() {
    const user = this.#user;
    this.#user = null;
    user?.lost?.(fail('stage-closed', 'The player window was closed.'));
    user?.onended();
  }

  // A window that is closed says so itself. One that crashed does not.
  #watchOver(win) {
    this.#win = win;
    clearInterval(this.#watch);
    this.#watch = setInterval(() => { if (win.closed) this.#gone(); }, 1000);
  }

  #set(state, problem = null) {
    if (state === this.state && problem === this.problem) return;
    Object.assign(this, { state, problem });
    this.onstate?.(state, problem);
  }
}

export const stage = new Stage();

export async function createStageSource({ ctx, link, onended = () => {} }) {
  const wanted = link ? parseLink(link.url || link) : null;
  if (link && wanted?.needs !== 'stage') throw fail('not-for-stage', 'No player window can play this link.');
  await stage.open(); // before anything else is waited for: it needs the click

  let source = null;
  const user = { onchange: () => source?.oncontrols?.(), onended: () => { if (source) onended(); } };
  const api = await stage.use(user, wanted);
  const node = ctx.createMediaStreamSource(new MediaStream([api.audio]));
  const controls = {
    play() { api.play(); }, pause() { api.pause(); }, seek(ms) { api.seek(ms); }, next() { api.next(); }, prev() { api.prev(); },
    get paused() { return api.now.paused; },
    get ended() { return api.now.ended; },
    get position() { return api.position; },
    get duration() { return api.now.duration; },
    get title() { return api.now.title; },
    get artist() { return api.now.artist; },
    get picture() { return api.now.picture; },
    get index() { return api.now.index; },
    get count() { return api.now.count; },
    get preview() { return api.now.preview; },   // the service gives only a part of the song
    get blocked() { return api.now.blocked; },   // it waits for a click in the player window
  };
  source = {
    kind: 'stage', node, controls, oncontrols: null, media: null, file: null,
    surface: 'browser', localMuted: true,
    get title() { return api.now.title || wanted?.name || 'Player window'; },
    get link() { return api.now.link?.url || null; },
    get videoTrack() { return api.hasPicture ? api.video : null; },
    get hasVideo() { return api.hasPicture; },
    stop() { node.disconnect(); stage.leave(user); },
  };
  return source;
}
