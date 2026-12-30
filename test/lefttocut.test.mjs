// A later setup works from what the earlier ones left: the toolpath worker's stock, and what is left to cut from this side.
// Run: node test/lefttocut.test.mjs
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { between } from '../public/js/cam/carryover.js';

let reply; globalThis.self = { postMessage: m => { reply = m; } }; await import('../public/js/cam/worker.js');
const call = m => { self.onmessage({ data: { id: 1, ...m } }); if (!reply.ok) throw new Error(reply.error); return reply; };
const ok = m => console.log('ok   ' + m), near = (a, b, m, tol = 0.05) => assert.ok(Math.abs(a - b) <= tol, `${m}: ${a}, expected ${b}`);

// ---- the real case: a 15.875 plate in a 25.4 block, 1 mm over it and 8.525 under it, first one side, then turned over about Y
const W = 60, L = 40, T = 15.875, HOLES = [[45, 10], [45, 30]];
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const slab = (z0, z1, openings) => {
  const s = new THREE.Shape(rect(0, 0, W, L).map(p => new THREE.Vector2(...p)));
  for (const o of openings) s.holes.push(new THREE.Path(o.map(p => new THREE.Vector2(...p))));
  const g = new THREE.ExtrudeGeometry(s, { depth: z1 - z0, bevelEnabled: false }).attributes.position.array, out = [];
  for (let i = 0; i < g.length; i += 3) out.push(g[i], g[i + 1], g[i + 2] + z0);
  return out;
};
const circle = ([x, y], r = 3) => Array.from({ length: 64 }, (_, i) => [x + r * Math.cos(i * Math.PI / 32), y + r * Math.sin(i * Math.PI / 32)]);
// top pocket 8..32 down to 4.875; optionally a pocket from below at 34..42 up to 6
const plate = below => { const h = HOLES.map(p => circle(p)); return below ? [...slab(0, 4, [...h, rect(12, 12, 30, 28)]), ...slab(4, 4.875, h), ...slab(4.875, T, [...h, rect(8, 8, 32, 32)])] : [...slab(0, 4.875, h), ...slab(4.875, T, [...h, rect(8, 8, 32, 32)])]; };
const over = t => { const o = new Float32Array(t.length); for (let i = 0; i < t.length; i += 9) for (const [a, b] of [[0, 0], [1, 2], [2, 1]]) { o[i + 3 * a] = W - t[i + 3 * b]; o[i + 3 * a + 1] = t[i + 3 * b + 1]; o[i + 3 * a + 2] = T - t[i + 3 * b + 2]; } return o; };
const bounds = { xmin: 0, ymin: 0, zmin: 0, xmax: W, ymax: L, zmax: T };
const stock1 = { xmin: -15, xmax: W + 25, ymin: -20, ymax: L + 20, zmin: T + 1 - 25.4, zmax: T + 1 }, stock2 = { ...stock1, xmin: -25, xmax: W + 15, zmin: -1, zmax: T - stock1.zmin };
const mill = { type: 'flat', diameter: 8, number: 1, fluteLength: 25, stickout: 40, shankDiameter: 8, flutes: 2 }, drill = { ...mill, type: 'flat', diameter: 6 };

const up = 40;
function clear(x0, x1, y0, y1, z) { const m = []; for (let y = y0 + 4; ; y = Math.min(y1 - 4, y + 4)) { m.push(0, x0 + 4, y, up, 2, x0 + 4, y, z, 1, x1 - 4, y, z, 0, x1 - 4, y, up); if (y >= y1 - 4 - 1e-9) break; } return new Float32Array(m); }
function round(z, tabs) { // once round the outside; 4 tabs 6 wide and 2 high
  const m = [0, -4, -4, up, 2, -4, -4, z], hop = (x0, y0, x1, y1) => {
    const n = Math.hypot(x1 - x0, y1 - y0), at = d => [x0 + (x1 - x0) * d / n, y0 + (y1 - y0) * d / n], a = n / 2 - 7, b = n / 2 + 7;
    if (tabs) m.push(1, ...at(a), z, 1, ...at(a), z + 2, 1, ...at(b), z + 2, 1, ...at(b), z); m.push(1, x1, y1, z);
  };
  hop(-4, -4, W + 4, -4); hop(W + 4, -4, W + 4, L + 4); hop(W + 4, L + 4, -4, L + 4); hop(-4, L + 4, -4, -4); m.push(0, -4, -4, up); return new Float32Array(m);
}
const drilled = z => new Float32Array(HOLES.flatMap(([x, y]) => [0, x, y, up, 2, x, y, z, 0, x, y, up]));
const face = clear(-10, W + 10, -10, L + 10, T), pocket = clear(8, 32, 8, 32, 4.875), cutOut = round(0, true);
const rel = between([0, 0, 0], [0, 180, 0], [W, L, T]);
const from1 = ops => [{ stock: stock1, M: rel.M, t: rel.t, ops }];
const load = below => call({ cmd: 'setModel', tris: over(plate(below)), bounds });
const mm = (tool, ...paths) => paths.map(moves => ({ tool, moves }));

