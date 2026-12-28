// What the search of Home would find, for pages that run with ?mock: the three lists as they come from js/session/asking.js.
const S = (id, title, artist, time) => ({ id, title, artist, ms: time ? time.split(':').reduce((a, b) => a * 60 + +b, 0) * 1000 : 0, cover: '' });
const ALL = {
  spotify: [S('5GpfyJrKHJI36jDKtQiyGN', 'Golden Brown', 'The Stranglers', '3:26'), S('4yugZvBYaoREkJKtbG08Qr', 'Golden Hour', 'JVKE', '3:29'), S('45S5WTQEGOB1VHr1Q4FuPl', 'Golden', 'Harry Styles', '3:28'),
    S('6IaTcLBMIdeP3YLucm9IJa', 'Golden Brown x Love Story', 'Elliot Sutton', '1:09'), S('5DAjrJqXqYtgr67pVhmUeR', 'Kerala', 'Bonobo', '3:57')],
  soundcloud: [S('https://soundcloud.com/jvke/golden-hour', 'golden hour', 'JVKE'), S('https://soundcloud.com/forss/flickermood', 'Flickermood', 'Forss'), S('https://soundcloud.com/harrystyles/golden', 'Golden', 'Harry Styles')],
  youtube: [S('7KIHvuMl4Kk', 'The Stranglers - Golden Brown', 'stranglersofficial', '3:27'), S('PEM0Vs8jf1w', 'JVKE - golden hour (official music video)', 'JVKE', '3:32'), S('P3cffdsEXXw', 'Harry Styles - Golden (Official Video)', 'HarryStylesVEVO', '3:31'),
    S('qVAkDSdJ2bM', 'David Bowie - Golden Years (Official Audio)', 'David Bowie', '4:00'), S('4DbxR0xOEHI', 'Forss - Flickermood', 'gmpweb', '3:32')],
};
export function combineDemo(text) {
  const typed = text.toLowerCase().split(/\s+/).filter(Boolean);
  const has = s => typed.every(w => `${s.title} ${s.artist}`.toLowerCase().includes(w));
  return Object.fromEntries(Object.entries(ALL).map(([k, list]) => [k, list.filter(has)]));
}
