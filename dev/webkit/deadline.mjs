// No run outlives its purpose. On 25 December the Mac fell asleep in the middle of one and two of them hung on for two
// days, each waiting for an answer from a page that had none left to give.
//
//   endBy(10, () => relay.kill());     ends this process after ten minutes at the latest, whatever it is waiting for
//
// Goes by the wall clock, because timers sleep along with the Mac. And a Mac that slept ends the run at once: sound,
// clocks and connections have all been cut in the middle, and numbers from that are worth nothing.
const LOOK = 1000, SLEPT = 20_000;

export function endBy(minutes, tidy = () => {}) {
  const end = Date.now() + minutes * 60_000;
  let last = Date.now();
  process.on('exit', () => { try { tidy(); } catch {} });
  // Chrome and the WebKit program end by themselves when this process does.
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(1));
  const stop = why => { console.log('FAILED: ' + why); process.exit(1); };
  setInterval(() => {
    const now = Date.now(), gap = now - last;
    last = now;
    if (gap > SLEPT) stop(`the Mac slept or stood still for ${Math.round(gap / 1000)} s, this run is void`);
    if (now > end) stop(`not done after ${minutes} minutes`);
  }, LOOK).unref();
}
