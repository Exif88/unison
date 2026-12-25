// Pictures of the cinema in its states, into dev/out/.   node dev/serve.mjs 5210 &   node dev/lab/cinema-shots.mjs [name ...]
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const page = 'http://localhost:5210/dev/lab/cinema-view.html?show=';
const out = fileURLToPath(new URL('../out/', import.meta.url));
const move = "js:document.querySelector('.cinema-stage').dispatchEvent(new PointerEvent('pointermove',{clientX:Math.random()*900,clientY:300,bubbles:true}))";
const words = ['js:dropWords()', 'sleep:1800'];
const SHOTS = {
  tab: ['tab', 'sleep:1500', move, 'sleep:500'],
  quiet: ['tab', 'sleep:4000'],
  adjust: ['tab', 'sleep:4000', "js:key('ü','BracketRight');key('ü','BracketRight')", 'sleep:400'],
  file: ['file', 'sleep:1500', 'js:source.controls.seek(163000)', ...words, move, 'sleep:500'],
  words: ['file', 'sleep:1500', ...words, 'sleep:2600'],
  drop: ['file', 'sleep:1500', "js:dropWords('x','a.srt',false)", 'sleep:400'],
  black: ['black', 'sleep:6000'],
  sound: ['sound', 'sleep:1500'],
  scene: ['tab', 'sleep:4000', "js:document.querySelector('.cinema-stage').classList.add('is-quiet')"],
  waiting: ['waiting', 'sleep:3000'],
  over: ['over', 'sleep:1000'],
};
const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SHOTS);
for (const name of names) {
  const [show, ...steps] = SHOTS[name];
  const args = [join(homedir(), '.claude/skills/_assets/shot.py'), page + show, join(out, `cinema-${name}.png`), '--size', '1440x900'];
  for (const s of ['wait:.cinema[open]', ...steps]) args.push('--step', s);
  spawnSync('python3', args, { stdio: 'inherit' });
}
