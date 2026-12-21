// GPU replay: a fast top-down preview of material removal with a scrubbable timeline (WebGL2).
// Each cutting move is drawn as the area its tool sweeps; depth testing keeps the lowest cut at every pixel.
// It's a visual check only: the real simulation (with gouge and collision checks) is unchanged.

const VERTEX = `#version 300 es
layout(location=0) in vec4 start;   // xyz + time the move starts
layout(location=1) in vec4 endPt;   // xyz + time the move ends
layout(location=2) in vec4 profile; // radius, shape (0 flat, 1 ball/bull, 2 cone), tip radius, cone slope
uniform vec4 rect;
uniform float timeNow;
flat out vec3 a, b;
flat out vec4 tool;
out vec2 point;
void main() {
  a = start.xyz;
  b = mix(a, endPt.xyz, clamp((timeNow - start.w) / max(0.000001, endPt.w - start.w), 0., 1.)); // partly done move
  tool = profile;
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  point = mix(min(a.xy, b.xy) - tool.x, max(a.xy, b.xy) + tool.x, corner);
  gl_Position = vec4(2. * (point - rect.xy) / rect.zw - 1., 0., 1.);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
flat in vec3 a, b;
flat in vec4 tool;
in vec2 point;
uniform vec2 limits; // stock bottom, stock top
out vec4 color;
void main() {
  vec2 v = b.xy - a.xy, offset = point - a.xy;
  float len2 = dot(v, v), u = len2 < 1e-12 ? 0. : clamp(dot(offset, v) / len2, 0., 1.);
  float rho = length(offset - u * v), r = tool.x;
  if (rho > r) discard;
  float z = mix(a.z, b.z, u);
  if (len2 < 1e-12) z = min(a.z, b.z);
  else if (tool.y == 0.) { // flat end: lowest point of the disc swept along a sloped move
    float t = dot(offset, v) / len2;
    vec2 normal = offset - t * v;
    float delta = sqrt(max(0., r * r - dot(normal, normal)) / len2);
    z = mix(a.z, b.z, clamp(t + (b.z < a.z ? delta : -delta), 0., 1.));
  }
  if (tool.y == 1.) { float rc = tool.z, ds = max(0., rho - r + rc); z += rc - sqrt(max(0., rc * rc - ds * ds)); }
  if (tool.y == 2.) z += max(0., rho - tool.z) * tool.w;
  if (z >= limits.y) discard;
  float depth = clamp((z - limits.x) / max(0.00001, limits.y - limits.x), 0., 1.);
  gl_FragDepth = depth;
  vec3 shade = mix(vec3(.025, .14, .21), vec3(.32, .91, .79), sqrt(depth));
  color = vec4(z < limits.x ? vec3(.035, .066, .09) : shade, 1.);
}`;

function compile(gl) {
  const program = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    gl.attachShader(program, sh); gl.deleteShader(sh);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  return program;
}

// One instance per cutting move: start, end, tool profile (12 floats).
function packMoves(tl, stock) {
  const data = new Float32Array(tl.length * 12);
  let count = 0;
  for (let k = 0; k < tl.length; k++) {
    const seg = tl.seg(k);
    if (!seg.cut || Math.min(seg.a[2], seg.b[2]) >= stock.zmax) continue;
    const tool = tl.entries[seg.ei].tool, r = tool.diameter / 2;
    const curved = ['ball', 'bull'].includes(tool.type), cone = ['spot', 'drill', 'vbit', 'chamfer'].includes(tool.type);
    const shape = curved ? 1 : cone ? 2 : 0;
    const tip = curved ? (tool.type === 'ball' ? r : Math.min(r, tool.cornerRadius || 0)) : (tool.tipDiameter || 0) / 2;
    const slope = 1 / Math.tan((tool.angle || (tool.type === 'drill' ? 118 : 90)) * Math.PI / 360);
    data.set([...seg.a, seg.t0, ...seg.b, seg.t1, r, shape, tip, slope], count++ * 12);
  }
  return { data, count };
}

// tl: a Timeline (cam/stockcore.js) of the operations to show; stock: the stock box.
export function stockReplay(tl, stock, fmtTime) {
  const box = document.createElement('dialog');
  box.className = 'stock-film';
  box.innerHTML = `<header><b>GPU replay</b><button type="button">Close</button></header><canvas></canvas>
    <div><button type="button">Play</button><input type="range" min="0" max="10000" value="10000" aria-label="Replay position"><output></output></div>
    <p>Top view. Grey is uncut stock, teal is cut (darker is deeper). A quick visual preview only: use Simulate for gouge and collision checks.</p>`;
  const canvas = box.querySelector('canvas'), slider = box.querySelector('input'), play = box.querySelector('div button');
  const gl = canvas.getContext('webgl2', { antialias: false, depth: true, alpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('This computer’s graphics don’t support WebGL2. Use Simulate instead.');
  let frame = 0;
  const dispose = () => { cancelAnimationFrame(frame); gl.getExtension('WEBGL_lose_context')?.loseContext(); box.remove(); };
  try {
    const w = stock.xmax - stock.xmin, h = stock.ymax - stock.ymin, scale = 1400 / Math.max(w, h);
    canvas.width = Math.max(1, Math.round(w * scale)); canvas.height = Math.max(1, Math.round(h * scale));
    gl.viewport(0, 0, canvas.width, canvas.height);
    const program = compile(gl);
    gl.useProgram(program);
    gl.uniform4f(gl.getUniformLocation(program, 'rect'), stock.xmin, stock.ymin, w, h);
    gl.uniform2f(gl.getUniformLocation(program, 'limits'), stock.zmin, stock.zmax);
    const time = gl.getUniformLocation(program, 'timeNow');
    const { data, count } = packMoves(tl, stock);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * 12), gl.STATIC_DRAW);
    for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 48, 16 * i); gl.vertexAttribDivisor(i, 1); }
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.clearColor(0.36, 0.43, 0.49, 1);
    const paint = () => {
      const t = tl.total * slider.value / 10000;
      let lo = 0, hi = count; // moves are in time order: draw the ones that have started
      while (lo < hi) { const mid = (lo + hi) >> 1; if (data[12 * mid + 3] <= t) lo = mid + 1; else hi = mid; }
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform1f(time, t);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, lo);
      box.querySelector('output').textContent = `${fmtTime(t)} / ${fmtTime(tl.total)}`;
    };
    const pause = () => { cancelAnimationFrame(frame); frame = 0; play.textContent = 'Play'; };
    play.onclick = () => {
      if (frame) return pause();
      if (+slider.value === 10000) slider.value = 0;
      const start = performance.now() - Number(slider.value) * 1.5; // whole job plays in 15 s
      play.textContent = 'Pause';
      const tick = now => { slider.value = Math.min(10000, (now - start) / 1.5); paint(); if (+slider.value >= 10000) pause(); else frame = requestAnimationFrame(tick); };
      frame = requestAnimationFrame(tick);
    };
    slider.oninput = () => { pause(); paint(); };
    box.querySelector('header button').onclick = () => box.close();
    box.onclose = dispose;
    document.body.append(box); box.showModal(); paint();
    if (gl.getError() !== gl.NO_ERROR) throw new Error('GPU replay failed. Use Simulate instead.');
  } catch (err) { dispose(); throw err; }
}
