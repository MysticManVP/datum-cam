// Placing the part in its stock, dragging clamps, and the rules every plan goes through. Run: node test/setupgeo.test.mjs
import assert from 'node:assert/strict';
import * as G from '../public/js/setupgeo.js';
import { tidyPlan, isWide, cutsOutside } from '../public/js/plantidy.js';
import { checkSetup, checkValue } from '../public/js/aiedits.js';
import { cleanProject, cleanOp } from '../public/js/sanitize.js';
import { OPS } from '../public/js/ops.js';

// ---- lengths as people type them
for (const [t, v] of [['12', 12], ['12 in', 304.8], ['6"', 152.4], ['1/2"', 12.7], ['1 1/4 in', 31.75], ['3,5 cm', 35], ['10+5', 15], ['20 - 5', 15], ['-3', -3], ['abc', null], ['', null], ['1/0', null], ['5 5', null]]) assert.equal(G.parseLen(t), v, t);

// ---- the part in a 12 x 6 inch plate
const b = { xmin: 0, ymin: 0, zmin: 0, xmax: 200, ymax: 148, zmax: 16 }, s = { mode: 'fixed', fixed: [304.8, 152.4, 19], top: 3, side: 2 };
let box = G.stockAround(b, s); assert.ok(Math.abs(box.xmin + 52.4) < 1e-9 && Math.abs(box.zmin) < 1e-9, 'without a place it is in the middle, as before');
s.at = G.anchorAt(b, s, 'left', 'center', 5); assert.deepEqual(s.at, [5, null]); let m = G.marginsOf(b, G.stockAround(b, s)); assert.deepEqual([m.left, +m.right.toFixed(3), +m.front.toFixed(3)], [5, 99.8, 2.2]); assert.deepEqual(G.anchorOf(b, s), ['left', 'center']);
s.at = G.anchorAt(b, s, 'right', 'back', 5); assert.deepEqual(s.at, [99.8, 2.2], 'no more gap than half of what is free'); assert.equal(G.anchorAt(b, s, 'center', 'center'), null);
assert.deepEqual(G.dragPart(b, s, [-40, 1.9], { snap: 1 }).at, [0, 2.2]); assert.deepEqual(G.dragPart(b, s, [33.4, 0], {}).at, [33, 0]); assert.equal(G.dragPart(b, s, [33.44, 0], { fine: true }).at[0], 33.44);
box = G.stockAround(b, { mode: 'offset', side: 2, sides: [1, 30, 3, 4], top: 1, bottom: 2 }); assert.deepEqual(box, { xmin: -1, xmax: 230, ymin: -3, ymax: 152, zmin: -2, zmax: 17 });

// ---- clamps
const size = [300, 150], f = { x: 100, y: 40, w: 30, l: 20, h: 12 };
assert.deepEqual([G.dragFixture(f, 1.5, 63, { size, snap: 3 }).x, G.dragFixture(f, 1.5, 63, { size, snap: 3 }).y], [0, 65], 'catches the edge and the middle'); assert.equal(G.dragFixture(f, 1.54, 50, { size, snap: 3, fine: true }).x, 1.5);
assert.equal(G.dragFixture(f, 201, 50, { size, snap: 3, others: [{ x: 200, y: 0, w: 10, l: 10 }] }).x, 200, 'lines up with another clamp');
assert.deepEqual(G.resizeFixture(f, 'w', [90, 0], { size }), { x: 90, y: 40, w: 40, l: 20 }); assert.deepEqual(G.resizeFixture(f, 'ne', [150, 45], { size }), { x: 100, y: 40, w: 50, l: 5 }); assert.equal(G.resizeFixture(f, 'e', [0, 0], { size }).w, G.MIN_SIZE, 'never inside out');
s.at = [5, 2.2]; box = G.stockAround(b, s); const placed = []; for (const k of ['toe', 'strap', 'screw', 'toe']) { const c = G.placeFixture(k, { b, box, others: placed, cutter: 8 }); assert.equal(G.fixtureClash(c, b, box, 8), null, `${k} is clear of the cut: ${JSON.stringify(c)}`); placed.push(c); }
assert.equal(G.fixtureClash({ x: 50, y: 50, w: 10, l: 10 }, b, box, 8), 'part'); assert.equal(G.fixtureClash({ x: 208, y: 50, w: 10, l: 10 }, b, box, 8), 'path');
{ const [p, q] = G.viseJaws(box, {}); assert.ok(p.y === -20 && Math.abs(q.y - 152.4) < 1e-9); }

