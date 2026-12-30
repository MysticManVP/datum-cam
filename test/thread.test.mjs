// Thread milling: thread recognised from the hole size, cutter fit, radial passes, pitch per turn.
// Uses the test bracket (scripts/make-test-part.mjs): four Ø4.2 blind holes (M5), four Ø6.6 clearance holes.
// Run: node scripts/make-test-part.mjs && node test/thread.test.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { buildHeightmap } from '../public/js/cam/field.js';
import { runStrategy, resolveParams } from '../public/js/cam/strategies.js';
import { threadForHole, holeFitsTap } from '../public/js/cam/threads.js';
import { opDefaults } from '../public/js/ops.js';
import { DEFAULT_TOOLS } from '../public/js/tools.js';

// --- thread table
assert.deepEqual(threadForHole(4.2), { name: 'M5', major: 5, pitch: 0.8, drill: 4.2 });
assert.equal(threadForHole(5.02).name, 'M6');
assert.equal(threadForHole(8.5).name, 'M10');
assert.equal(threadForHole(6.6), null, 'a 6.6 mm clearance hole is not a tapped hole');
assert.equal(threadForHole(9), null);
for (const plain of [9.95, 10, 12.1, 5.2, 4]) assert.equal(threadForHole(plain), null, `a plain ${plain} mm hole is not a tapped hole`);
assert.equal(threadForHole(5.1, 'UNC').name, '1/4-20');
assert.equal(threadForHole(10.5, 'ISO metric fine').name, 'M12×1.5');
assert.ok(holeFitsTap(4.2, 5, 0.8) && !holeFitsTap(6.6, 5, 0.8) && holeFitsTap(6.8, 8, 1.25));

