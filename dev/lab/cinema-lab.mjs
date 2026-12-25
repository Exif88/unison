// The lab with real tab capture, for the cinema measurements: pages as large as their window (1920x1080 inside, so the
// 16:9 film fills a captured tab exactly), and a few words of statistics.
import puppeteer from 'puppeteer-core';
import { lab } from '../lab.mjs';

export async function tabLab({ title, args = [], ...rest }) {
  // puppeteer adds --mute-audio to every hidden Chrome by itself, and that also silences what a tab capture hears. It
  // may only go when no speaker can be opened anyway.
  const launch = puppeteer.launch;
  puppeteer.launch = o => {
    if (!o.args.includes('--disable-audio-output')) throw new Error('this Chrome could be heard');
    return launch.call(puppeteer, { ...o, ignoreDefaultArgs: ['--mute-audio'] });
  };
  let l;
  try {
    l = await lab({ ...rest, capture: true, args: [`--auto-select-tab-capture-source-by-title=${title}`, '--window-size=1920,1167', ...args] });
  } finally { puppeteer.launch = launch; }
  await l.page.setViewport(null);
  const newPage = l.newPage;
  l.newPage = async () => {
    const page = await newPage();
    await page.setViewport(null);
    return page;
  };
  return l;
}

export const quantile = (list, p) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN;
};
export const line = (name, a) => `${name.padEnd(48)} n ${String(a.length).padStart(4)}  min ${quantile(a, 0).toFixed(1)}`
  + `  median ${quantile(a, .5).toFixed(1)}  p95 ${quantile(a, .95).toFixed(1)}  max ${quantile(a, 1).toFixed(1)}`;
