/* One object, ray marched on a transparent canvas that lies between the section grounds and the words.
   CSS decides where it stands (.spot), what it is (data-shape) and how it is printed (--print and colours).
   It draws only when something changed. Without WebGL 2 the page keeps its flat SVG shapes. */
(() => {
  const canvas = document.getElementById("stage");
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return;

  const vert = `#version 300 es
  void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;

  const frag = `#version 300 es
  precision highp float;
  uniform float H, R, dpr, split, cut, frame, pay;
  uniform vec2 C, rot;
  uniform vec3 shape;
  uniform float edge;              // y of the section edge on screen, in device pixels from the top
  uniform vec3 obj[2], shade[2], part[2];
  uniform int print[2];
  out vec4 color;

  mat3 turn;
  float box(vec3 p, float b){ vec3 q = abs(p) - b; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.); }
  float octa(vec3 p, float s){ p = abs(p); return (p.x + p.y + p.z - s) * .57735; }
  float solid(vec3 p){
    float d = 0.;
    if (shape.x > .001) d += shape.x * (length(p) - .93);
    if (shape.y > .001) d += shape.y * box(p, mix(.64, .5, split));
    if (shape.z > .001) d += shape.z * octa(p, 1.22);
    return d;
  }
  float dash(vec3 p, vec3 a, vec3 b){
    vec3 ab = b - a; float len = length(ab);
    float t = clamp(dot(p - a, ab) / (len * len), 0., 1.) * len;
    float step_ = len / 4.5;       // half a dash at each corner, so corners stay closed
    float c = clamp(round(t / step_) * step_, 0., len);
    t = clamp(t, c - step_ * .3, c + step_ * .3);
    return length(p - a - ab / len * clamp(t, 0., len)) - .042;
  }
  // x: distance, y: 1 for the piece that went wrong
  vec2 scene(vec3 p){
    float side = p.x < 0. ? -1. : 1.;
    vec3 q = p; q.x -= side * split * .74; q.y += side * split * .2;
    q = turn * q;
    vec2 d = vec2(1e3, 0.);
    float core = 1. - frame;
    if (core > .01) {
      float a = solid(q / core) * core;
      if (cut > .001) {
        float slab = abs(q.y - .2) - .2;
        d.x = max(a, -slab);
        float b = max(solid(q - vec3(cut, 0., cut * .25)), slab);
        if (b < d.x) d = vec2(b, 1.);
      } else d.x = a;
    }
    if (frame > .01) {
      vec3 f = abs(q); float s = 1.3 * mix(1.25, 1., frame);
      float w = min(dash(f, vec3(s,0,0), vec3(0,s,0)), min(dash(f, vec3(0,s,0), vec3(0,0,s)), dash(f, vec3(0,0,s), vec3(s,0,0))));
      w += (1. - frame) * .05;
      if (w < d.x) d = vec2(w, 0.);
    }
    if (pay > .001) {
      vec3 m = p - mix(vec3(-3.4, .5, -1.6), vec3(.62, -.12, .8), pay);
      float b = box(turn * m, .46 * min(1., pay * 3.));
      if (b < d.x) d = vec2(b, 1.);
    }
    return d;
  }
  vec3 normal(vec3 p){
    vec2 e = vec2(.0007, -.0007);
    return normalize(e.xyy * scene(p + e.xyy).x + e.yyx * scene(p + e.yyx).x + e.yxy * scene(p + e.yxy).x + e.xxx * scene(p + e.xxx).x);
  }
  float bayer(ivec2 p){
    const int m[16] = int[16](0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5);
    return (float(m[(p.y & 3) * 4 + (p.x & 3)]) + .5) / 16.;
  }
  void main(){
    vec2 px = vec2(gl_FragCoord.x, H - gl_FragCoord.y);
    int s = px.y < edge ? 0 : 1;
    int kind = print[s];
    if (kind == 0) { color = vec4(0.); return; }
    float cell = 6. * dpr;
    vec2 at = kind == 3 ? (floor(px / cell) + .5) * cell : px;

    vec2 uv = (at - C) / R; uv.y = -uv.y;
    float cy = cos(rot.x), sy = sin(rot.x), cx = cos(rot.y), sx = sin(rot.y);
    turn = mat3(cy, 0., -sy, 0., 1., 0., sy, 0., cy) * mat3(1., 0., 0., 0., cx, sx, 0., -sx, cx);
    vec3 ro = vec3(0., 0., 5.), rd = normalize(vec3(uv, -5.));
    float t = 2.4, near = 1e3, nearT = t; vec2 h; bool hit = false;
    for (int i = 0; i < 90; i++) {
      h = scene(ro + rd * t);
      if (h.x < near) { near = h.x; nearT = t; }
      if (h.x < .0012) { hit = true; break; }
      t += h.x * .82;
      if (t > 8.) break;
    }
    float alpha = hit ? 1. : kind == 3 ? 0. : 1. - clamp(near * R / 1.1, 0., 1.);
    if (alpha <= 0.) { color = vec4(0.); return; }
    if (!hit) t = nearT;
    vec3 p = ro + rd * t, n = normal(p);
    h = scene(p);
    float light = dot(n, normalize(vec3(-.5, .72, .62)));
    float tone = clamp(.5 + .52 * light, 0., 1.);

    vec3 lit = h.y > .5 ? part[s] : obj[s], dark = shade[s];
    float ink;                      // 0 paper, 1 ink
    if (kind == 1) {                // engraved: lines around the object, thicker in the shade
      vec3 q = turn * p;
      float v = q.y * R / (7.5 * dpr), w = max(fwidth(v), 1e-4);
      float thick = mix(.92, .06, smoothstep(.05, .95, tone));
      float d = abs(fract(v) - .5) * 2.;
      ink = w > .9 ? thick : 1. - smoothstep(thick - w * 1.4, thick + w * 1.4, d);
    } else if (kind == 2) {         // round dots
      float c = 9. * dpr; vec2 g = mat2(.866, .5, -.5, .866) * px / c;
      float r = sqrt(1. - smoothstep(.12, 1., tone)) * .78, d = length(fract(g) - .5);
      ink = 1. - smoothstep(r - .8 / c, r + .8 / c, d);
    } else if (kind == 3) {         // square dots
      ink = step(smoothstep(.05, 1., tone), bayer(ivec2(floor(px / cell))));
    } else {                        // flat tones
      ink = frame > .5 && h.y < .5 ? 0. : tone < .42 ? 1. : tone < .74 ? .6 : 0.;
    }
    color = vec4(mix(lit, dark, ink) * alpha, alpha);
  }`;

  const compile = (type, source) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, source); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const program = gl.createProgram();
  try {
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vert));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, frag));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  } catch (error) { console.warn("NEURON stage: flat shapes instead.", error); return; }
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  const U = new Proxy({}, { get: (cache, name) => cache[name] ??= gl.getUniformLocation(program, name) });

  // What the object is. turn and tilt in radians.
  const SHAPES = {
    approval: { shape: [0, 0, 1], turn: 0.5, tilt: 0.3 },
    model: { shape: [1, 0, 0], turn: 1.2, tilt: 0.2 },
    tools: { shape: [0, 1, 0], split: 1, turn: 2.2, tilt: 0.5 },
    v1: { shape: [0, 0, 1], turn: 0.5, tilt: 0.3 },
    v2: { shape: [0, 0, 1], cut: 0.46, turn: 0.42, tilt: 0.3 },
    v3: { shape: [0, 0, 1], frame: 1, pay: 1, turn: 0.42, tilt: 0.3 },
    slice: { shape: [1, 0, 0], cut: 0.42, turn: 0.25, tilt: 0.32 },
    frame: { shape: [0, 0, 1], frame: 1, turn: 1.2, tilt: 0.3 },
  };
  const PRINTS = { engrave: 1, dots: 2, pixels: 3, flat: 4 };
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgb = (value) => {
    paint.fillStyle = value; paint.fillRect(0, 0, 1, 1);
    return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3).map((c) => c / 255);
  };

  const sections = [...document.querySelectorAll("main > section")].map((el) => ({ el, spot: el.querySelector(".spot") }));
  const readStyle = () => sections.forEach((s) => {
    const css = getComputedStyle(s.el), get = (name) => css.getPropertyValue(name).trim();
    s.print = s.spot ? PRINTS[get("--print")] ?? 0 : 0;
    s.colors = s.print ? { obj: rgb(get("--obj")), shade: rgb(get("--shade")), part: rgb(get("--part")) } : null;
  });

  let W = 0, H = 0, dpr = 1, quality = 1;
  const resize = () => {
    W = canvas.clientWidth; H = canvas.clientHeight;
    dpr = Math.min(devicePixelRatio || 1, 2) * quality;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  };

  const pose = (s, ride = false) => {
    const name = s.el.dataset.shape === "pick" ? document.querySelector("#picker input:checked").id : s.el.dataset.shape;
    const { shape, split = 0, cut = 0, frame = 0, pay = 0, turn, tilt } = SHAPES[name];
    const box = s.el.getBoundingClientRect(), r = s.spot.getBoundingClientRect();
    // Where the spot stands once its section fills the screen. The object waits there while the edge passes.
    const drift = ride ? 0 : box.top > 0 ? box.top : box.bottom < H ? Math.min(0, box.bottom - H) : 0;
    return [...shape, split, cut, frame, pay, turn, tilt, r.left + r.width / 2, r.top + r.height / 2 - drift, r.width / 2.44];
  };

  let now = null, pointer = [0, 0], look = [0, 0], last = 0, queued = false, entry = still.matches ? 0 : 1;
  const draw = (time) => {
    queued = false;
    const dt = Math.min(0.05, (time - last) / 1000 || 0.016); last = time;
    const boxes = sections.map((s) => s.el.getBoundingClientRect());
    let i = boxes.findIndex((b) => b.bottom > 0.5);
    if (i < 0) i = sections.length - 1;
    const j = Math.min(i + 1, sections.length - 1), a = sections[i], b = sections[j];
    const edge = i === j ? H : Math.min(H, boxes[i].bottom);
    gl.disable(gl.SCISSOR_TEST); gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!a.print && !(b.print && edge < H)) { now = null; return; }

    const t = a.print && b.print ? smooth(0.12, 0.88, (H - edge) / H) : a.print ? 0 : 1;
    const from = a.print ? pose(a) : pose(b), to = b.print ? pose(b) : from;
    // Stacked lists on narrow screens: the object scrolls with its own section, so it never crosses the text.
    const stacked = W <= 900 && a.print && (a.el.matches(".side") || b.el.matches(".side"));
    const goal = stacked ? pose(a.spot.getBoundingClientRect().bottom > 0 ? a : b, true)
      : still.matches ? (t < 0.5 ? from : to) : from.map((v, k) => mix(v, to[k], t));
    // Follow quickly, so a jump from a link or a new version still reads as one movement.
    const k = still.matches || stacked || !now ? 1 : 1 - Math.exp(-dt * 11);
    now = now ? now.map((v, n) => mix(v, goal[n], k)) : goal;
    look = look.map((v, n) => mix(v, still.matches ? 0 : pointer[n], 1 - Math.exp(-dt * 7)));
    entry = Math.max(0, entry - dt / 1.1);
    const settle = entry ** 3;

    const [x, y] = [now[9] * dpr, now[10] * dpr], R = now[11] * dpr * (1 - settle * 0.35);
    const reach = R * (1.55 + Math.max(now[3] * 0.4, now[6] > 0.001 ? 2.2 * (1 - now[6]) + 0.2 : 0));
    const x0 = Math.max(0, Math.floor(x - reach)), y0 = Math.max(0, Math.floor(canvas.height - y - reach));
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x0, y0, Math.max(0, Math.ceil(x + reach) - x0), Math.max(0, Math.ceil(canvas.height - y + reach) - y0));
    gl.uniform1f(U.H, canvas.height); gl.uniform1f(U.dpr, dpr); gl.uniform1f(U.R, R); gl.uniform2f(U.C, x, y);
    gl.uniform3f(U.shape, now[0], now[1], now[2]);
    gl.uniform1f(U.split, now[3]); gl.uniform1f(U.cut, now[4]); gl.uniform1f(U.frame, now[5]); gl.uniform1f(U.pay, now[6]);
    gl.uniform2f(U.rot, now[7] + look[0] + settle * 2.4, now[8] + look[1]);
    gl.uniform1f(U.edge, edge * dpr);
    gl.uniform1iv(U.print, [a.print, b.print]);
    for (const name of ["obj", "shade", "part"]) gl.uniform3fv(U[name], [...(a.colors ?? b.colors)[name], ...(b.colors ?? a.colors)[name]]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const moving = entry > 0 || now.some((v, n) => Math.abs(v - goal[n]) > (n > 8 ? 0.2 : 0.0015))
      || (!still.matches && look.some((v, n) => Math.abs(v - pointer[n]) > 0.002));
    if (moving) { pace(dt); request(); }
    else if (now.some((v, n) => v !== goal[n])) { now = goal; request(); }  // land exactly, so nothing half gone is left
  };
  const request = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  // Slow frames in a row: draw fewer pixels rather than drop the movement.
  let slow = 0;
  const pace = (dt) => {
    slow = dt > 0.03 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 12 && quality > 0.5) { quality -= 0.25; slow = 0; resize(); }
  };

  document.documentElement.classList.add("gl"); // shows the canvas, so it can be measured
  readStyle(); resize();
  addEventListener("scroll", request, { passive: true });
  addEventListener("resize", () => { resize(); now = null; request(); });
  addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch" || still.matches) return;
    pointer = [(event.clientX / W - 0.5) * 0.8, (event.clientY / H - 0.5) * 0.5];
    request();
  }, { passive: true });
  document.getElementById("picker").addEventListener("change", () => { readStyle(); request(); });
  canvas.addEventListener("webglcontextlost", () => document.documentElement.classList.remove("gl"));
  still.addEventListener("change", request);
  document.fonts.ready.then(() => { now = null; request(); });
  request();
})();
