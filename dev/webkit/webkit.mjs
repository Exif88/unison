// Real WebKit from a test, used like the pages of lab.mjs. Hidden and always muted (see webview.m).
//
//   const w = await webkit();
//   const page = await w.newPage({ width: 390, height: 844, gesture: true });   // gesture: sound needs a tap first
//   await page.goto(url); await page.evaluate('1 + 1'); await page.evaluate((a, b) => a + b, 1, 2);
//   await page.waitForFunction("unison.state.inSync", { timeout: 30_000, polling: 50 });
//   await page.click('button'); await page.shot('dev/out/x.png'); page.log; await w.close();
//
// One thing a muted page does that no phone does: a media element (<audio>) gives Web Audio nothing any more after 4.5 s,
// while it plays on. Not muted, it does. Contexts, worklets and AudioDecoder do not mind. So listen to elements early.
//
// Built on first use with the Mac's own clang; the program lands in dev/out/webkit/.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SOURCE = fileURLToPath(new URL('./webview.m', import.meta.url));
const FOLDER = fileURLToPath(new URL('../out/webkit/', import.meta.url));
const PROGRAM = FOLDER + 'webview';
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function build() {
  const age = f => { try { return statSync(f).mtimeMs; } catch { return 0; } };
  if (age(PROGRAM) > age(SOURCE)) return PROGRAM;
  mkdirSync(FOLDER, { recursive: true });
  execFileSync('clang', ['-O1', '-fobjc-arc', '-Wno-deprecated-declarations', '-framework', 'Cocoa', '-framework', 'WebKit', '-o', PROGRAM, SOURCE], { stdio: 'inherit' });
  return PROGRAM;
}

export async function webkit({ quiet = false, proof = false } = {}) {
  const child = spawn(build(), proof ? ['--proof'] : [], { stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map();
  const pages = new Map();
  let count = 0, version = '';
  const ready = Promise.withResolvers();
  const gone = why => { for (const w of waiting.values()) w.reject(new Error(why)); waiting.clear(); ready.reject(new Error(why)); };
  ready.promise.catch(() => {});
  child.on('exit', code => gone('the WebKit program ended (' + code + ')'));

  createInterface({ input: child.stdout }).on('line', line => {
    const m = JSON.parse(line);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if ('error' in m) w?.reject(new Error(m.error)); else w?.resolve(m.value);
    } else if (m.event === 'ready') { version = m.webkit; ready.resolve(); }
    else if (m.event === 'fatal') gone(m.text);
    else {
      const entry = { at: Date.now(), type: m.event === 'crash' ? 'crash' : m.type, text: m.text || 'the page crashed' };
      pages.get(m.page)?.log.push(entry);
      if (!quiet) console.log(`[${m.page} ${entry.type}] ${entry.text}`);
    }
  });
  const ask = (cmd, page, more = {}) => new Promise((resolve, reject) => {
    const id = ++count;
    waiting.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, cmd, page, ...more }) + '\n');
  });
  await ready.promise;

  // Like puppeteer: a string is an expression, a function gets its arguments. The answer travels as JSON.
  const bodyOf = (what, args) => {
    const expr = typeof what === 'function' ? `(${what})(${args.map(a => JSON.stringify(a) ?? 'undefined').join(',')})` : `(${what}\n)`;
    return `const v = await ${expr}; return v === undefined ? null : JSON.stringify(v);`;
  };

  return {
    version, pid: child.pid,
    async newPage({ name = 'webkit' + (pages.size + 1), width, height, gesture = false, agent } = {}) {
      const page = {
        name, log: [],
        goto: url => ask('goto', name, { url }),
        reload: () => ask('reload', name),
        before: (fn, ...args) => ask('before', name, { js: typeof fn === 'function' ? `(${fn})(${args.map(a => JSON.stringify(a)).join(',')})` : fn }),
        async evaluate(what, ...args) { const v = await ask('eval', name, { js: bodyOf(what, args) }); return v == null ? undefined : JSON.parse(v); },
        async waitForFunction(what, { timeout = 30_000, polling = 100 } = {}) {
          for (const until = Date.now() + timeout; ;) {
            if (await page.evaluate(typeof what === 'function' ? what : `!!(${what})`).catch(() => false)) return;
            if (Date.now() > until) throw new Error('waited in vain for ' + what);
            await sleep(polling);
          }
        },
        // Careful with gesture. WebKit counts every evaluate() as a tap: to test the lock itself, send nothing before this.
        // And an evaluate() within the first moments after a tap keeps the sound from starting (6 of 6 times, 0 of 6 when
        // the first one came 300 ms later): that is this tool, not the page.
        tapAt: (x, y) => ask('click', name, { x, y }),
        // The middle of the element, as a finger would hit it.
        async click(text) {
          const at = await page.evaluate(want => {
            const seen = [...document.querySelectorAll('button, a, [role=button]')].filter(e => e.offsetParent);
            const e = seen.find(e => e.textContent.replace(/\s+/g, ' ').includes(want));
            if (!e) throw new Error(`No button "${want}". There are: ` + seen.map(e => e.textContent.trim()).join(' | '));
            const r = e.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
          }, text);
          return ask('click', name, at);
        },
        shot: path => ask('shot', name, { path }),
        state: () => ask('state', name),
        mute: () => ask('mute', name),
        unmute: () => ask('unmute', name),
        async close() { await ask('close', name); pages.delete(name); },
      };
      pages.set(name, page);
      await ask('open', name, { width, height, gesture, agent });
      return page;
    },
    async close() {
      if (child.exitCode !== null) return;
      const end = new Promise(r => child.once('exit', r));
      child.stdin.end();
      await Promise.race([end, sleep(3000).then(() => child.kill())]);
    },
  };
}
