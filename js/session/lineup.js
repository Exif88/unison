// The microphone lines everybody up while the music plays (js/sync/check.js), on whichever device somebody asks for it. What
// it does to the others goes through the device they are all connected to: `room` below is the way there.
//
//   createLineUp({ store, engine: () => engine, room }) → { start(), cancel(), dismiss() }      state.lineup: see mock.js
//   room.begin() → Promise<[{ id, name, trim }]>    who plays right now. Rejects with code 'busy' when somebody else is at it
//   room.silence(id, isOn), room.trim(id, ms)       room.end(tuned: [ids])
const CLOSE = 5;  // ms. Lined up: from here on nobody hears two of them

export function createLineUp({ store, engine, room }) {
  let abort = null;

  async function start() {
    if (abort) return;
    const mine = abort = new AbortController();
    const show = p => { if (abort === mine) store.set({ lineup: { ...store.state.lineup, ...p } }); };
    const { audioSession } = navigator, before = audioSession?.type;
    let tuned = [], isBegun = false;
    store.set({ lineup: { step: 'listening', done: 0, total: 0, spreadMs: null, beforeMs: null, why: '' } });
    try {
      const { ctx, player, now } = engine();
      const [{ lineUpByEar }, devices] = await Promise.all([import('../sync/check.js'), room.begin().then(list => { isBegun = true; return list; })]);
      // An iPhone that plays like a music app does not open its microphone.
      if (audioSession) audioSession.type = 'play-and-record';
      let checks = false;
      const r = await lineUpByEar({
        ctx, now, reference: player.reference, signal: mine.signal,
        devices: devices.map(({ id, name, trim }) => ({ id, name, trim, mute: is => room.silence(id, is), setTrim: ms => room.trim(id, ms) })),
        onprogress({ step, done, total }) {
          checks ||= step === 'checking';
          show({ step: checks ? 'checking' : step === 'thinking' ? 'moving' : 'listening', done, total });
        },
      });
      const { spreadMs, beforeMs, why } = r;
      if (spreadMs !== null && spreadMs < CLOSE && why !== 'worse') {
        tuned = r.parts.filter(p => p.heard && p.confidence === 1).map(p => p.id);
      }
      show({ step: spreadMs === null ? 'failed' : 'done', spreadMs, beforeMs, why });
    } catch (e) {
      if (!mine.signal.aborted) show({ step: 'failed', why: e.code || e.message });
    } finally {
      if (audioSession) audioSession.type = before;
      if (isBegun) room.end(tuned);
      if (abort === mine) abort = null;
    }
  }

  return {
    start,
    cancel() { abort?.abort(); abort = null; store.set({ lineup: null }); },
    dismiss() { store.set({ lineup: null }); },
  };
}
