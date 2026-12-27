// Which page is this? A room code in the address makes a satellite, anything else starts at home.
import { cleanCode, isCode } from './config.js';

const root = document.getElementById('app');
const params = new URLSearchParams(location.search);
const mock = params.has('mock');
let view = null;
let session = null;

// Leaves the page that is open: its view, and with it the connections and the sound.
function clear() {
  view?.destroy?.();
  session?.destroy?.();
  view = session = null;
  root.replaceChildren();
}

async function openHost() {
  const { mountHost } = await import('./ui/host-view.js');
  const { createHostSession } = mock ? {} : await import('./session/host.js');
  clear();
  session = mock
    ? (await import('./session/mock.js')).mockHostSession({ devices: +(params.get('devices') || 5), live: !params.has('idle') })
    : createHostSession();
  // Somebody else carried on with this room while this page was away. It joins them like everybody else.
  session.onmoved = async code => {
    history.replaceState(null, '', location.pathname + location.search + '#' + code);
    await openSat(code);
    if (navigator.userActivation?.hasBeenActive) session.attach(); // otherwise the browser wants a tap first
  };
  document.body.dataset.view = 'host';
  view = mountHost(root, session, { goHome });
  if (mock || params.has('lab')) window.unison = session;
}

async function openSat(room) {
  const { mountSat } = await import('./ui/sat-view.js');
  const make = mock
    ? (await import('./session/mock.js')).mockSatSession
    : (await import('./session/sat.js')).createSatSession;
  clear();
  session = make({ room, phase: params.get('phase') || 'ready' });
  document.body.dataset.view = 'sat';
  view = mountSat(root, session, { goHome });
  if (mock || params.has('lab')) window.unison = session;
}

async function openHome() {
  const { mountHome } = await import('./ui/home-view.js');
  clear();
  document.body.dataset.view = 'home';
  view = mountHome(root, {
    // Both are called from a click, which is what later allows sound and tab capture.
    host: () => openHost(),
    join: code => { location.hash = cleanCode(code); },
  });
}

function goHome() {
  if (location.hash) history.pushState(null, '', location.pathname + location.search);
  openHome();
}

function route() {
  const code = cleanCode(location.hash.slice(1));
  if (isCode(code)) openSat(code);
  else if (params.has('host') || (mock && !params.has('home'))) openHost();
  else openHome();
}

addEventListener('hashchange', route);
route();

if ('serviceWorker' in navigator && !mock && !params.has('lab') && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
