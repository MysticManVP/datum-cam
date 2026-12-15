// Generates samples/test-bracket.stl: a harder test part than the demo, with exact vertical walls and true circles.
//   120 × 80 × 30 mm block with rounded corners, a 36 mm freeform dome on top (up to Z 36),
//   a deep rounded pocket with a round island, a slot, a lower shoulder with four blind tapped holes,
//   a counterbored through hole, four through holes, and two small pockets 1.2 mm apart (thin wall).
// With --demo it writes assets/demo/bracket.stl instead: the 80 × 56 × 20 mm demo part in the app.
// Run: node scripts/make-test-part.mjs [--demo]
import fs from 'node:fs';
import * as THREE from 'three';
import { SCALE, boolOp, rectPath, diskPath, splitRegion, toMM } from '../public/js/cam/slice.js';

const TOL = 0.004; // circle facet tolerance (mm)

// ---- 2D shapes (Clipper integer paths)
function roundRect(x0, y0, x1, y1, r) {
  const core = [rectPath(x0 + r, y0, x1 - r, y1), rectPath(x0, y0 + r, x1, y1 - r)];
  const corners = [[x0 + r, y0 + r], [x1 - r, y0 + r], [x1 - r, y1 - r], [x0 + r, y1 - r]].map(([x, y]) => diskPath(x, y, r, TOL));
  return boolOp('union', [...core, ...corners]);
}
function slot(x, y0, y1, w) { return boolOp('union', [rectPath(x - w / 2, y0, x + w / 2, y1), diskPath(x, y0, w / 2, TOL), diskPath(x, y1, w / 2, TOL)]); }
const disk = (x, y, r) => [diskPath(x, y, r, TOL)];

// ---- paint regions of constant height (later features override earlier ones; z = 0 removes material)
let regions = [];
function paint(shape, z, tag) {
  const inside = regions.length ? boolOp('inter', shape, boolOp('union', regions.flatMap(r => r.paths))) : shape; // only on the part
  regions = regions.map(r => ({ ...r, paths: boolOp('diff', r.paths, shape) })).filter(r => r.paths.length);
  if (z > 0 && inside.length) regions.push({ paths: inside, z, tag });
}
// two parts from the same kit: the demo in the app (small, machines cleanly with the default tools) and the taller test bracket
const demo = process.argv.includes('--demo');
const [W, L, TOP] = demo ? [80, 56, 16] : [120, 80, 30];
const DOME = demo ? { x: 27, y: 8, r: 7, h: 4 } : { x: 50, y: 11, r: 9, h: 6 };
if (demo) {
  paint(roundRect(0, 0, W, L, 5), TOP, 'top');
  paint(boolOp('inter', [rectPath(62, -1, W + 1, L + 1)], roundRect(0, 0, W, L, 5)), 11, 'shoulder');
  paint(roundRect(10, 16, 44, 40, 4), 8, 'pocket');
  paint(disk(27, 28, 5), 13, 'island');
  paint(slot(53, 12, 44, 7), 11, 'slot');
  paint(roundRect(10, 44, 20, 52, 2), 12, 'pocketA');
  paint(roundRect(21.2, 44, 31.2, 52, 2), 12, 'pocketB');      // 1.2 mm wall to pocket A
  paint(disk(71, 42, 6), 7, 'counterbore');
  paint(disk(71, 42, 3.3), 0);                                  // Ø6.6 through
  for (const [x, y] of [[67, 10], [75, 10], [67, 20], [75, 20]]) paint(disk(x, y, 2.1), 3, 'tapped'); // Ø4.2 blind (M5), 8 deep
  for (const [x, y] of [[5.5, 5.5], [44, 6], [5.5, 50.5], [44, 50]]) paint(disk(x, y, 2.75), 0);    // Ø5.5 through
} else {
  paint(roundRect(0, 0, W, L, 6), TOP, 'top');
  paint(boolOp('inter', [rectPath(96, -1, W + 1, L + 1)], roundRect(0, 0, W, L, 6)), 20, 'shoulder');
  paint(roundRect(15, 23, 65, 57, 6), 16, 'pocket');
  paint(disk(40, 40, 7), 26, 'island');
  paint(slot(78, 12, 68, 8), 22, 'slot');
  paint(roundRect(12, 62, 24, 74, 2), 24, 'pocketA');
  paint(roundRect(25.2, 62, 37.2, 74, 2), 24, 'pocketB');       // 1.2 mm wall to pocket A
  paint(disk(108, 60, 8), 14, 'counterbore');
  paint(disk(108, 60, 4.5), 0);                                    // through
  for (const [x, y] of [[104, 12], [112, 12], [104, 26], [112, 26]]) paint(disk(x, y, 2.1), 10, 'tapped'); // Ø4.2 blind, 10 deep
  for (const [x, y] of [[7, 7], [88, 7], [88, 73], [7, 50]]) paint(disk(x, y, 3.3), 0);             // Ø6.6 through
}
paint(disk(DOME.x, DOME.y, DOME.r), TOP, 'dome');                // flush at its edge, freeform inside

