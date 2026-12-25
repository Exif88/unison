import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeDevice, unlockAudio } from '../../js/ui/platform.js';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15';
const DROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

test('names devices the way people call them', () => {
  const say = o => { const d = describeDevice(o); return `${d.kind}: ${d.name}`; };
  assert.equal(say({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Safari/604.1', touchPoints: 5 }), 'phone: iPhone');
  assert.equal(say({ ua: MAC, touchPoints: 5, width: 1180, height: 820 }), 'tablet: iPad');
  assert.equal(say({ ua: MAC, width: 1512, height: 982 }), 'laptop: MacBook');
  assert.equal(say({ ua: MAC, width: 2560, height: 1440 }), 'desktop: Mac');
  const android = (model, mobile = true) => say({ ua: DROID, uaData: { platform: 'Android', mobile }, model });
  assert.equal(android('Pixel 9'), 'phone: Pixel 9');
  assert.equal(android('moto g54'), 'phone: moto g54');
  assert.equal(android('SM-S901B'), 'phone: Galaxy S22');
  assert.equal(android('SM-S926B'), 'phone: Galaxy S24+');
  assert.equal(android('SM-S938U'), 'phone: Galaxy S25 Ultra');
  assert.equal(android('SM-A546E'), 'phone: Galaxy A54');
  assert.equal(android('SM-X710', false), 'tablet: Galaxy Tab');
  assert.equal(android('CPH2581'), 'phone: Android phone');
  assert.equal(android(''), 'phone: Android phone');
  // Firefox on Android has no userAgentData at all.
  assert.equal(say({ ua: 'Mozilla/5.0 (Android 14; Tablet; rv:140.0) Gecko/140.0 Firefox/140.0' }), 'tablet: Android tablet');
  assert.equal(say({ uaData: { platform: 'Windows', mobile: false } }), 'laptop: Windows PC');
});

// A context that behaves as badly as the ones in the bug reports.
function fake(behave) {
  const log = [];
  const ctx = {
    state: 'suspended', currentTime: 0, moving: false,
    async resume() { log.push('resume'); behave(ctx, 'resume', log); },
    async suspend() { log.push('suspend'); ctx.state = 'suspended'; ctx.moving = false; },
  };
  const timer = setInterval(() => { if (ctx.moving) ctx.currentTime += 0.01; }, 10);
  return { ctx, log, stop: () => clearInterval(timer) };
}

test('unlockAudio: starts at once, in the tap itself', async () => {
  const f = fake(ctx => { ctx.state = 'running'; ctx.moving = true; });
  const done = unlockAudio(f.ctx);
  assert.deepEqual(f.log, ['resume'], 'resume() must come before the first await');
  assert.equal(await done, true);
  f.stop();
});

test('unlockAudio: "running" with a clock that stands still is switched off and on', async () => {
  const f = fake((ctx, _, log) => { ctx.state = 'running'; ctx.moving = log.includes('suspend'); });
  assert.equal(await unlockAudio(f.ctx), true);
  assert.deepEqual(f.log, ['resume', 'suspend', 'resume']);
  f.stop();
});

test('unlockAudio: a slow start (Bluetooth) is left in peace, a refusal is told', async () => {
  const slow = fake(ctx => { setTimeout(() => { ctx.state = 'running'; ctx.moving = true; }, 1500); });
  const never = fake(ctx => { ctx.state = 'interrupted'; });
  assert.deepEqual(await Promise.all([unlockAudio(slow.ctx), unlockAudio(never.ctx)]), [true, false]);
  assert.deepEqual(slow.log, ['resume']);
  slow.stop(); never.stop();
});