load(false);
// ---- the answer when the carried stock is not known yet
assert.equal(call({ cmd: 'stockReset', stock: stock2, carryKey: 'a' }).need, true); assert.equal(call({ cmd: 'leftToCut', stock: stock2, carryKey: 'a' }).need, true);
const all = from1([...mm(mill, face, pocket, cutOut), ...mm(drill, drilled(-1))]);
let r = call({ cmd: 'leftToCut', stock: stock2, carryKey: 'a', carry: all }).left; console.log(JSON.stringify(r));
near(r.top, 8.525, 'raw stock over the part'); assert.equal(r.outside, true); assert.equal(r.floor, null); assert.equal(r.holes.length, 2); assert.ok(r.holes.every(h => h.done)); assert.equal(r.nothing, false);
assert.ok(!call({ cmd: 'stockReset', stock: stock2, carryKey: 'a' }).need, 'known now');
ok('turned over: only the 8.5 mm skin is left; tabs, pocket and holes are done');

r = call({ cmd: 'leftToCut', stock: stock2, carryKey: 'b', carry: from1([...mm(mill, face, pocket), ...mm(drill, drilled(T - 0.5))]) }).left; console.log(JSON.stringify(r));
assert.equal(r.outside, false); assert.ok(r.holes.every(h => !h.done), 'a spotted hole is not a drilled hole');
r = call({ cmd: 'leftToCut', stock: stock2 }).left; assert.equal(r.outside, false); near(r.top, 8.525, 'first side'); assert.equal(r.nothing, false);
ok('outside not cut, holes only spotted, and a fresh block');

{ // everything done: the skin was faced off in a second setup, seen again in a third one the same way up
  const s3 = [...all, { stock: stock2, M: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0], ops: mm(mill, clear(-10, W + 10, -10, L + 10, T)) }];
  r = call({ cmd: 'leftToCut', stock: stock2, carryKey: 'c', carry: s3 }).left; console.log(JSON.stringify(r)); assert.equal(r.nothing, true);
  ok('nothing left');
}

load(true);
r = call({ cmd: 'leftToCut', stock: stock2, carryKey: 'a', carry: all }).left; console.log(JSON.stringify(r));
near(r.floor, T - 4, 'the pocket on this side'); assert.equal(r.outside, true);
ok('a pocket on this side is found, at its own depth');

// ---- toolpaths: what is cut already is air, and rapids keep clear of old walls
load(false);
const heights = pts => call({ cmd: 'stockHeights', points: pts }).z, reset = () => call({ cmd: 'stockReset', stock: stock2, carryKey: 'a', carry: all });
const slot = [W + 4, L / 4];
reset(); near(heights([[30, 20]])[0], T + 8.525, 'raw top'); near(heights([slot])[0], T + 8.525, 'a skin closes the slot');
call({ cmd: 'stockApply', moves: clear(-10, W + 10, -10, L + 10, T), tool: mill });
assert.ok(heights([slot])[0] < -1e5, 'faced: the slot is open'); assert.ok(heights([[W - 45, 10]])[0] < -1e5, 'and so is the hole'); near(heights([[W - 20, 20]])[0], T, 'over the pocket of side 1 its floor is left');
const again = clear(-6, W + 6, -6, L + 6, T + 0.1); // (a pass that only skims the surface, or runs right beside standing stock, always counts as a cut)
assert.ok(call({ cmd: 'stockApply', moves: again.slice(), tool: mill, trim: true }).removedRuns > 0, 'faced twice: air');
const drop = new Float32Array([0, W - 45, 10, up, 2, W - 45, 10, 2, 0, W - 45, 10, up]); // down a finished hole with a thin cutter
assert.equal(call({ cmd: 'stockApply', moves: drop, tool: { ...mill, diameter: 3 }, trim: true }).moves.filter((_, i) => i % 4 === 3).some(z => z < 10), false, 'nothing to cut in an open hole');
{ // a rapid down into the slot right beside its wall: the cutter would only just fit, so it goes down at cutting speed
  const down = new Float32Array([0, W + 4, 10, up, 0, W + 4, 10, 5, 1, W + 4, 14, 5, 0, W + 4, 14, up]);
  const m = call({ cmd: 'stockApply', moves: down, tool: mill, ramp: 3 }).moves; let z = up, fast = up;
  for (let i = 0; i < m.length; i += 4) { if (m[i] === 0 && m[i + 3] < z) fast = Math.min(fast, m[i + 3]); z = m[i + 3]; }
  assert.ok(fast >= T, `no rapid below the top beside an old wall: ${fast}`);
}
call({ cmd: 'stockReset', stock: stock2 }); near(heights([slot])[0], T + 8.525, 'without earlier setups: a full block');
ok('toolpaths see the earlier cuts');

const tm = performance.now(); call({ cmd: 'stockReset', stock: stock2, carryKey: 'd', carry: all }); console.log(`carried stock worked out in ${Math.round(performance.now() - tm)} ms`);
console.log('All left-to-cut tests passed.');
