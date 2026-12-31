// Walls cut by an earlier setup stay as smooth in the next one: a plate with rounded corners, seen the same way up, turned
// over, with stock of another size (so other cells), and after this side faced away the skin that was left.
// Run: node test/carrywall.test.mjs
import assert from 'node:assert/strict';
import { between } from '../public/js/cam/carryover.js';
import { SimJob } from '../public/js/cam/simjob.js';
import { buildChunk, buildWalls } from '../public/js/cam/stockmesh.js';
import { stockEdges } from '../public/js/display/simedges.js';

const W = 60, L = 40, T = 10, R = 8, tool = { type: 'flat', diameter: 6, fluteLength: 30, stickout: 50 };
const stock1 = { xmin: -8, ymin: -9, zmin: -2, xmax: W + 10, ymax: L + 8, zmax: T };
function outline(z) { // round the plate, 3 mm out
  const m = [0, R, -3, 40, 2, R, -3, z];
  for (const [cx, cy, a0] of [[W - R, R, -90], [W - R, L - R, 0], [R, L - R, 90], [R, R, 180]]) for (let q = 0; q <= 24; q++) { const a = (a0 + q * 3.75) * Math.PI / 180; m.push(1, cx + (R + 3) * Math.cos(a), cy + (R + 3) * Math.sin(a), z); }
  m.push(1, R, -3, z, 0, R, -3, 40); return new Float32Array(m);
}
// how far a point is from the outline of the plate, and the direction out of it
const from = (x, y) => { const cx = Math.max(R, Math.min(W - R, x)), cy = Math.max(R, Math.min(L - R, y)), d = Math.hypot(x - cx, y - cy); return { off: d - R, out: [(x - cx) / d, (y - cy) / d] }; };
const face = z => { const m = [0, -12, -12, 40, 2, -12, -12, z]; for (let y = -12, s = 0; y <= L + 12; y += 4, s++) m.push(1, s % 2 ? W + 14 : -14, y, z, 1, s % 2 ? -14 : W + 14, y, z); return new Float32Array(m); };
const loops = [[[0, 0], [W, 0], [W, L], [0, L]]];

for (const [name, to, stock, cutTo, faced, cells] of [
  ['same way up, other cells', [0, 0, 0], { xmin: -1, ymin: -1, zmin: -2, xmax: W + 1, ymax: L + 1, zmax: T }, -2, null, 200000],
  ['same way up, bigger cells', [0, 0, 0], { ...stock1 }, -2, null, 70000],
  ['turned over, cut right through', [0, 180, 0], { xmin: -10, ymin: -9, zmin: 0, xmax: W + 8, ymax: L + 8, zmax: T + 2 }, -2, null, 200000],
  ['turned over, the part\'s own size', [0, 180, 0], { xmin: 0, ymin: 0, zmin: 0, xmax: W, ymax: L, zmax: T + 2 }, -2, null, 200000],
  ['turned over, skin faced away', [0, 180, 0], { xmin: -10, ymin: -9, zmin: 0, xmax: W + 8, ymax: L + 8, zmax: T + 2 }, -0.5, T, 200000],
]) {
  const rel = between([0, 0, 0], to, [W, L, T]);
  const carry = [{ stock: stock1, M: rel.M, t: rel.t, ops: [{ tool, moves: outline(cutTo) }], only: { loops } }];
  const entries = faced === null ? [] : [{ op: { id: 'f', type: 'face', name: 'f' }, tool, moves: face(faced), feeds: { feed: 1000, plunge: 300 } }];
  const j = new SimJob({ stock, carry, entries, maxCells: cells, memory: entries.length ? 1e8 : 0 }, new Float32Array(0)); while (!j.run(1000));
  if (entries.length) { j.seek(0); j.seek(j.tl.total); } // back and forth: the walls must come back too
  const c = j.core; let worst = 0, turned = 0, count = 0;
  for (let b = 0; b < c.cy; b++) for (let a = 0; a < c.cx; a++) {
    const top = buildChunk(c, a, b); if (top.empty) continue;
    for (const k of [top, top.below]) if (k) for (let t = 0; t < k.idx.length; t += 3) {
      const V = [0, 1, 2].map(e => k.idx[t + e]), z = V.map(v => k.pos[3 * v + 2]);
      if (Math.max(...z) - Math.min(...z) < 5) continue;
      for (const v of V) {
        const { off, out } = from(k.pos[3 * v], k.pos[3 * v + 1]); if (off > 3) continue; // (the frame round the plate)
        worst = Math.max(worst, Math.abs(off)); count++;
        const nx = k.nor[4 * v], ny = k.nor[4 * v + 1], l = Math.hypot(nx, ny);
        if (l > 25000) turned = Math.max(turned, Math.acos(Math.min(1, (nx * out[0] + ny * out[1]) / l)) * 180 / Math.PI);
      }
    }
  }
  buildWalls(c);
  const e = stockEdges(c); let round = 0;
  for (let q = 0; q < e.length; q += 6) { const x = (e[q] + e[q + 3]) / 2, y = (e[q + 1] + e[q + 4]) / 2; if ((x < R - 1 || x > W - R + 1) && (y < R - 1 || y > L - R + 1) && Math.abs(from(x, y).off) < 0.05) round += Math.hypot(e[q + 3] - e[q], e[q + 4] - e[q + 1]); }
  console.log(`${name}: cells ${c.rx.toFixed(3)} mm, ${count} wall points, off by ${worst.toFixed(4)} mm, shading ${turned.toFixed(1)}°, ${round.toFixed(0)} mm of edge line round the corners`);
  if (!process.env.LOOK) { assert(count > 1000, 'the wall was found'); assert(worst < 0.03, 'wall points on the true outline'); assert(turned < 3, 'smooth shading'); assert(round > 40, 'edge lines follow the corners'); }
}
console.log('walls from earlier setups: all checks passed');
