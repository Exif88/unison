// A plain object that is replaced on change, and people who want to know about it.
export function createStore(initial) {
  let state = initial;
  const subs = new Set();
  return {
    get state() { return state; },
    set(patch) {
      let changed = false;
      for (const k in patch) if (!Object.is(patch[k], state[k])) { changed = true; break; }
      if (!changed) return;
      state = { ...state, ...patch };
      for (const fn of [...subs]) fn(state);
    },
    subscribe(fn) { subs.add(fn); fn(state); return () => subs.delete(fn); },
  };
}

// Storage can be switched off (private windows, strict settings). Then things are simply not remembered.
export const remember = {
  get(key, area = 'local') {
    try { return JSON.parse((area === 'tab' ? sessionStorage : localStorage).getItem('unison.' + key)); } catch { return null; }
  },
  set(key, value, area = 'local') {
    try { (area === 'tab' ? sessionStorage : localStorage).setItem('unison.' + key, JSON.stringify(value)); } catch { /* not remembered */ }
  },
};

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');

// Loudness for the views at any moment: the last reported value, falling gently until the next one comes.
export function createLevels() {
  let last = { rms: 0, peak: 0, low: 0 }, at = 0;
  return {
    put(l) { last = l; at = performance.now(); },
    read() {
      const age = Math.max(0, performance.now() - at - 40);
      const k = Math.exp(-age / 150);
      return { rms: last.rms * k, peak: last.peak * k, low: (last.low || 0) * k };
    },
  };
}
