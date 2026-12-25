// Reads the number and the flash out of every picture of a captured test film: rows of { stamp, at, n, flash }.
const code = `
  const c = new OffscreenCanvas(640, 60), g = c.getContext('2d', { willReadFrequently: true });
  onmessage = async ({ data }) => {
    const r = data.getReader();
    for (;;) {
      const { value: f, done } = await r.read();
      if (done) return;
      const at = performance.timeOrigin + performance.now();
      const W = f.displayWidth, H = f.displayHeight;
      // The film is 16:9; the tab may not be. Find the film inside it.
      const w = Math.min(W, H * 16 / 9), h = w * 9 / 16, x = (W - w) / 2, y = (H - h) / 2;
      g.drawImage(f, x, y, w, h / 9, 0, 0, 640, 40);
      g.drawImage(f, x + w / 2, y + h * 0.8, 8, 8, 0, 44, 8, 8);
      f.close();
      const p = g.getImageData(0, 0, 640, 60).data;
      let n = 0;
      for (let b = 0; b < 12; b++) if (p[(20 * 640 + Math.round((60 + b * 40) / 3)) * 4] > 128) n |= 1 << b;
      postMessage({ stamp: f.timestamp / 1000, at, n, flash: p[(47 * 640 + 3) * 4] > 160 });
    }
  };`;

export function watchTrack(track) {
  const rows = [];
  const w = new Worker(URL.createObjectURL(new Blob([code])));
  w.onmessage = e => rows.push(e.data);
  const { readable } = new MediaStreamTrackProcessor({ track: track.clone(), maxBufferSize: 4 });
  w.postMessage(readable, [readable]);
  return rows;
}
