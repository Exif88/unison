// For pictures of the room's page: shot.py … --step "js:import('./dev/lab/strip-states.js').then(m => m.untuned())"
const u = () => window.unison;
const each = fn => u().mockSet({ devices: u().state.devices.map(fn) });

// The three stages of a device, for all of them at once.
export const getting = () => each(d => d.self ? d : { ...d, state: 'syncing', level: 0 });
export const untuned = () => each(d => ({ ...d, state: 'ok', level: .2, tuned: false }));
export const tuned = () => each(d => ({ ...d, state: 'ok', level: .2, tuned: true }));

// Lining up while the music plays.
const lineup = p => u().mockSet({ lineup: { done: 0, total: 15_000, spreadMs: null, beforeMs: null, why: '', ...p } });
export const listening = () => { untuned(); lineup({ step: 'listening', done: 6000 }); };
export const together = () => { tuned(); lineup({ step: 'done', spreadMs: .4, beforeMs: 38.2 }); };
export const still = () => { tuned(); lineup({ step: 'done', spreadMs: .4, beforeMs: .4 }); };
export const apart = () => { untuned(); lineup({ step: 'done', spreadMs: 62, beforeMs: 62, why: 'unheard' }); };
export const failed = () => { untuned(); lineup({ step: 'failed', why: 'repeats' }); };
export const paused = () => { untuned(); u().mockSet({ phase: 'paused', devices: u().state.devices.map(d => ({ ...d, level: 0 })) }); };
