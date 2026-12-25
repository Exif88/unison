import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSubtitles, decodeText, cuesAt } from '../../js/video/subtitles.js';

const plain = cue => cue.lines.map(l => l.map(p => p.text).join('')).join('|');

test('an ordinary .srt', () => {
  const cues = parseSubtitles('1\r\n00:00:01,000 --> 00:00:03,500\r\nGood evening.\r\n\r\n2\r\n00:01:02,250 --> 00:01:04,000\r\nTwo\r\nlines\r\n');
  assert.equal(cues.length, 2);
  assert.deepEqual([cues[0].from, cues[0].to, plain(cues[0])], [1, 3.5, 'Good evening.']);
  assert.deepEqual([cues[1].from, cues[1].to, plain(cues[1])], [62.25, 64, 'Two|lines']);
});

test('.vtt with a header, notes, styles, cue names, settings and short times', () => {
  const cues = parseSubtitles(`\uFEFFWEBVTT - film

NOTE written by hand

STYLE
::cue { color: yellow }

intro
00:05.000 --> 00:07.120 line:80% align:center
<v Anna>Is it <i>really</i> you?

01:00:00.000 --> 01:00:01.000
A &amp; B &lt;3`);
  assert.equal(cues.length, 2);
  assert.deepEqual([cues[0].from, cues[0].to, plain(cues[0])], [5, 7.12, 'Is it really you?']);
  assert.deepEqual(cues[0].lines[0].map(p => p.i), [false, true, false]);
  assert.deepEqual([cues[1].from, plain(cues[1])], [3600, 'A & B <3']);
});

test('sloppy files: missing empty lines, font and position tags, hearts, cues out of order, empty ones', () => {
  const cues = parseSubtitles('3\n00:00:09,5 --> 00:00:10,0\n{\\an8}<font color="#fff">Last</font>\n1\n0:00:01,000 --> 0:00:02,000\nI <3 you\n2\n00:00:03,000 --> 00:00:04,000\n1984\n\n4\n00:00:05,000 --> 00:00:06,000\n\n');
  assert.deepEqual(cues.map(plain), ['I <3 you', '1984', 'Last']);
  assert.equal(cues[2].from, 9.5);
});

test('what is on the screen when', () => {
  const cues = parseSubtitles('1\n00:00:01,000 --> 00:00:03,000\na\n\n2\n00:00:02,000 --> 00:00:04,000\nb\n');
  assert.deepEqual([0.9, 1, 2.5, 3, 4].map(s => cuesAt(cues, s).map(plain).join()), ['', 'a', 'a,b', 'b', '']);
});

test('old encodings', () => {
  assert.equal(decodeText(new TextEncoder().encode('Zürich – “ja”').buffer), 'Zürich – “ja”');
  // (Node reads 0x80 to 0x9F of this encoding wrongly, browsers do not: so no dash in this one.)
  assert.equal(decodeText(Uint8Array.from([0x5A, 0xFC, 0x72, 0x69, 0x63, 0x68]).buffer), 'Zürich');
  assert.equal(decodeText(Uint8Array.from([0xFF, 0xFE, 0x4F, 0, 0x6B, 0]).buffer), 'Ok');
});
