// setup.html: takes the key for the song search and keeps it in this browser (desk.js). Whoever owns the key enters it here
// themselves. It goes to Google and nowhere else, and it never stands in an address or in the console.
import { key } from './desk.js';

const $ = id => document.getElementById(id);
const field = $('key'), says = $('says');
const site = `${location.host}/*`; // browsers tell Google only the address without the path
$('site').textContent = site;

function say(words, how = '') { says.textContent = words; says.className = how; }

function draw() {
  const has = !!key.get();
  $('remove').hidden = !has;
  field.placeholder = has ? 'A key is in place' : 'Paste it here';
}

// One small question that is not one of the 100 searches.
async function whatIsWrong(text) {
  let answer;
  try {
    answer = await fetch(`https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: 'id', id: 'jNQXAC9IVRw', key: text })}`, { credentials: 'omit', signal: AbortSignal.timeout(9000) });
  } catch { return 'Google does not answer right now. Try again.'; }
  if (answer.ok) return '';
  const { error } = await answer.json().catch(() => ({}));
  const why = [error?.errors?.[0]?.reason, ...(error?.details || []).map(d => d.reason)].join(' ');
  if (/REFERRER|refererBlocked|ipRefererBlocked/i.test(why)) return `This key is limited to another address. Add ${site} to its websites.`;
  if (/SERVICE_DISABLED|accessNotConfigured/i.test(why)) return 'The YouTube Data API v3 is not enabled in this project. That is step 2.';
  if (/API_KEY_SERVICE_BLOCKED/i.test(why)) return 'This key may not be used for YouTube. Tick YouTube Data API v3, step 5.';
  if (/quota|rateLimit/i.test(why)) return ''; // it is right, only used up for today
  return 'Google does not know this key. Copy it once more.';
}

$('form').onsubmit = async e => {
  e.preventDefault();
  const text = field.value.trim();
  if (!text) { say('Paste the key first.', 'bad'); field.focus(); return; }
  $('save').disabled = true;
  say('Asking Google …');
  const wrong = await whatIsWrong(text);
  $('save').disabled = false;
  if (wrong) { say(wrong, 'bad'); return; }
  key.set(text);
  field.value = '';
  if (key.get() === text) say('It works. Every device in your rooms can now search all of YouTube.', 'good');
  else say('This browser keeps nothing, it may be a private window. Open Unison in a normal one.', 'bad');
  draw();
};
$('remove').onclick = () => { key.set(''); say('The key is gone from this browser.'); draw(); };
draw();
