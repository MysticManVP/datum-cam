// Tall walls in the simulation look smooth: every corner of the wall triangles sits on the true wall, shading does not
// step from one straight toolpath piece to the next, and square corners stay sharp.
// Run: node test/simwall.test.mjs
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const root = pathToFileURL(path.resolve(process.env.DATUM_JS || 'public/js') + '/').href; // (another folder: compare two versions)
const { StockCore } = await import(root + 'cam/stockcore.js');
const { buildChunk } = await import(root + 'cam/stockmesh.js');

const stock = { xmin: -30, ymin: -30, zmin: 0, xmax: 30, ymax: 30, zmax: 30 };
function cut(type, loops) {
  const c = new StockCore(stock, 800000); c.setTool({ type, diameter: 6 });
  for (const loop of loops) for (const z of [20, 10, 4]) {
    c.last = null;
    for (let i = 1; i < loop.length; i++) c.segment([...loop[i - 1], z], [...loop[i], z]);
  }
  return c;
}
// straight pieces about 0.7 mm long, like a real toolpath
const circle = r => { const n = Math.ceil(2 * Math.PI * r / 0.7); return Array.from({ length: n + 1 }, (_, i) => [r * Math.cos(i / n * 2 * Math.PI), r * Math.sin(i / n * 2 * Math.PI)]); };
// the corners of all tall steep triangles near the wall: [x, y, nx, ny], and each face's own direction
function wall(c, near) {
  const verts = [], faces = [];
  for (let b = 0; b < c.cy; b++) for (let a = 0; a < c.cx; a++) {
    const k = buildChunk(c, a, b);
    for (let t = 0; t < (k.idx?.length || 0); t += 3) {
      const V = [0, 1, 2].map(e => k.idx[t + e]), P = V.map(v => [k.pos[3 * v], k.pos[3 * v + 1], k.pos[3 * v + 2]]), z = P.map(p => p[2]);
      if (Math.max(...z) - Math.min(...z) < 5 || !P.every(p => near(p[0], p[1]))) continue;
      V.forEach((v, e) => verts.push([P[e][0], P[e][1], k.nor[4 * v] / 32767, k.nor[4 * v + 1] / 32767]));
      const [u, w] = [1, 2].map(q => P[q].map((x, i) => x - P[0][i]));
      faces.push([(P[0][0] + P[1][0] + P[2][0]) / 3, (P[0][1] + P[1][1] + P[2][1]) / 3, u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2]]);
    }
  }
  assert(verts.length > 1000, 'the wall was found');
  return { verts, faces };
}
const angle = (nx, ny, x, y) => Math.abs(Math.atan2(nx * y - ny * x, nx * x + ny * y)) * 180 / Math.PI; // between two directions

// a round boss (cut from outside) and a round pocket wall (cut from inside)
for (const [name, type, R, path_, out] of [['boss, flat cutter', 'flat', 20, circle(23), 1], ['pocket, flat cutter', 'flat', 20, circle(17), -1], ['boss, ball cutter', 'ball', 20, circle(23), 1], ['pocket, ball cutter', 'ball', 20, circle(17), -1]]) {
  const { verts, faces } = wall(cut(type, [path_]), (x, y) => Math.abs(Math.hypot(x, y) - R) < 0.4);
  const radius = Math.max(...verts.map(v => Math.abs(Math.hypot(v[0], v[1]) - R)));
  const normal = Math.max(...verts.map(v => angle(v[2], v[3], out * v[0], out * v[1])));
  const face = Math.max(...faces.map(f => angle(f[2], f[3], out * f[0], out * f[1])));
  console.log(`${name}: radius off ${radius.toFixed(4)} mm, shading off ${normal.toFixed(2)}°, faces off ${face.toFixed(1)}°`);
  assert(radius < 0.012, 'wall corners on the circle');
  assert(normal < 0.4, 'shading follows the circle, not the straight toolpath pieces');
  assert(face < 3, 'no twisted faces');
}

// a square boss: flat sides, sharp corners
{
  const { verts } = wall(cut('flat', [[[-13, -13], [13, -13], [13, 13], [-13, 13], [-13, -13]]]), (x, y) => Math.max(Math.abs(x), Math.abs(y)) < 10.4);
  const off = Math.max(...verts.map(v => Math.abs(Math.max(Math.abs(v[0]), Math.abs(v[1])) - 10)));
  const turned = Math.max(...verts.map(v => Math.atan2(Math.min(Math.abs(v[2]), Math.abs(v[3])), Math.max(Math.abs(v[2]), Math.abs(v[3]))) * 180 / Math.PI));
  console.log(`square: sides off ${off.toFixed(4)} mm, shading turned at most ${turned.toFixed(2)}°`);
  assert(off < 0.005, 'sides straight');
  assert(turned < 1, 'no rounded shading at the corners');
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) assert(verts.some(v => Math.hypot(v[0] - 10 * sx, v[1] - 10 * sy) < 0.12), 'corner kept');
}

// the flat top and the floor are shaded flat right up to the wall: no teeth along the edge
{
  const c = cut('flat', [circle(23)]); let n = 0, tilt = 0;
  for (let b = 0; b < c.cy; b++) for (let a = 0; a < c.cx; a++) {
    const k = buildChunk(c, a, b);
    for (let t = 0; t < (k.idx?.length || 0); t += 3) {
      const V = [0, 1, 2].map(e => k.idx[t + e]), z = V.map(v => k.pos[3 * v + 2]);
      if (Math.max(...z) - Math.min(...z) > 1e-4) continue;
      for (const v of V) { n++; tilt = Math.max(tilt, 1 - k.nor[4 * v + 2] / 32767); }
    }
  }
  console.log(`flat faces: ${n} points, tilted at most ${tilt.toFixed(4)}`);
  assert(n > 1000 && tilt < 0.001, 'flat faces are shaded flat up to the wall');
}
console.log('simulation walls: all checks passed');