// --- on the bracket
const buf = fs.readFileSync('samples/test-bracket.stl'), n = buf.readUInt32LE(80);
const T = new Float32Array(n * 9);
for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) T[i * 9 + k] = buf.readFloatLE(84 + i * 50 + 12 + k * 4);
const part = { xmin: 0, ymin: 0, zmin: 0, xmax: 120, ymax: 80, zmax: 36 }, stock = { xmin: -2, ymin: -2, zmin: 0, xmax: 122, ymax: 82, zmax: 37 };
const H = buildHeightmap(T, { xmin: -12, ymin: -12, xmax: 132, ymax: 92 }, 0.15);
const run = (tool, params = {}) => {
  const warn = [], { q } = resolveParams('thread', { ...opDefaults('thread'), ...params }, tool, {});
  return { moves: runStrategy('thread', { H, tool, q, stock, part, warn, tris: T, holes: null, fixtures: [] }).moves, warn };
};
const mill = DEFAULT_TOOLS.find(t => t.name.startsWith('Ø3.2 thread mill'));
const { moves, warn } = run(mill);
// helix moves grouped by hole centre
const holes = new Map();
for (const m of moves.filter(m => m.t === 1)) {
  const key = [104, 112].find(x => Math.abs(m.x - x) < 4) + ',' + [12, 26].find(y => Math.abs(m.y - y) < 4);
  if (!key.includes('undefined')) { if (!holes.has(key)) holes.set(key, []); holes.get(key).push(m); }
}
assert.equal(holes.size, 4, 'threads the four M5 holes only');
assert.ok(warn.some(w => /Skipped 6 hole/.test(w)), 'skips the clearance holes and the counterbore: ' + warn.join(' | '));
for (const [key, ms] of holes) {
  const [cx, cy] = key.split(',').map(Number);
  const r = Math.max(...ms.map(m => Math.hypot(m.x - cx, m.y - cy)));
  assert.ok(Math.abs(r + mill.diameter / 2 - 2.5) < 0.01, `${key}: cuts to the M5 major diameter (got ${(2 * (r + 1.6)).toFixed(3)})`);
  const zs = ms.map(m => m.z);
  assert.ok(Math.max(...zs) <= 20 + 1e-6 && Math.min(...zs) >= 10 - 1e-6, `${key}: inside the hole (Z ${Math.min(...zs)}..${Math.max(...zs)})`);
  // one pitch per turn on the final radius
  const fin = ms.filter(m => Math.abs(Math.hypot(m.x - cx, m.y - cy) - r) < 1e-3);
  let turn = 0;
  for (let i = 1; i < fin.length; i++) turn += Math.atan2(fin[i].y - cy, fin[i].x - cx) - Math.atan2(fin[i - 1].y - cy, fin[i - 1].x - cx) + (Math.abs(Math.atan2(fin[i].y - cy, fin[i].x - cx) - Math.atan2(fin[i - 1].y - cy, fin[i - 1].x - cx)) > Math.PI ? -2 * Math.PI * Math.sign(Math.atan2(fin[i].y - cy, fin[i].x - cx) - Math.atan2(fin[i - 1].y - cy, fin[i - 1].x - cx)) : 0);
  assert.ok(turn > 0, 'right-hand internal thread: counter-clockwise going up (climb)');
}
// two radial passes plus a spring pass: three helices per hole
const plunges = moves.filter(m => m.t === 2).length;
assert.equal(plunges, 4 * 3, 'two radial passes and a spring pass per hole');
// a cutter that doesn't fit is never sent into the hole
const big = run(DEFAULT_TOOLS.find(t => t.name === 'M6 thread mill'));
assert.equal(big.moves.filter(m => m.t === 1).length, 0);
assert.ok(big.warn.some(w => /too big for the Ø4.2/.test(w)), big.warn.join(' | '));
// explicit size and pitch still work, on the holes that match it
const m6 = run(mill, { threadDia: 6, pitch: 1, holeSelect: 'all detected' });
assert.ok(m6.warn.length >= 0 && m6.moves.length);
// outside threads: always clockwise (climb), so right-hand goes down and left-hand goes up; the way in, out and to the
// next pass stays clear of the boss
for (const rightHand of [true, false]) {
  const D = 14, pitch = 1.5, h = { x: 40, y: 40, diameter: D, top: 20, bottom: 8, through: false }, w = [];
  const { q } = resolveParams('thread', { ...opDefaults('thread'), internal: false, threadDia: D, pitch, rightHand, holeSelect: 'all detected' }, mill, {});
  const ms = runStrategy('thread', { H, tool: mill, q, stock, part, warn: w, tris: T, holes: [h], fixtures: [] }).moves, R = mill.diameter / 2, r = D / 2 + R;
  let turn = 0, dz = 0, n = 0;
  for (let i = 1; i < ms.length; i++) {
    const a = ms[i - 1], b = ms[i], on = m => Math.abs(Math.hypot(m.x - h.x, m.y - h.y) - r) < 1e-3;
    for (let s = 0; s <= 20; s++) { // nowhere closer to the boss than the finished thread
      const x = a.x + (b.x - a.x) * s / 20 - h.x, y = a.y + (b.y - a.y) * s / 20 - h.y, z = a.z + (b.z - a.z) * s / 20;
      if (z < h.top - 1e-6) assert.ok(Math.hypot(x, y) > r - 0.02, `outside thread cuts into the boss at move ${i}: ${Math.hypot(x, y).toFixed(2)} < ${r}`);
    }
    if (b.t === 1 && a.t === 1 && on(a) && on(b)) { turn += Math.sign((a.x - h.x) * (b.y - h.y) - (a.y - h.y) * (b.x - h.x)); dz += b.z - a.z; n++; }
  }
  assert.ok(n > 100, 'finds the helix: ' + n + ' ' + w.join(' | '));
  assert.ok(turn < 0, 'clockwise outside = climb'); assert.equal(Math.sign(dz), rightHand ? -1 : 1, (rightHand ? 'right' : 'left') + '-hand outside thread');
}
console.log('thread milling tests passed');
