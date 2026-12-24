// Tabs only where stock is left to hold on to, and 2D contours that rough, finish and then step down.
// Run: node test/tabs.test.mjs
import assert from 'node:assert/strict';
import { opDefaults } from '../public/js/ops.js';
import { runStrategy, resolveParams } from '../public/js/cam/strategies.js';

const d = opDefaults('contour2d'), NEG = -1e9;
// a W x L x 12 plate, optionally with a W-40 x L-40 opening
function plate(W, L, hole) {
  const T = [], quad = (a, b, c, e) => T.push(...a, ...b, ...c, ...a, ...c, ...e), box = (x0, y0, x1, y1, out) => { const q = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; q.forEach((p, i) => { const n = q[(i + 1) % 4], a = [...p, 0], b = [...n, 0], c = [...n, 12], e = [...p, 12]; out ? quad(a, b, c, e) : quad(b, a, e, c); }); };
  const lid = (x0, y0, x1, y1) => { quad([x0, y0, 12], [x1, y0, 12], [x1, y1, 12], [x0, y1, 12]); quad([x0, y1, 0], [x1, y1, 0], [x1, y0, 0], [x0, y0, 0]); };
  box(0, 0, W, L, true);
  if (hole) { box(20, 20, W - 20, L - 20, false); lid(0, 0, W, 20); lid(0, L - 20, W, L); lid(0, 20, 20, L - 20); lid(W - 20, 20, W, L - 20); } else lid(0, 0, W, L);
  return Float32Array.from(T);
}
function run(params, { W = 80, L = 60, side = [20, 20, 20, 20], D = 6, hole = false, flute = 25, left = null, fixtures = [], H = false } = {}) {
  const tool = { type: 'flat', diameter: D, fluteLength: flute, stickout: 40, flutes: 2 }, stock = { xmin: -side[0], xmax: W + side[1], ymin: -side[2], ymax: L + side[3], zmin: 0, zmax: 12 };
  const ctx = { tris: plate(W, L, hole), tool, stock, part: { xmin: 0, ymin: 0, zmin: 0, xmax: W, ymax: L, zmax: 12 }, warn: [], fixtures };
  const grid = f => { const res = 0.4, x0 = stock.xmin - 10, y0 = stock.ymin - 10, nx = Math.ceil((W + side[0] + side[1] + 20) / res), ny = Math.ceil((L + side[2] + side[3] + 20) / res), data = new Float32Array(nx * ny); for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) data[j * nx + i] = f(x0 + i * res, y0 + j * res); return { x0, y0, res, nx, ny, data }; };
  const inStock = (x, y) => x >= stock.xmin && x <= stock.xmax && y >= stock.ymin && y <= stock.ymax, inHole = (x, y) => hole && x > 20 && x < W - 20 && y > 20 && y < L - 20;
  if (left) ctx.left = grid((x, y) => inStock(x, y) ? left(x, y) : NEG);
  if (H) ctx.H = grid((x, y) => x >= 0 && x <= W && y >= 0 && y <= L && !inHole(x, y) ? 12 : NEG);
  ctx.q = resolveParams('contour2d', { ...d, stepdown: 3, bottom: 0, springPasses: 0, ...params }, tool, { rigidity: 'rigid' }).q;
  const out = runStrategy('contour2d', ctx);
  return { passes: out.passes, tabs: ctx.tabs || [], warn: ctx.warn, W, L, D };
}
const on = (r, side) => r.tabs.filter(([x, y]) => ({ left: x < 0, right: x > r.W, front: y < 0, back: y > r.L })[side]).length;
const sides = r => ['left', 'right', 'front', 'back'].map(s => on(r, s));
const tabs = { tabs: true, tabCount: 4, tabWidth: 6, tabHeight: 2 };

