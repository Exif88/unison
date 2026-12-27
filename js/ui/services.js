// The services one can put something on from, their marks, and the address that opens their app on a phone. Not every address
// does: these are named in the services' own lists (apple-app-site-association, assetlinks.json), looked up on 27.12.2026.
// Spotify's bare address is not among them.
import { h } from './bits.js';

export const SERVICES = {
  spotify: { name: 'Spotify', app: 'https://open.spotify.com/search',
    art: '<circle cx="12" cy="12" r="10" fill="currentColor"/><path d="M7 9.300c3.600-1 7.200-.7 10.200.9M7.500 12.400c3-.8 5.900-.5 8.400.8M8 15.300c2.400-.6 4.600-.4 6.600.6" fill="none" stroke="var(--hole)" stroke-width="1.700" stroke-linecap="round"/>' },
  soundcloud: { name: 'SoundCloud', app: 'https://soundcloud.com/search',
    art: '<path d="M2.500 13.500v3M5 12v4.500M7.500 10.500v6M10 8.500v8" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" fill="none"/><path d="M12 7.600a5 5 0 0 1 6.300 3.700 2.700 2.700 0 1 1 .7 5.300H12z" fill="currentColor"/>' },
  youtube: { name: 'YouTube', app: 'https://www.youtube.com/',
    art: '<rect x="1.500" y="5" width="21" height="14.500" rx="4.200" fill="currentColor"/><path d="m10 9.200 5.400 3L10 15.300z" fill="var(--hole)"/>' },
  audius: { name: 'Audius', art: '<path d="M12 4 21 19.500h-5.200L12 12.600l-3.800 6.900H3z" fill="currentColor"/>' },
};

/** Set --hole to the colour behind it. */
export const mark = (service, size) => h('span', {
  class: 'mark', 'aria-hidden': 'true',
  html: SERVICES[service] ? `<svg width="${size}" height="${size}" viewBox="0 0 24 24">${SERVICES[service].art}</svg>` : '',
});
