// Opens the page on a weak connection, and never holds an update back: the network is asked first, every time, and the
// copy kept here only steps in when it does not answer. Installed or not makes no difference.
//
// One rule matters more than speed: a page must not be half new and half old. So the page itself decides where its
// modules come from. If it had to come from the copy, everything it loads does too.

const CACHE = 'unison';
const PATIENCE = 4000; // ms for the page itself; after that the copy opens and the next visit gets the update
const HOME = new URL('./', self.registration.scope).href;
const fromCopy = new Set(); // ids of pages that were opened from the copy

self.addEventListener('install', event => {
  self.skipWaiting(); // there is nothing old to protect: this file only decides where files come from
  event.waitUntil(copyEverything());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  // Only our own files. Relays, other sites and pieces of a film (Range) are none of our business.
  if (request.method !== 'GET' || url.origin !== location.origin || !url.href.startsWith(HOME)) return;
  if (request.headers.has('range')) return;
  event.respondWith(request.mode === 'navigate' ? openPage(event, url) : getFile(event));
});

// index.html, "./" and "./?something" are all the same page.
const keyOf = url => {
  const plain = url.origin + url.pathname;
  return plain === HOME + 'index.html' ? HOME : plain;
};

async function openPage(event, url) {
  const key = keyOf(url);
  const cache = await caches.open(CACHE);
  const fresh = ask(event.request).then(answer => { keep(event, cache, key, answer); return answer; });
  const copy = await cache.match(key);
  if (!copy) return fresh;
  const late = new Promise(done => setTimeout(done, PATIENCE, null));
  const answer = await Promise.race([fresh.catch(() => null), late]);
  if (answer && answer.status < 500) return answer;
  event.waitUntil(fresh.catch(() => {}));
  fromCopy.add(event.resultingClientId);
  return copy;
}

async function getFile(event) {
  const key = keyOf(new URL(event.request.url));
  const cache = await caches.open(CACHE);
  if (fromCopy.has(event.clientId)) {
    const copy = await cache.match(key);
    if (copy) return copy;
  }
  try {
    const answer = await ask(event.request);
    keep(event, cache, key, answer);
    return answer;
  } catch (error) {
    const copy = await cache.match(key);
    if (copy) return copy;
    throw error;
  }
}

// 'no-cache' = ask the server whether the browser's own copy is still right. Without it GitHub Pages' ten minutes of
// "max-age" would hold back an update. Unchanged files cost a few bytes.
const ask = request => fetch(request, { cache: 'no-cache' });

function keep(event, cache, key, answer) {
  if (!answer.ok || answer.type !== 'basic') return;
  event.waitUntil(cache.put(key, answer.clone()).catch(() => {})); // a full disk is no reason to fail
}

// The page is already loaded when this worker arrives, so on the first visit nothing would be kept. It follows the page
// from index.html through every import, stylesheet and font instead of keeping a list that somebody forgets to update.
async function copyEverything() {
  const cache = await caches.open(CACHE);
  const seen = new Set();
  const visit = async href => {
    const url = new URL(href);
    if (seen.has(url.href) || !url.href.startsWith(HOME)) return;
    seen.add(url.href);
    const answer = await fetch(url.href, { cache: 'no-cache' }).catch(() => null);
    if (!answer?.ok) return;
    await cache.put(keyOf(url), answer.clone());
    const type = answer.headers.get('content-type') || '';
    if (!/html|css|javascript|manifest/.test(type)) return;
    const text = await answer.text();
    const found = [];
    for (const pattern of [
      /(?:href|src)="(\.[^"#?]+)"/g,                         // index.html
      /(?:from|import)\s*\(?\s*'(\.[^']+)'/g,                // modules
      /new URL\(\s*'(\.[^']+)'\s*,\s*import\.meta\.url/g,    // worklets
      /url\(\s*['"]?(\.[^'")]+)/g,                           // styles
      /"src":\s*"(\.[^"]+)"/g,                               // the manifest
    ]) for (const [, path] of text.matchAll(pattern)) found.push(new URL(path, url).href);
    await Promise.all(found.map(visit));
  };
  await visit(HOME);
}
