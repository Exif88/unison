// The last moments of a picture, kept until their time has come.
//
// Why copies: Chrome lends out at most ten pictures of a captured tab at a time (kDesignLimitMaxFrames in
// frame_sink_video_capturer_impl.h). Whoever keeps an eleventh gets no more at all, and from the sixth on Chrome may
// start to shrink the picture. 350 ms at 30 pictures a second are eleven already. So every picture is copied at once
// and given back.
//
// A copy is stored the way video is: brightness in full, colour in half the width and height. The captured picture comes
// in that form anyway, and it takes 3.1 MB at 1920x1080 instead of 8.3. That is 40 MB at 350 ms and 105 MB at a second.
// For longer delays the copies get smaller instead: at two seconds 1440x810, which is still a good picture, while fewer
// pictures would be seen at once.
const MEMORY = 128e6;
const MOST = 96; // pictures; only reached when something stamps them wrongly
const SPARE = 3;

/** The size to store pictures in when that many have to be held. */
export function storedSize(w, h, pictures, bytesPerPixel = 1.5) {
  const scale = Math.floor(Math.sqrt(MEMORY / (w * h * bytesPerPixel * pictures)) * 16) / 16; // steps, so that it rarely changes
  return scale >= 1 ? [w, h] : [w, h].map(x => Math.max(2, Math.round(x * scale / 2) * 2));
}

/** The ring that draws on this OffscreenCanvas: on the graphics card, or without one when the browser has none to offer. */
export function createRing(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
  return gl ? new CardRing(canvas, gl) : new PlainRing(canvas);
}

const LOOK_W = 32, LOOK_H = 18;

class Ring {
  slots = []; free = [];
  bytes = 0; // what the copies take

  constructor(canvas) { this.canvas = canvas; }

  get length() { return this.slots.length; }
  get next() { return this.slots.length ? this.slots[0].t : null; }

  /** Copies the picture in the size w x h; it can be given back right after. t = its place in time, in ms. */
  push(image, w, h, t) {
    if (this.lost) return;
    let s = this.free.pop() || (this.slots.length >= MOST ? this.slots.shift() : null);
    if (s && (s.w !== w || s.h !== h)) { this.#drop(s); s = null; }
    if (!s) {
      s = { w, h, t: 0, ...this.make(w, h) };
      this.bytes += s.bytes;
    }
    s.t = t;
    this.copy(image, s);
    this.slots.push(s);
  }

  /**
   * Takes out every picture up to the time `until` and hands it on as an ImageBitmap: hand(bitmap, t). What is older than
   * `from` is far too late already (the delay just got shorter); of those only the last one may matter.
   */
  take(until, from, hand) {
    let n = 0;
    while (n < this.slots.length && this.slots[n].t <= until) n++;
    if (!n || this.lost) return;
    const gone = this.slots.splice(0, n);
    gone.forEach((s, i) => {
      if (s.t < from && i < n - 1) return;
      if (this.canvas.width !== s.w || this.canvas.height !== s.h) Object.assign(this.canvas, { width: s.w, height: s.h });
      this.draw(s);
      hand(this.canvas.transferToImageBitmap(), s.t);
    });
    this.free.push(...gone);
    while (this.free.length > SPARE) this.#drop(this.free.shift());
  }

  /**
   * Is the picture that came in last black? w, h = its own size. Only its upper two thirds count: subtitles are drawn on
   * top of a protected film and stay visible. The picture is averaged down, so a thin line of text anywhere up there is
   * enough for a no.
   */
  isBlack(w, h) {
    if (this.lost) return false;
    const pixels = this.small(w, h), upper = LOOK_W * Math.round(LOOK_H * 2 / 3) * 4;
    for (let i = 0; i < upper; i += 4) if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 3) return false;
    return true;
  }

  #drop(s) { this.drop(s); this.bytes -= s.bytes; }

  clear() { this.free.push(...this.slots.splice(0)); }
}

// ---- on the graphics card ----------------------------------------------------------------------------------------

