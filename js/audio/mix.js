// What each device plays of a stereo sound, and the audio nodes that do it.
//
//   mixFor(role, { roles })      what a device with this role plays. `roles` = those of all devices that can be heard
//                                right now, one entry per device, itself included: audibleRoles(devices). With it, sound
//                                whose device is missing moves to the others, and devices with the same role share its
//                                level. Without it: a complete room.
//   roleForPosition({ x, y })    listener at 0,0, screen at y = -1
//   roleName(role, { roles })    the same decision in plain words: 'Left', 'Middle', 'Back left' …
//   createMixNode(ctx)           { input, output, set(mix, { rampMs }) }
//
// Surround out of stereo, the way passive matrix decoders do it: voices sit in what both channels share (L+R), room and
// ambience in what they don't (L−R).

// The areas of the room in degrees clockwise from straight ahead. The room map draws the same ones. A device right beside
// you still belongs to the front; the back begins a little behind your ears.
export const ZONES = [
  { role: 'center', from: -20, to: 20 },
  { role: 'right', from: 20, to: 100 },
  { role: 'rear-right', from: 100, to: 180 },
  { role: 'rear-left', from: 180, to: 260 },
  { role: 'left', from: 260, to: 340 },
];
const PLACES = ZONES.map(z => z.role);
const FRONT = ['left', 'right', 'center'];
const BACK = ['rear-left', 'rear-right'];

const NAMES = {
  all: 'Everything', front: 'Front', left: 'Left', right: 'Right', center: 'Middle', 'center+left': 'Middle',
  'center+right': 'Middle', rear: 'Back', 'rear-left': 'Back left', 'rear-right': 'Back right', sub: 'Bass',
};

export function roleForPosition({ x, y }) {
  if (Math.hypot(x, y) < 0.1) return 'center'; // in your own hands
  const angle = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
  if (angle <= 20 || angle >= 340) return 'center';
  // Straight behind counts as one of the two sides. That is fine: alone back there it plays both (see decide).
  return ZONES.find(z => angle >= z.from && angle <= z.to).role;
}

// One that is only getting into step counts as present: it is back in a moment, and the whole room should not be mixed
// anew for that.
export function audibleRoles(devices) {
  return devices
    .filter(d => !d.muted && d.gain !== 0 && ['ok', 'late', 'syncing'].includes(d.state))
    .map(d => d.role);
}

// Devices with the same role share its level, so three phones on the left do not pull the sound over. Only ever down:
// nothing may get louder than it was mastered.
const share = (count, level) => Math.sqrt(Math.min(1, level / count));

// Which part a role really plays, given who else is there, and how loud (1 = like in a party).
function decide(role, roles) {
  const count = {};
  for (const r of roles.includes(role) ? roles : [...roles, role]) count[r] = (count[r] || 0) + 1;
  const has = r => count[r] > 0;
  const fewest = among => Math.min(...among.map(r => count[r]));
  const front = FRONT.filter(has), back = BACK.filter(has);
  const everything = { part: 'all', level: 1 };

  if (role === 'all') return everything;
  if (role === 'sub') {
    return has('all') || front.length || back.length ? { part: 'sub', level: share(count.sub, 1) } : everything;
  }
  if (has('all')) return { part: BACK.includes(role) && back.length === 1 ? 'rear' : role, level: 1 }; // nothing missing

  if (!front.length) { // the back is all there is: it becomes the stereo pair
    return back.length === 1 ? everything : { part: role.slice(5), level: share(count[role], fewest(back)) };
  }
  // One kind of device carries the whole front, which it does best as plain stereo.
  if (FRONT.includes(role) && front.length === 1) return { part: 'front', level: 1 };

  const side = fewest(has('left') && has('right') ? ['left', 'right'] : front);
  if (role === 'center') {
    const missing = ['left', 'right'].find(r => !has(r));
    return { part: missing ? 'center+' + missing : 'center', level: share(count.center, side) };
  }
  if (FRONT.includes(role)) return { part: role, level: share(count[role], side) };
  return { part: back.length === 1 ? 'rear' : role, level: share(count[role], Math.min(fewest(back), side)) };
}

// The surround pair of the Pro Logic II matrix: mostly its own side, minus some of the other. That leaves each a third of
// what both channels share, so nearly mono music does not silence the back. The factor brings ordinary music (sides 6 dB
// below the middle) to about 2 dB under the front.
const OWN = 0.872 * 1.2, OTHER = -0.49 * 1.2;
const PARTS = {
  all: { direct: [1, 0, 0, 1] },
  front: { direct: [1, 0, 0, 1] },
  left: { direct: [1, 1, 0, 0] },
  right: { direct: [0, 0, 1, 1] },
  center: { middle: [0.5, 0.5] },
  // The middle next to only one side: it leans over and takes the missing channel along.
  'center+left': { middle: [0.82, 0.25] },
  'center+right': { middle: [0.25, 0.82] },
  'rear-left': { rear: [OWN, OTHER] },
  'rear-right': { rear: [OTHER, OWN] },
  rear: { rear: [0.97, -0.72] }, // one for the whole back: both channels nearly alike, so no side of the ambience is lost
  sub: { bass: [0.5, 0.5] },
};

