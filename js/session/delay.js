// How late everybody plays. One number for the whole room, so the slowest device decides.
import { DELAY } from '../config.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// What each device needs is measured by its player, its trim included: a device that has to play earlier than the others
// (a Bluetooth speaker) needs that much more in hand.
export function roomNeed(devices) {
  let need = 0;
  for (const d of devices) {
    if (d.state === 'away' || d.state === 'waiting' || d.state === 'joining' || !(d.needMs > 0)) continue;
    need = Math.max(need, d.needMs);
  }
  return need;
}

// What the room will need when `id` plays. Its sound goes up to the device in the middle (self) and from there to everybody
// else, so the measured needs of today, with somebody else playing, say little. The ways are known: half of a round trip, and
// half of what it varies by.
const HERE_MS = 30;    // capturing, coding, a page that is busy: what is needed without any way at all
export function needWhen(id, devices) {
  const there = devices.filter(d => d.state !== 'away' && d.state !== 'waiting');
  const way = d => (d.self ? 0 : (d.rtt + d.jitter) / 2 + (d.path === 'relay' ? 10 : 0)); // the relay gets two packets at once
  const from = there.find(d => d.id === id), rest = there.filter(d => d.id !== id);
  return HERE_MS + (from ? way(from) : 0) + Math.max(0, ...rest.map(d => way(d) + d.outLatencyMs + Math.max(0, -d.trim)));
}

// The delay we would like for a mode.
export function wantedDelay(mode, need, manual) {
  if (mode === 'manual') return clamp(manual, DELAY.min, DELAY.max);
  if (mode === 'film') return clamp(need + 8, 60, DELAY.max);    // tight: a rare dropout is better than late lips
  if (mode === 'music') return clamp(Math.max(DELAY.music, need * 1.5 + 60), DELAY.min, DELAY.max);
  return clamp(need * 1.25 + 45, 110, DELAY.max);
}

// Every change is a small jump in the music, so: up at once when somebody cannot keep up, down only when it is clearly
// worth it and has been for a while.
export class DelayKeeper {
  constructor() { this.mode = 'auto'; this.manual = DELAY.music; this.ms = DELAY.music; this.lowerSince = 0; }

  set(mode, manual) {
    this.mode = mode;
    if (manual != null) this.manual = manual;
    this.lowerSince = 0;
    this.fresh = true;
  }

  // The delay to begin with when somebody with this need starts to play. Never less than now: the way down has its own rules.
  startWith(need) {
    return this.mode === 'manual' ? this.ms : Math.max(this.ms, Math.round(wantedDelay(this.mode, need, this.manual)));
  }
  begin(ms) { this.ms = ms; this.lowerSince = 0; }

  update(need, nowMs) {
    if (!(need > 0) && this.mode !== 'manual' && this.mode !== 'music') return this.ms;
    const want = Math.round(wantedDelay(this.mode, need, this.manual));
    const up = want - this.ms;
    if (this.fresh || this.mode === 'manual') { this.fresh = false; this.ms = want; return this.ms; }
    if (up > 12) { this.ms = want; this.lowerSince = 0; }
    else if (up < -30) {
      this.lowerSince ||= nowMs;
      if (nowMs - this.lowerSince > 15_000) { this.ms = want; this.lowerSince = 0; }
    } else this.lowerSince = 0;
    return this.ms;
  }
}