// ---- mesh
const tris = [];
const add = (a, b, c) => tris.push([a, b, c]);
const v2 = p => p.map(([x, y]) => new THREE.Vector2(x, y));
function cap(paths, z, up) {
  for (const piece of splitRegion(paths)) {
    const [outer, ...holes] = piece.paths.map(toMM);
    const pts = [outer, ...holes].flat();
    for (const f of THREE.ShapeUtils.triangulateShape(v2(outer), holes.map(v2))) {
      let [a, b, c] = f.map(i => [pts[i][0], pts[i][1], z]);
      const nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if ((nz > 0) !== up) [b, c] = [c, b];
      add(a, b, c);
    }
  }
}
// flat tops (the dome gets its own surface)
for (const r of regions) if (r.tag !== 'dome') cap(r.paths, r.z, true);
// bottom
cap(boolOp('union', regions.flatMap(r => r.paths)), 0, false);
// walls: the boundary of "material at or above level k", from the next level down up to level k
const levels = [...new Set(regions.map(r => r.z))].sort((a, b) => a - b);
levels.forEach((z, k) => {
  const below = k ? levels[k - 1] : 0;
  const set = boolOp('union', regions.filter(r => r.z >= z).flatMap(r => r.paths));
  for (const loop of set.map(toMM)) for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    add([a[0], a[1], below], [b[0], b[1], below], [b[0], b[1], z]);
    add([a[0], a[1], below], [b[0], b[1], z], [a[0], a[1], z]);
  }
});
// freeform dome: polar grid whose outer ring is exactly the dome's boundary polygon
const ring = diskPath(DOME.x, DOME.y, DOME.r, TOL).map(p => [p.X / SCALE, p.Y / SCALE]);
const n = ring.length, rings = 40;
const domeZ = (t, a) => TOP + DOME.h * (1 - t * t) * (1 + 0.18 * t * Math.sin(3 * a)); // t: 0 centre .. 1 edge
const at = (k, j) => {
  if (k === rings) return [...ring[j % n], TOP];
  const t = k / rings, a = 2 * Math.PI * (j % n) / n;
  return [DOME.x + DOME.r * t * Math.cos(a), DOME.y + DOME.r * t * Math.sin(a), domeZ(t, a)];
};
for (let k = 0; k < rings; k++) for (let j = 0; j < n; j++) {
  if (k === 0) { add(at(0, 0), at(1, j), at(1, j + 1)); continue; }
  add(at(k, j), at(k + 1, j), at(k + 1, j + 1));
  add(at(k, j), at(k + 1, j + 1), at(k, j + 1));
}

// ---- binary STL
const buf = Buffer.alloc(84 + tris.length * 50);
buf.write(demo ? 'Datum CAM demo bracket' : 'Datum CAM test bracket', 0);
buf.writeUInt32LE(tris.length, 80);
tris.forEach((t, i) => {
  const o = 84 + i * 50;
  const [a, b, c] = t, u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], len = Math.hypot(...nrm) || 1;
  nrm.forEach((x, k) => buf.writeFloatLE(x / len, o + k * 4));
  t.flat().forEach((x, k) => buf.writeFloatLE(x, o + 12 + k * 4));
});
const file = demo ? 'assets/demo/bracket.stl' : 'samples/test-bracket.stl';
if (!demo) fs.mkdirSync('samples', { recursive: true });
fs.writeFileSync(file, buf);
console.log(`${file}: ${tris.length} triangles, levels ${levels.join(', ')}, dome to Z ${TOP + DOME.h}`);