const VERTEX = `#version 300 es
uniform float flip;
out vec2 uv;
void main() {
  vec2 p = vec2(gl_VertexID << 1 & 2, gl_VertexID & 2);
  uv = vec2(p.x, mix(p.y, 1.0 - p.y, flip));
  gl_Position = vec4(p * 2.0 - 1.0, 0, 1);
}`;
const HEAD = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 o;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
const float MID = 128.0 / 255.0; // a value 8 bits can hold, so grey stays exactly grey
`;
const BRIGHTNESS = HEAD + `uniform sampler2D a;
void main() { o = vec4(dot(texture(a, uv).rgb, LUMA)); }`;
const COLOUR = HEAD + `uniform sampler2D a;
void main() {
  vec3 c = texture(a, uv).rgb;
  float y = dot(c, LUMA);
  o = vec4((c.b - y) / 1.8556 + MID, (c.r - y) / 1.5748 + MID, 0, 0);
}`;
const SHOW = HEAD + `uniform sampler2D a, b;
void main() {
  float y = texture(a, uv).r;
  vec2 c = texture(b, uv).rg - MID;
  float r = y + 1.5748 * c.y, bl = y + 1.8556 * c.x;
  o = vec4(r, (y - LUMA.r * r - LUMA.b * bl) / LUMA.g, bl, 1);
}`;
const SMALL = HEAD + `uniform sampler2D a;
uniform float level;
void main() { o = textureLod(a, uv, level); }`;

class CardRing extends Ring {
  bytesPerPixel = 1.5;
  #gl; #programs; #src; #target; #small; #pixels = new Uint8Array(LOOK_W * LOOK_H * 4);

  constructor(canvas, gl) {
    super(canvas);
    this.#gl = gl;
    this.#setUp();
    // The graphics card was reset (sleep, driver): what was stored is gone, new pictures keep coming.
    canvas.addEventListener('webglcontextlost', e => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => this.#setUp());
  }

  get lost() { return this.#gl.isContextLost(); }

  #setUp() {
    const gl = this.#gl;
    this.slots = [];
    this.free = [];
    this.bytes = 0;
    gl.bindVertexArray(gl.createVertexArray());
    this.#programs = Object.fromEntries(Object.entries({ BRIGHTNESS, COLOUR, SHOW, SMALL }).map(([k, code]) => [k, this.#program(code)]));
    this.#target = gl.createFramebuffer();
    this.#src = this.#texture();
    this.#small = this.#texture();
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, LOOK_W, LOOK_H);
  }

  #program(fragment) {
    const gl = this.#gl, p = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, code);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) || 'shader');
    gl.useProgram(p);
    gl.uniform1i(gl.getUniformLocation(p, 'b'), 1);
    return { p, flip: gl.getUniformLocation(p, 'flip'), level: gl.getUniformLocation(p, 'level') };
  }

  #texture() {
    const gl = this.#gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    return t;
  }

  #run({ p, flip }, to, w, h) {
    const gl = this.#gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, to ? this.#target : null);
    if (to) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, to, 0);
    gl.viewport(0, 0, w, h);
    gl.useProgram(p);
    gl.uniform1f(flip, to ? 0 : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  make(w, h) {
    const gl = this.#gl, cw = (w + 1) >> 1, ch = (h + 1) >> 1;
    gl.activeTexture(gl.TEXTURE0);
    const y = this.#texture();
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, w, h);
    const c = this.#texture();
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG8, cw, ch);
    return { y, c, cw, ch, bytes: w * h + cw * ch * 2 };
  }

  drop(s) {
    this.#gl.deleteTexture(s.y);
    this.#gl.deleteTexture(s.c);
  }

  copy(image, s) {
    const gl = this.#gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#src);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.#run(this.#programs.BRIGHTNESS, s.y, s.w, s.h);
    this.#run(this.#programs.COLOUR, s.c, s.cw, s.ch);
    gl.flush();
  }

  draw(s) {
    const gl = this.#gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, s.c);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, s.y);
    this.#run(this.#programs.SHOW, null, s.w, s.h);
  }

  small(w, h) {
    const gl = this.#gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST);
    gl.useProgram(this.#programs.SMALL.p);
    gl.uniform1f(this.#programs.SMALL.level, Math.log2(Math.max(1, w / LOOK_W, h / LOOK_H)));
    this.#run(this.#programs.SMALL, this.#small, LOOK_W, LOOK_H);
    gl.readPixels(0, 0, LOOK_W, LOOK_H, gl.RGBA, gl.UNSIGNED_BYTE, this.#pixels);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return this.#pixels;
  }

  close() { this.#gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}

// ---- without one -------------------------------------------------------------------------------------------------

// With hardware acceleration switched off in Chrome's settings there is no WebGL. Then the copies are plain canvases.
class PlainRing extends Ring {
  bytesPerPixel = 4;
  lost = false;
  #out; #look; #last;

  constructor(canvas) {
    super(canvas);
    this.#out = canvas.getContext('2d', { alpha: false });
    if (!this.#out) throw new Error('no canvas');
    this.#look = this.#paper(LOOK_W, LOOK_H, { willReadFrequently: true });
    this.#look.imageSmoothingQuality = 'medium'; // averages when it makes smaller
  }

  #paper(w, h, options) {
    return new OffscreenCanvas(w, h).getContext('2d', { alpha: false, ...options });
  }

  make(w, h) { return { g: this.#paper(w, h), bytes: w * h * 4 }; }
  drop(s) { s.g.canvas.width = s.g.canvas.height = 0; }

  copy(image, s) {
    s.g.drawImage(image, 0, 0, s.w, s.h);
    this.#last = s;
  }

  draw(s) { this.#out.drawImage(s.g.canvas, 0, 0); }

  small() {
    this.#look.drawImage(this.#last.g.canvas, 0, 0, LOOK_W, LOOK_H);
    return this.#look.getImageData(0, 0, LOOK_W, LOOK_H).data;
  }

  close() {
    this.clear();
    for (const s of this.free.splice(0)) this.drop(s);
  }
}
