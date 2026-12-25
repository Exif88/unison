// For pictures of the host page: shot.py … --step "js:import('./dev/lab/strip-states.js').then(m => m.original())"
const u = () => window.unison;
const self = p => u().mockSet({ devices: u().state.devices.map(d => d.self ? { ...d, ...p } : d) });
const computer = { kind: 'tab', title: 'This computer', surface: 'monitor', localMuted: false, hasVideo: true, controls: null };

// The whole computer is shared: it plays the original, our copy is off here.
export function original() { u().mockSet({ source: computer }); self({ muted: true, original: true }); }
export function silent() { original(); u().mockSet({ phase: 'paused', devices: u().state.devices.map(d => ({ ...d, level: 0 })) }); }
