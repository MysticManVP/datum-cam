// Exact shapes from CAD faces, and which sides a part has to be cut from.
// Run: node test/partshape.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { exactShapes, uprightHoles, withExactHoles, insideCorners } from '../public/js/cam/cadfeatures.js';
import { sideCover, pickSides, SIDES } from '../public/js/cam/sides.js';

// a small solid modeller: quads and cylinder walls, each with its own face id, normals pointing out of the material
const make = () => {
  const T = [], F = []; let id = 0;
  const tri = (a, b, c) => { T.push(...a, ...b, ...c); F.push(id); };
  return { T, F,
    quad(a, b, c, d) { tri(a, b, c); tri(a, c, d); id++; },
    // wall of a hole (hollow) along an axis: at(angle, t) gives the point
    wall(at, a0, a1, hollow, n = 24) { for (let i = 0; i < n; i++) { const p = a0 + (a1 - a0) * i / n, q = a0 + (a1 - a0) * (i + 1) / n, A = at(p, 0), B = at(q, 0), C = at(q, 1), D = at(p, 1); if (hollow) { tri(A, C, B); tri(A, D, C); } else { tri(A, B, C); tri(A, C, D); } } id++; } };
};
const box = (m, x0, y0, z0, x1, y1, z1, skip = '') => {
  if (!skip.includes('T')) m.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
  if (!skip.includes('B')) m.quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]);
  if (!skip.includes('F')) m.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  if (!skip.includes('K')) m.quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]);
  if (!skip.includes('L')) m.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
  if (!skip.includes('R')) m.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
};
const B = { xmin: 0, ymin: 0, zmin: 0, xmax: 40, ymax: 30, zmax: 20 };

// --- cylinders: a hole in two halves, a cross hole, a boss, a rounded inside corner, a cone
{
  const m = make(), P = Math.PI, up = (cx, cy, r, z0, z1) => (a, t) => [cx + r * Math.cos(a), cy + r * Math.sin(a), z0 + (z1 - z0) * t];
  m.wall(up(10, 10, 3.3, 5, 20), 0, P, true); m.wall(up(10, 10, 3.3, 5, 20), P, 2 * P, true);
  m.wall((a, t) => [40 * t, 15 + 2.5 * Math.cos(a), 10 + 2.5 * Math.sin(a)], 0, 2 * P, true);
  m.wall(up(30, 20, 4, 10, 20), 0, 2 * P, false);
  m.wall(up(25, 8, 1.5, 12, 20), 0, P / 2, true);
  m.wall((a, t) => { const r = 5 - 2 * t; return [20 + r * Math.cos(a), 25 + r * Math.sin(a), 20 - 2 * t]; }, 0, 2 * P, true, 90);
  const s = exactShapes(m.T, m.F), c = s.cylinders;
  assert.equal(c.length, 4);
  const hole = c.find(x => x.r === 3.3); assert.deepEqual([hole.hollow, hole.sweep, hole.from, hole.to, hole.axis], [true, 360, 5, 20, [0, 0, 1]]);
  assert.ok(Math.hypot(hole.point[0] - 10, hole.point[1] - 10) < 1e-6, 'halves joined, exact centre');
  const cross = c.find(x => x.r === 2.5); assert.deepEqual([cross.axis, cross.hollow, cross.from, cross.to], [[1, 0, 0], true, 0, 40]);
  assert.equal(c.find(x => x.r === 4).hollow, false, 'a boss is not a hole');
  assert.deepEqual(insideCorners(s).map(x => [x.r, x.height]), [[1.5, 8]]);
  assert.equal(s.cones.length, 1); assert.ok(Math.abs(s.cones[0].half - 45) < 0.6);
  const up1 = uprightHoles(s, B, () => 5); assert.deepEqual([up1.length, up1[0].diameter, up1[0].bottom, up1[0].top, up1[0].through], [1, 6.6, 5, 20, false]);
  assert.equal(uprightHoles(s, B, () => 20).length, 0, 'covered from above');
  // a grid reading (a little off) is corrected; one it missed is added; other holes stay
  const fixed = withExactHoles([{ x: 10.05, y: 9.96, diameter: 6.42, top: 20, bottom: 5.1, depth: 14.9, through: false }, { x: 35, y: 5, diameter: 4, top: 20, bottom: 0, depth: 20, through: true }], up1);
  assert.deepEqual(fixed.map(h => [h.diameter, h.bottom, !!h.exact]), [[4, 0, false], [6.6, 5, true]]);
  assert.equal(withExactHoles([], up1).length, 1);
}