// Plain data, may travel as JSON. direct = [L→left speaker, L→right, R→left, R→right], the others = [L, R].
export function mixFor(role, { roles = PLACES } = {}) {
  const { part, level } = decide(role, roles);
  const at = (path, size) => (PARTS[part][path] || Array(size).fill(0)).map(g => g * level);
  return { direct: at('direct', 4), middle: at('middle', 2), rear: at('rear', 2), bass: at('bass', 2) };
}

export function roleName(role, { roles = PLACES } = {}) {
  return NAMES[decide(role, roles).part];
}

// The areas whose sound a device takes care of: more than its own when others are empty.
export function roleZones(role, { roles = PLACES } = {}) {
  const { part } = decide(role, roles);
  if (part === 'all') return PLACES;
  if (part === 'front') return FRONT;
  if (part === 'rear') return BACK;
  if (part === 'sub') return [];
  return [...new Set([role, ...part.split('+')])];
}

const REAR_DELAY = 13;     // ms. Haas: the front arrives first and keeps the direction, the back only adds space
const REAR_SOFT = 7000;    // Hz. Ambience in a real room has lost its sharpest highs
const VOICE = 1800;        // Hz. The band that carries speech …
const VOICE_LIFT = 0.4;    // … gets 3 dB more
const BASS = 120;          // Hz
const BUTTERWORTH = -3.01; // Web Audio counts the Q of a lowpass in dB

// The graph never changes; set() only moves gains, so any change of role is a crossfade.
//
//   input ─┬─ direct: four gains ──────────────────────────────────────────┬─ output
//          ├─ middle: L+R ─┬──────────────────────────┬─ soft ceiling ─────┘
//          │               └─ speech band ─ × 0.4 ────┤
//          ├─ rear: own − other ─ 13 ms ─ softened ───┤
//          └─ bass: L+R ─ below 120 Hz ───────────────┘
//
// All devices are heard together, so time matters more than tone. What each path adds:
//   direct   nothing: gains only, the first sample goes out with the first sample.
//   middle   nothing: the speech band is added on top of the untouched sound. Group delay between -0.07 and +0.03 ms.
//   rear     13 ms on purpose, and 0.03 ms from the soft highs.
//   bass     about 2 ms, unavoidable with a filter this low. At 80 Hz that is a sixth of a wave, so it still adds up with
//            the others. A steeper filter would double it and start to cancel them.
// The browser's limiter (DynamicsCompressorNode) looks 6 ms ahead, which would put a device out of step, so peaks are
// rounded by a curve instead. Only the paths that add channels up can exceed full scale; the direct one stays untouched.
export function createMixNode(ctx) {
  const params = [];
  const input = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
  const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
  const output = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
  input.connect(split);

  const send = (channel, to, toInput = 0) => {
    const g = new GainNode(ctx, { gain: 0 });
    split.connect(g, channel);
    g.connect(to, 0, toInput);
    params.push(g.gain);
  };
  for (const from of [0, 1]) for (const to of [0, 1]) send(from, output, to);

  const ceiling = new WaveShaperNode(ctx, { curve: ceilingCurve(), oversample: 'none' });
  const summed = new GainNode(ctx, { gain: 1 / CURVE_RANGE });
  summed.connect(ceiling);
  ceiling.connect(output, 0, 0);
  ceiling.connect(output, 0, 1);

  const path = (...nodes) => {
    const bus = new GainNode(ctx);
    for (const from of [0, 1]) send(from, bus);
    nodes.reduce((a, b) => a.connect(b), bus).connect(summed);
    return bus;
  };
  const lowpass = frequency => new BiquadFilterNode(ctx, { type: 'lowpass', frequency, Q: BUTTERWORTH });
  path() // middle
    .connect(new BiquadFilterNode(ctx, { type: 'bandpass', frequency: VOICE, Q: 0.5 }))
    .connect(new GainNode(ctx, { gain: VOICE_LIFT })).connect(summed);
  path(new DelayNode(ctx, { maxDelayTime: 0.05, delayTime: REAR_DELAY / 1000 }), lowpass(REAR_SOFT)); // rear
  path(lowpass(BASS)); // bass

  let current = null;
  function set(mix, { rampMs = 80 } = {}) {
    const values = [...mix.direct, ...mix.middle, ...mix.rear, ...mix.bass];
    params.forEach((param, i) => {
      if (current?.[i] === values[i]) return;
      // setTargetAtTime starts from wherever the gain is at that moment, also in the middle of an earlier ramp, so a
      // device dragged quickly through the room never clicks. After five time constants it is within 1 %.
      if (current && rampMs > 0) param.setTargetAtTime(values[i], ctx.currentTime, rampMs / 5000);
      else param.setValueAtTime(values[i], ctx.currentTime);
    });
    current = values;
  }
  set(mixFor('all'));
  return { input, output, set };
}

// Straight up to 0.8, then rounded so that it nears full scale but never passes it.
const CURVE_RANGE = 2; // more than any role can add up to
function ceilingCurve() {
  const size = 4097; // odd: silence stays exactly silent
  return Float32Array.from({ length: size }, (_, i) => {
    const x = (i / (size - 1) * 2 - 1) * CURVE_RANGE, a = Math.abs(x);
    return Math.sign(x) * (a <= 0.8 ? a : 0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
  });
}
