// For pictures of the host page: shot.py … --step "js:import('./dev/lab/strip-states.js').then(m => m.original())"
const u = () => window.unison;
const each = fn => u().mockSet({ devices: u().state.devices.map(fn) });
const self = p => each(d => d.self ? { ...d, ...p } : d);
const computer = { kind: 'tab', title: 'This computer', surface: 'monitor', localMuted: false, hasVideo: true, controls: null };
const press = words => [...document.querySelectorAll('.hv button')].find(b => b.checkVisibility() && b.textContent.includes(words)).click();
const check = (...ms) => u().mockSet({ check: { step: 'done', spreadMs: Math.max(...ms), parts: ms.map((v, i) => ({ ms: v, level: 1 - .22 * i })), message: '' } });

// The whole computer is shared: it plays the original, our copy is off here.
export function original() { u().mockSet({ source: computer }); self({ muted: true, original: true }); }
export function silent() { original(); u().mockSet({ phase: 'paused', devices: u().state.devices.map(d => ({ ...d, level: 0 })) }); }
export function hushed() { original(); setTimeout(press, 200, 'It is at zero'); }

// A Mac with the helper: every app is held back, this Mac plays along. And the same click without it.
export const helper = () => u().chooseSource('tab', { surface: 'monitor', helper: true });
export function missing() {
  u().stopSource();
  u().chooseSource = async () => u().mockSet({ error: { code: 'helper-missing', message: '' } });
  setTimeout(() => document.querySelector('[data-pick=computer]').click(), 200);
}

// The three stages of a device, for all of them at once.
export const getting = () => each(d => d.self ? d : { ...d, state: 'syncing', level: 0 });
export const untuned = () => each(d => ({ ...d, state: 'ok', level: .2, tuned: false }));
export const tuned = () => each(d => ({ ...d, state: 'ok', level: .2, tuned: true }));

// What the microphone says while the music plays.
export const listening = () => { untuned(); u().mockSet({ check: { step: 'listening', spreadMs: 0, parts: [], message: '' } }); };
export const together = () => { tuned(); check(0, 2, 6); };
export const apart = () => { tuned(); check(0, 9, 28); };
export const echo = () => { original(); check(0, 352); };
export const unheard = () => { tuned(); u().mockSet({ check: { step: 'failed', spreadMs: 0, parts: [], message: 'too-quiet' } }); };
