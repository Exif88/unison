// The sound of one device, the same in both sessions: it plays the room's stream, and it can put something on itself.
import { now } from '../time.js';
import { Listener } from '../audio/listener.js';
import { createMixNode } from '../audio/mix.js';
import { Player } from '../audio/player.js';
import { Studio } from './studio.js';

// Chrome lets go of the sound card after 30 seconds of zeros and fetches it back with the first sound. Until the card runs
// again (20 ms here, seconds with some Bluetooth speakers) the context stands still, and all its times are wrong for a
// moment: the stream started twice, and what was captured meanwhile came too late for everybody. This is no zero, and far
// below what any sound card can put out.
const NOT_NOTHING = 1e-9;

// What this device can put on. stage: play a link in a window of its own and share that tab. Only a browser that can keep a
// shared tab silent does that, and only a computer has windows.
export function abilities(kind) {
  const media = navigator.mediaDevices, supported = media?.getSupportedConstraints?.() || {};
  const tab = !!media?.getDisplayMedia, tabMute = !!supported.suppressLocalAudioPlayback;
  return { tab, tabMute, mic: !!media?.getUserMedia, stage: tab && tabMute && (kind === 'laptop' || kind === 'desktop') };
}

export async function buildEngine({ ctx, clock, high }) {
  const mixNode = createMixNode(ctx);
  const player = new Player({ ctx, clock, mixNode });
  await player.init();
  const awake = new ConstantSourceNode(ctx, { offset: NOT_NOTHING });
  awake.connect(ctx.destination);
  awake.start();
  const studio = new Studio({ ctx, toRoom: ms => clock.toHost(ms), high });
  let ear = null, isMuted = false, isSilenced = false, next = null;
  const volume = () => { player.muted = isMuted || isSilenced; };

  const engine = {
    ctx, clock, player, mixNode, studio,
    now: () => clock.toHost(now()),                 // room time
    delayNow: () => player.delay,
    get source() { return studio.source; },
    get encoder() { return studio.encoder; },
    // What the room hears: on the device that plays straight from the source, elsewhere as it is due in the player. Muted
    // or not, the page shows that there is sound.
    get listener() {
      if (studio.listener) return studio.listener;
      if (!ear) { ear = new Listener(ctx); ear.delay = 0; ear.setInput(player.reference); }
      return ear;
    },
    set delay(ms) { next = null; player.delay = studio.delay = ms; },
    // At one moment for the whole room. The word gets to the others sooner or later, and until then they would be an echo.
    delayFrom(ms, at) {
      if (at > engine.now() && clock.ready) next = { ms, at }; else engine.delay = ms;
    },
    // Called with every report of the player, about 30 times a second: timers of a hidden page are too slow.
    tick() { if (next && engine.now() >= next.at) engine.delay = next.ms; },
    set muted(is) { isMuted = is; volume(); },        // what the person wants
    set silenced(is) { isSilenced = is; volume(); },  // for a moment, while a microphone listens to the others
    get level() { return engine.listener.levels(); },
    close() {
      studio.close();
      player.stop();
      ctx.close().catch(() => {});
    },
  };
  return engine;
}
