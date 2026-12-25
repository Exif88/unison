// Runs things in a real, hidden, muted Chrome.
//
//   node dev/lab.mjs dev/lab/player.html          opens the page, prints its console, waits for window.done
//
// The page sets `window.done = { ok: true, ... }` when it is finished; the result is printed, exit code 1 if !ok.
// From a test:  import { lab } from '../lab.mjs';  const { page, url, close } = await lab({ args: [] });
//
// At most three run at once on this Mac (the rest wait their turn), at low priority, and always muted: the sound still
// goes through the whole audio path at real speed, it just never reaches a speaker.
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir, setPriority } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { serve } from './serve.mjs';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SLOTS = 3;
const LOCKS = join(tmpdir(), 'unison-lab');

async function takeSlot() {
  await mkdir(LOCKS, { recursive: true });
  for (;;) {
    for (let i = 0; i < SLOTS; i++) {
      const dir = join(LOCKS, 'slot-' + i);
      try {
        await mkdir(dir);
        return () => rm(dir, { recursive: true, force: true });
      } catch {
        // A run that died without cleaning up: its slot is free again after four minutes.
        const s = await stat(dir).catch(() => null);
        if (s && Date.now() - s.mtimeMs > 240_000) await rm(dir, { recursive: true, force: true });
      }
    }
    await new Promise(r => setTimeout(r, 500 + Math.random() * 500));
  }
}

// capture: for tests that capture a tab with its sound. The two usual flags make that impossible: the fake permission
// window hands out a synthetic screen, and --mute-audio silences a tab before the capture gets its copy. Instead every
// sound goes to a fake device, so no speaker is opened either way. Then name the tab to capture in args:
// --auto-select-tab-capture-source-by-title=<title>
export async function lab({ args = [], headless = true, quiet = false, capture = false } = {}) {
  const freeSlot = await takeSlot();
  const server = await serve(0);
  const profile = await mkdtemp(join(tmpdir(), 'unison-chrome-'));
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless, userDataDir: profile,
    ignoreDefaultArgs: capture ? ['--mute-audio'] : false, // puppeteer adds it to every hidden start
    args: [
      ...(capture ? ['--disable-audio-output'] : ['--mute-audio', '--use-fake-ui-for-media-stream']),
      '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check',
      '--use-fake-device-for-media-stream',
      '--disable-features=WebRtcHideLocalIpsWithMdns,LocalNetworkAccessChecks', ...args,
    ],
  });
  try { setPriority(browser.process().pid, 5); } catch {}
  const watch = page => {
    page.on('console', m => { if (!quiet) console.log(`[${m.type()}] ${m.text()}`); });
    page.on('pageerror', e => console.log('[page error]', e.message));
    return page;
  };
  const page = watch((await browser.pages())[0] || await browser.newPage());
  return {
    browser, page, url: server.url, watch,
    async newPage() { return watch(await browser.newPage()); },
    async close() {
      await browser.close().catch(() => {});
      server.close();
      await rm(profile, { recursive: true, force: true }).catch(() => {});
      await freeSlot();
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [path, ...rest] = process.argv.slice(2);
  const seconds = +(rest.find(a => a.startsWith('--max='))?.slice(6) || 60);
  const l = await lab({
    capture: rest.includes('--capture'),
    args: rest.filter(a => a.startsWith('--') && a !== '--capture' && !a.startsWith('--max=')),
  });
  let result;
  try {
    await l.page.goto(`${l.url}/${path}`);
    await l.page.waitForFunction('window.done', { timeout: seconds * 1000, polling: 200 });
    result = await l.page.evaluate('window.done');
  } catch (e) { result = { ok: false, error: e.message }; }
  await l.close();
  console.log(JSON.stringify(result, null, 2));
  process.exit(result?.ok ? 0 : 1);
}
