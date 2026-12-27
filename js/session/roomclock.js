// The time of the room, whoever gives it.
//
// The device all are connected to gives the time, the others follow it (js/sync/clock.js). When it goes and another one
// carries on, the time has to go on with it: the new one simply counts on from what it knew last. Player and studio hold on to
// this object and notice nothing.
//
//   new RoomClock()              this device gives the time: its own
//   new RoomClock({ send })      it follows, as Clock does; same interface
//   clock.keep()                 from now on it gives the time, counting on
//   clock.follow({ send })       and back
//   clock.answer(buf, at)        answerPing() in room time
import { now } from '../time.js';
import { Clock, answerPing } from '../sync/clock.js';

const EPOCH = 4, T1 = 16, T2 = 24; // places in a pong, see clock.js

export class RoomClock {
  #clock = null;             // the one that follows, null = this device gives the time
  #told = null;              // whose word counts while a new one is still finding out
  #offset = 0;               // room time minus ours, while this device gives it
  #epoch = null; #turns = 0; #runs = false; #send = null;

  constructor({ send } = {}) { if (send) this.#clock = new Clock({ send: this.#send = send }); }

  get #present() { return this.#told ?? this.#clock; }
  get ready() { return !this.#clock || this.#present.ready; }
  get stats() { return this.#present?.stats ?? { offset: this.#offset, rtt: 0, jitter: 0, skewPpm: 0, errorMs: 0 }; }
  toHost(ms) { return this.#present ? this.#present.toHost(ms) : ms + this.#offset; }
  toLocal(ms) { return this.#present ? this.#present.toLocal(ms) : ms - this.#offset; }

  start() { this.#runs = true; this.#clock?.start(); }
  stop() { this.#runs = false; this.#clock?.stop(); }
  pathChanged() { this.#clock?.pathChanged(); }

  handle(buf, at) {
    if (!this.#clock) return;
    if (buf?.byteLength >= 32) {
      // Another device answers, or a page that was loaded again. What was learned about the crystal of the one before is
      // wrong for this one, so somebody new finds out, and the old word counts until then: it is the same time.
      const epoch = new DataView(buf).getUint32(EPOCH, true);
      if (this.#epoch !== null && epoch !== this.#epoch && this.#clock.ready) this.#renew(this.#clock);
      this.#epoch = epoch;
    }
    this.#clock.handle(buf, at);
    if (this.#told && this.#clock.ready) this.#told = null;
  }

  #renew(told) {
    this.#told = told;
    this.#clock?.stop();
    this.#clock = new Clock({ send: this.#send });
    if (this.#runs) this.#clock.start();
  }

  keep() {
    const t = now();
    this.#offset = this.toHost(t) - t;
    this.#turns++;
    this.stop();
    this.#clock = this.#told = null;
  }

  follow({ send }) {
    const offset = this.#offset;
    this.#send = send;
    this.#epoch = null;
    this.#renew({ ready: true, stats: this.stats, toHost: ms => ms + offset, toLocal: ms => ms - offset });
  }

  answer(buf, at) {
    const pong = answerPing(buf, at);
    if (!pong || !this.#turns) return pong;
    const v = new DataView(pong);
    v.setUint32(EPOCH, v.getUint32(EPOCH, true) + this.#turns, true);
    for (const place of [T1, T2]) v.setFloat64(place, v.getFloat64(place, true) + this.#offset, true);
    return pong;
  }
}
