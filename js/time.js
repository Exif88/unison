// Local time in ms. timeOrigin makes it comparable between pages on one computer, which is what lets the end-to-end
// test measure real sync without trusting our own clock.
const origin = performance.timeOrigin;

export const now = () => origin + performance.now();
