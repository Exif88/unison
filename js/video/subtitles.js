// Subtitle files next to a film: .srt and .vtt.  → [{ from, to, lines: [[{ text, i, b }]] }], seconds, sorted.

// Many .srt files are older than UTF-8. What is not valid UTF-8 is read as the Western Windows encoding.
export function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

// 01:02:03,456 · 01:02:03.456 · 02:03.456
const TIME = '(?:(\\d+):)?(\\d{1,2}):(\\d{1,2})[.,](\\d{1,3})';
const TIMING = new RegExp(`^\\s*${TIME}\\s*-->\\s*${TIME}`);
const seconds = (h, m, s, ms) => (+h || 0) * 3600 + +m * 60 + +s + +ms.padEnd(3, '0') / 1000;

export function parseSubtitles(text) {
  const rows = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const cues = [];
  for (let i = 0; i < rows.length; i++) {
    const m = rows[i].match(TIMING);
    if (!m) continue; // numbers, WEBVTT, NOTE and STYLE blocks
    const from = seconds(m[1], m[2], m[3], m[4]), to = seconds(m[5], m[6], m[7], m[8]);
    const words = [];
    while (i + 1 < rows.length && rows[i + 1].trim() && !TIMING.test(rows[i + 1])) words.push(rows[++i]);
    // Without an empty line in between, the number of the next cue ends up as the last line of this one.
    if (TIMING.test(rows[i + 1] || '') && /^\s*\d+\s*$/.test(words.at(-1) || '')) words.pop();
    const lines = styled(words.join('\n'));
    if (to > from && lines.some(l => l.some(p => p.text.trim()))) cues.push({ from, to, lines });
  }
  return cues.sort((a, b) => a.from - b.from);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', nbsp: '\u00A0', lrm: '\u200E', rlm: '\u200F', quot: '"' };

// Keeps italics and bold, drops every other tag (<font>, <c.yellow>, <v Anna>) and the {\an8} of .ass files.
function styled(text) {
  const lines = [[]];
  let i = false, b = false;
  for (const part of text.replace(/\{\\[^}]*\}/g, '').split(/(<\/?[a-z][^>]*>|<\d[^>]*>|\n)/i)) {
    if (!part) continue;
    if (part === '\n') { lines.push([]); continue; }
    const tag = part.match(/^<(\/?)([a-z]+|\d)[^>]*>$/i);
    if (tag) {
      if (/^i$/i.test(tag[2])) i = !tag[1];
      if (/^b$/i.test(tag[2])) b = !tag[1];
      continue;
    }
    lines.at(-1).push({ text: part.replace(/&(\w+);/g, (all, name) => ENTITIES[name] ?? all), i, b });
  }
  return lines;
}

/** The cues to show at that second, oldest first. Two can overlap. */
export function cuesAt(cues, second) {
  return cues.filter(c => c.from <= second && second < c.to);
}
