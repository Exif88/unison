// Who holds the room together when two believe that they do (js/session/holder.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beats, createClaim, share } from '../../js/session/holder.js';

test('the later term wins, then the first tap, then anything that both sides see alike', () => {
  const a = { page: 'a', term: 1, at: 100 }, b = { page: 'b', term: 2, at: 900 }, c = { page: 'c', term: 2, at: 800 }, d = { page: 'd', term: 2, at: 800 };
  assert.ok(beats(b, a) && beats(c, b) && beats(c, d));
  for (const [x, y] of [[a, b], [b, c], [c, d]]) assert.notEqual(beats(x, y), beats(y, x));
});

test('two claims meet: exactly one gives way, once, and the link hears nothing of it', async () => {
  const ends = [], lost = [], links = [[], []];
  const signals = [0, 1].map(i => ({ onmessage: null, send(to, data) { queueMicrotask(() => ends[1 - i]({ from: 'x', data: JSON.parse(JSON.stringify(data)) })); } }));
  const claims = signals.map((signal, i) => createClaim({ signal, claim: { id: 'd' + i, page: 'p' + i, term: 2, at: 50 - i }, onlost: () => lost.push(i) }));
  signals.forEach((signal, i) => {
    const link = share(signal, m => claims[i].hear(m));
    link.onmessage = m => links[i].push(m.data.t);
    ends[i] = m => signal.onmessage(m);
  });
  claims[0].say();
  claims[1].say();
  signals[0].send('*', { t: 'offer' });
  signals[0].send('*', { t: 'who' });
  await new Promise(r => setTimeout(r, 300));
  claims[0].say(); // it has nothing to say any more
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(lost, [0]);
  assert.deepEqual(links, [[], ['offer']]);
});