// ---- the rules
const tools = [{ id: 'A', type: 'flat', diameter: 8 }, { id: 'S', type: 'spot', diameter: 4 }], summary = { partTopZ: 16, partBottomZ: 0, stockTopZ: 19 }, margins = { left: 5, right: 99.8, front: 2.2, back: 2.2 };
const op = (type, toolId, params = {}, name = type) => ({ type, toolId, name, params }), tidy = (...operations) => tidyPlan({ operations }, { tools, summary, margins });
assert.deepEqual([undefined, true, false, 0, 0.5, 0.8, 10].map(v => tidy(op('drill', 'S', { spotOnly: v })).operations[0].params.spotOnly), [0.5, 0.5, 0.5, 0.5, 0.5, 0.8, 1], 'a spot drill marks, whatever was planned');
{ const r = tidy(op('face', 'A', { area: 'whole stock' }), ...[1, 2, 3].map(n => op('adaptive', 'A', { top: 19 - (n - 1) * 3, bottom: 19 - n * 3 }, `Rough the recess, level ${n} of 3`)), op('flat', 'A'));
  assert.deepEqual(r.operations.map(o => o.name), ['face', 'Rough the recess', 'flat']); assert.deepEqual([r.operations[1].params.top, r.operations[1].params.bottom], [16, 10]); assert.equal(r.operations[0].params.area, 'around the part'); assert.ok(r.operations[2].params.top < 16, 'the top is not cut twice'); }
assert.equal(tidyPlan({ operations: [op('face', 'A', { area: 'whole stock' })] }, { tools, summary, margins, wholeStock: true }).operations[0].params.area, 'whole stock', 'unless the user wants all of it cleared');
assert.ok(isWide(margins, 8) && !isWide({ left: 2, right: 2, front: 2, back: 2 }, 6)); assert.ok(cutsOutside([op('contour2d', 'A', { bottom: 0 })], 0) && !cutsOutside([op('contour2d', 'A', { bottom: 4 })], 0));
// ---- the assistant and saved jobs
const ctx = { stock: { mode: 'fixed', fixed: [304.8, 152.4, 19], side: 2, top: 3, bottom: 0, wcs: 'top-front-left' }, material: 'x', materials: ['x'], origins: ['top-front-left'], part: [200, 148] };
assert.deepEqual(checkSetup({ stock: { place: 'left' } }, ctx).stock.at, [5, null]); assert.deepEqual(checkSetup({ stock: { place: { right: 10 } } }, ctx).stock.at, [94.80000000000001, null]); assert.equal(checkSetup({ stock: { place: 'nowhere' } }, ctx).problems.length, 1);
assert.equal(checkValue(OPS.drill.params.find(p => p.key === 'spotOnly'), true).value, 0.5, 'yes means the usual depth');
assert.equal(cleanOp({ type: 'face', params: {} }, OPS, () => 'x').params.area, 'whole stock', 'a job saved before this keeps its toolpath');
{ const p = cleanProject({ rules: { tools: ['A', 'b<'], spotLast: true }, stock: { at: [5, null], mode: 'fixed' } }, { ops: OPS, newId: () => 'n', defaultStock: ctx.stock, origins: ctx.origins }); assert.deepEqual(p.rules, { tools: ['A'], spotLast: true, keepOrder: false }); assert.deepEqual(p.stock.at, [5, null]); }
{ // one block for every setup: a part turned over takes its block along, and a measured piece snaps to real edges
  const { between } = await import('../public/js/cam/carryover.js'), s = { mode: 'fixed', top: 1, fixed: [306, 153, 25.4], at: [15, null] }, size = [200, 150, 15.875];
  const there = G.turnStock(s, between([0, 0, 0], [0, 180, 0], size), size); assert.deepEqual(there, { mode: 'fixed', fixed: [306, 153, 25.4], top: 8.525, at: [91, 1.5], sides: null });
  const back = G.turnStock(there, between([0, 180, 0], [0, 0, 0], size), size); assert.deepEqual([back.top, back.at], [1, [15, 1.5]], 'and back again');
  const part = { xmin: 0, ymin: 0, zmin: 0, xmax: 60, ymax: 40, zmax: 15 }, block = { xmin: -55, ymin: -20, zmin: -1, xmax: 65, ymax: 60, zmax: 16 };
  assert.deepEqual(G.snapBox({ xmin: 0.04, ymin: 0.03, zmin: -1, xmax: 59.95, ymax: 43.2, zmax: 15.9 }, part, block), { xmin: 0, ymin: 0, zmin: -1, xmax: 60, ymax: 43.2, zmax: 16 });
}
console.log('setup geometry and plan rule tests passed');
