// Local time in ms. timeOrigin makes it comparable between pages on one computer, which is what lets the end-to-end
// test measure real sync without trusting our own clock.
//
// Read once and kept: Safari works timeOrigin out anew from the wall clock on every access, so it moves whenever the
// device corrects its clock, and the sound would move with it. Everything that turns a performance time into local time
// has to use this one.
export const origin = performance.timeOrigin;

export const now = () => origin + performance.now();