// --- sides
const plan = (m, first = 0, o) => pickSides(sideCover(Float32Array.from(m.T), B, { samples: 8000, ...o }), first);
{ // a plain block with a pocket from above: one side. The flat underside is the stock's own face
  const m = make(); box(m, 0, 0, 0, 40, 30, 20, 'T');
  m.quad([0, 0, 20], [40, 0, 20], [40, 8, 20], [0, 8, 20]); m.quad([0, 22, 20], [40, 22, 20], [40, 30, 20], [0, 30, 20]); m.quad([0, 8, 20], [10, 8, 20], [10, 22, 20], [0, 22, 20]); m.quad([30, 8, 20], [40, 8, 20], [40, 22, 20], [30, 22, 20]);
  m.quad([10, 8, 12], [30, 8, 12], [30, 22, 12], [10, 22, 12]); // floor, and walls facing inward
  m.quad([10, 8, 12], [10, 8, 20], [30, 8, 20], [30, 8, 12]); m.quad([10, 22, 12], [30, 22, 12], [30, 22, 20], [10, 22, 20]); m.quad([10, 8, 12], [10, 22, 12], [10, 22, 20], [10, 8, 20]); m.quad([30, 8, 12], [30, 8, 20], [30, 22, 20], [30, 22, 12]);
  const p = plan(m); assert.deepEqual([p.sides.map(s => s.id), p.reorient, p.missed], [['top'], false, null]);
  assert.deepEqual(plan(m, 0, { stockBottom: 2 }).sides.map(s => s.id), ['top', 'bottom'], 'stock under the part has to come off from below');
  // the same part imported upside down: say that turning it over does it in one
  const down = make(); for (let i = 0; i < m.T.length; i += 3) down.T.push(40 - m.T[i], m.T[i + 1], 20 - m.T[i + 2]);
  const d = plan(down); assert.deepEqual([d.sides.map(s => s.id), d.reorient], [['bottom'], true]);
}
{ // slots in the front: needs the front as well, and names the floor only the front reaches
  const m = make(); box(m, 0, 0, 0, 40, 30, 20, 'F');
  m.quad([0, 0, 0], [40, 0, 0], [40, 0, 5], [0, 0, 5]); m.quad([0, 0, 15], [40, 0, 15], [40, 0, 20], [0, 0, 20]); m.quad([0, 0, 5], [10, 0, 5], [10, 0, 15], [0, 0, 15]); m.quad([30, 0, 5], [40, 0, 5], [40, 0, 15], [30, 0, 15]);
  m.quad([10, 10, 5], [30, 10, 5], [30, 10, 15], [10, 10, 15]);
  m.quad([10, 0, 5], [30, 0, 5], [30, 10, 5], [10, 10, 5]); m.quad([10, 0, 15], [10, 10, 15], [30, 10, 15], [30, 0, 15]); m.quad([10, 0, 5], [10, 10, 5], [10, 10, 15], [10, 0, 15]); m.quad([30, 0, 5], [30, 0, 15], [30, 10, 15], [30, 10, 5]);
  const p = plan(m); assert.ok(p.sides.some(s => s.id === 'front'), JSON.stringify(p.sides.map(s => s.id)));
  const f = p.sides.find(s => s.id === 'front'); assert.ok(f.levels.some(l => Math.abs(l.z + 10) < 0.05 && l.area > 150), JSON.stringify(f.levels));
}
{ // a sealed cavity can't be reached from anywhere
  const m = make(); box(m, 0, 0, 0, 40, 30, 20); const c = make(); box(c, 10, 10, 8, 30, 20, 14); for (let i = 0; i < c.T.length; i += 9) m.T.push(...c.T.slice(i, i + 3), ...c.T.slice(i + 6, i + 9), ...c.T.slice(i + 3, i + 6));
  const p = plan(m); assert.ok(p.missed && p.missed.area > 500, JSON.stringify(p.missed)); assert.ok(Math.abs(p.missed.box[2][0] - 8) < 0.1);
}
for (const s of SIDES) { const d = s.to(...s.up); assert.ok(Math.abs(d[0]) + Math.abs(d[1]) < 1e-9 && d[2] === 1, s.id + ' really points up'); }

// --- a real STEP file, through the importer the app uses
const dir = 'node_modules/occt-import-js/test/testfiles/simple-basic-cube/cube.stp', any = fs.existsSync(dir) ? dir : 'node_modules/occt-import-js/test/testfiles/cax-if/as1-oc-214.stp';
if (fs.existsSync(any)) {
  const lib = await createRequire(import.meta.url)('occt-import-js')(), r = lib.ReadStepFile(new Uint8Array(fs.readFileSync(any)), { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0008, angularDeflection: 0.3 });
  assert.ok(r.success); let shapes = [];
  for (const m of r.meshes) { const P = m.attributes.position.array, I = m.index.array, T = [], F = []; for (let t = 0; t < I.length / 3; t++) { for (let k = 0; k < 3; k++) T.push(P[I[t * 3 + k] * 3], P[I[t * 3 + k] * 3 + 1], P[I[t * 3 + k] * 3 + 2]); F.push(m.brep_faces.findIndex(f => t >= f.first && t <= f.last)); } shapes.push(exactShapes(T, F)); }
  console.log('real STEP:', any.split('/').pop(), shapes.map(s => `${s.planes.length} planes, ${s.cylinders.map(c => `${c.hollow ? 'hole' : 'boss'} Ø${(c.r * 2).toFixed(3)}`).join(' ')}`).slice(0, 6).join(' | '));
  assert.ok(shapes.some(s => s.planes.length));
}
console.log('part shape tests passed');