// stock all round: four tabs, one on each side, none on a corner
{ const r = run(tabs); assert.equal(r.tabs.length, 4); assert.deepEqual(r.warn, []); assert.ok(Math.max(...sides(r)) - Math.min(...sides(r)) <= 2, sides(r).join()); }
// the real case: the stock is hardly wider than the part left and right, so all tabs go front and back
for (const conv of ['climb', 'conventional']) for (const H of [false, true]) {
  const r = run({ ...tabs, direction: conv }, { side: [5, 5, 20, 20], H }); assert.deepEqual(sides(r), [0, 0, 2, 2], `${conv} ${sides(r)}`); assert.deepEqual(r.warn, []);
  for (const [x] of r.tabs) assert.ok(x > 3 && x < r.W - 3, 'on straight wall, not in a corner');
}
// only one side has stock; two sides next to each other
assert.deepEqual(sides(run({ ...tabs, tabCount: 3 }, { side: [2, 2, 2, 20] })), [0, 0, 0, 3]);
{ const r = run({ ...tabs, tabCount: 2 }, { side: [20, 2, 2, 20] }); assert.equal(on(r, 'left') + on(r, 'back'), 2); }
// nothing to hold on to: none, and it says so
{ const r = run(tabs, { side: [4, 4, 4, 4] }); assert.equal(r.tabs.length, 0); assert.match(r.warn.join(), /no stock next to this cut/); assert.ok(r.passes.every(p => new Set(p.pts.map(q => q[2])).size === 1), 'the cut stays flat'); }
// more tabs than fit
{ const r = run({ ...tabs, tabCount: 20 }, { side: [2, 2, 2, 20] }); assert.ok(r.tabs.length >= 3 && r.tabs.length < 8); assert.match(r.warn.join(), /Only \d of 20 tabs/); }
// a thin rim is used when there is nothing better, with a warning
{ const r = run(tabs, { side: [8.5, 8.5, 8.5, 8.5] }); assert.equal(r.tabs.length, 4); assert.match(r.warn.join(), /less than 3 mm/); }
// earlier roughing took the stock on the right and at the front away
{ const r = run(tabs, { left: (x, y) => x > 60 || y < 5 ? 0 : 12 }); assert.deepEqual([on(r, 'right'), on(r, 'front')], [0, 0]); assert.equal(r.tabs.length, 4); }
// picked spots: kept where they hold, moved where they don't
{ const r = run({ ...tabs, tabMode: 'picked', tabPoints: [[20, 0], [60, 60]] }, { side: [5, 5, 20, 20] }); assert.equal(r.tabs.length, 2); assert.deepEqual(r.warn, []); assert.ok(Math.abs(r.tabs[0][0] - 20) < 1.5); }
{ const r = run({ ...tabs, tabMode: 'picked', tabPoints: [[0, 30], [80, 30]] }, { side: [5, 5, 20, 20] }); assert.equal(r.tabs.length, 2); assert.deepEqual(sides(r).slice(0, 2), [0, 0]); assert.match(r.warn.join(), /2 picked tab positions had no stock/); }
// clamps are kept clear
{ const r = run({ ...tabs, tabCount: 2 }, { side: [2, 2, 2, 20], fixtures: [{ xmin: 0, xmax: 40, ymin: 60, ymax: 80, ztop: 20 }] }); assert.ok(r.tabs.length && r.tabs.every(([x]) => x > 45)); }
// an opening with a slug that comes loose gets tabs too, and they hold on to the slug
{ const r = run({ ...tabs, side: 'all edges' }, { W: 100, L: 90, hole: true, H: true }); const inner = r.tabs.filter(([x, y]) => x > 20 && x < 80 && y > 20 && y < 70); assert.equal(inner.length, 4); assert.equal(r.tabs.length, 8); }
// every round and depth leaves the same tabs: at the end the material above them still stands
for (const wallFinish of ['at every depth', 'once at full depth', 'off']) for (const finishPasses of [1, 2]) {
  const r = run({ ...tabs, wallFinish, finishPasses }, { side: [5, 5, 20, 20] }); assert.equal(r.tabs.length, 4);
  for (const t of r.tabs) for (const p of r.passes) for (const q of p.pts) if (q[2] < 2 - 1e-6) assert.ok(Math.hypot(q[0] - t[0], q[1] - t[1]) >= 3 + 3 - 0.75, `${wallFinish} ${finishPasses}: a cut at Z${q[2]} is ${Math.hypot(q[0] - t[0], q[1] - t[1]).toFixed(2)} mm from a tab`);
}

// --- rough, finish, then step down
const off = p => +Math.min(...p.pts.map(q => q[0])).toFixed(1), z = p => +Math.min(...p.pts.map(q => q[2])).toFixed(2), list = r => r.passes.map(p => [z(p), off(p)]);
assert.deepEqual(list(run({ stepdown: 6 })), [[6, -3.3], [6, -3], [0, -3.3], [0, -3]], 'at each depth: 0.3 left, then to size');
assert.deepEqual(list(run({ stepdown: 6, finishLeave: 0.5 })), [[6, -3.5], [6, -3], [0, -3.5], [0, -3]]);
assert.deepEqual(list(run({ stepdown: 6, wallFinish: 'once at full depth' })), [[6, -3.3], [0, -3.3], [0, -3]], 'one full-depth pass at the end');
{ const r = run({ stepdown: 6, wallFinish: 'once at full depth' }, { flute: 10 }); assert.equal(list(r).length, 4); assert.match(r.warn.join(), /flutes \(10 mm\) are too short/); }
assert.deepEqual(list(run({ stepdown: 6, wallFinish: 'off' })), [[6, -3], [0, -3]]);
assert.deepEqual(list(run({ stepdown: 6, wallFinish: undefined })), [[6, -3], [0, -3]], 'an old job keeps its toolpath');
assert.deepEqual(list(run({ stepdown: 6, radialLeave: 0.4 })), [[6, -3.4], [0, -3.4]], 'a cut that leaves stock on purpose is not finished');
// roughing already left a thin layer: no second round; with thick stock on one side it stays
const layer = t => (x, y) => x > -t && x < 80 + t && y > -t && y < 60 + t ? 12 : 0;
assert.deepEqual(list(run({ stepdown: 6 }, { left: layer(0.3), H: true })), [[6, -3], [0, -3]]);
assert.equal(list(run({ stepdown: 6 }, { left: (x, y) => x > 40 ? 12 : layer(0.3)(x, y), H: true })).length, 4);
console.log('tabs and wall finishing: all checks passed');
