// "Can I make this?": what the user's cutters can reach, and the list made from it.
// Run: node test/partcheck.test.mjs
import assert from 'node:assert/strict';
import { reachable } from '../public/js/cam/makeable.js';
import { makeGrid, NEG } from '../public/js/cam/field.js';
import { checkPart, holeTool, shopping } from '../public/js/partcheck.js';
import { DEFAULT_TOOLS } from '../public/js/tools.js';

// heights of a 60 x 40 x 20 block, cut down by f(x, y)
const part = f => { const H = makeGrid({ xmin: -5, ymin: -5, xmax: 65, ymax: 45 }, 0.2); for (let j = 0; j < H.ny; j++) for (let i = 0; i < H.nx; i++) { const x = H.x0 + i * H.res, y = H.y0 + j * H.res; H.data[j * H.nx + i] = x < 0 || y < 0 || x > 60 || y > 40 ? NEG : f(x, y); } return H; };
const B = { xmin: 0, ymin: 0, zmin: 0, xmax: 60, ymax: 40, zmax: 20 }, flat = (diameter, o = {}) => ({ type: 'flat', diameter, fluteLength: 18, ...o });
// a pocket with rounded corners of radius r
const pocket = (r, z) => (x, y) => { const dx = Math.max(0, Math.abs(x - 30) - (15 - r)), dy = Math.max(0, Math.abs(y - 20) - (10 - r)); return Math.hypot(dx, dy) <= r ? z : 20; };

let r = reachable(part(pocket(4, 10)), [flat(6)], B);
assert.deepEqual([r.tight.length, r.reach.length], [0, 0], 'a 6 mm cutter fits corners of radius 4');
r = reachable(part(pocket(2, 10)), [flat(6)], B);
assert.equal(r.tight.length, 4, 'four corners'); assert.equal(r.tight[0].fits, 4, 'and a 4 mm one would do'); assert.ok(Math.abs(r.tight[0].max - 10) < 0.01);
assert.equal(reachable(part(pocket(2, 10)), [flat(6), flat(3)], B).tight.length, 0, 'the smaller cutter takes care of it');
r = reachable(part(pocket(0.001, 10)), [flat(6), flat(3)], B); assert.deepEqual(r.tight.map(t => t.fits), [null, null, null, null], 'square corners: no cutter makes those');
r = reachable(part((x, y) => Math.abs(y - 20) < 1.1 ? 12 : 20), [flat(6)], B); // a slot 2.2 mm wide
assert.deepEqual([r.tight.length, r.tight[0].fits], [1, 2]);
r = reachable(part(pocket(5, 1)), [flat(6, { fluteLength: 5, stickout: 12 })], B); // 19 deep, 12 of stickout
assert.equal(r.tight.length, 0); assert.ok(r.reach.length >= 1 && r.reach[0].needs === 21, JSON.stringify(r.reach));
assert.equal(reachable(part(pocket(5, 1)), [flat(6, { stickout: 25 })], B).reach.length, 0);
const hole = (x, y) => Math.hypot(x - 30, y - 20) < 1.5 ? 0 : 20;
assert.equal(reachable(part(hole), [flat(6)], B, { holes: [{ x: 30, y: 20, diameter: 3 }] }).tight.length, 0, 'holes are judged by drills, not end mills');
assert.ok(reachable(part(() => 20), [], B).tight.length === 0);

// --- holes and tools
assert.equal(holeTool({ diameter: 5, depth: 20 }, DEFAULT_TOOLS).how, 'drill');
assert.equal(holeTool({ diameter: 6.6, depth: 20 }, DEFAULT_TOOLS).tool.id, 'T1'); assert.equal(holeTool({ diameter: 6.3, depth: 20 }, DEFAULT_TOOLS).tool.id, 'T2', 'a 6 mm cutter is too snug in a 6.3 hole');
assert.equal(holeTool({ diameter: 2, depth: 5 }, DEFAULT_TOOLS), null);
assert.equal(holeTool({ diameter: 5, depth: 60 }, DEFAULT_TOOLS), null, 'too deep');

// --- the list
const base = { size: { x: 60, y: 40, z: 20 }, stock: { x: 64, y: 44, z: 21 }, holes: [], corners: [], reach: { tight: [], reach: [] }, sides: { sides: [{ name: 'Top' }], reorient: false, missed: null }, tools: DEFAULT_TOOLS, limits: {}, room: { x: 300, y: 300, z: 80 } };
assert.deepEqual(checkPart(base), { verdict: 'yes', items: [] });
let c = checkPart({ ...base, room: { x: 50, y: 300, z: 80 } }); assert.equal(c.verdict, 'no'); assert.match(c.items[0].title, /Too big for your machine in X/);
c = checkPart({ ...base, holes: [{ diameter: 2, depth: 5, x: 1, y: 1 }, { diameter: 2, depth: 5, x: 9, y: 1 }] });
assert.match(c.items[0].title, /^2 holes Ø2 × 5 deep/); assert.deepEqual(shopping(c), ['Ø2 mm drill, reaching 7 mm']);
c = checkPart({ ...base, size: { x: 60, y: 40, z: 36 } }); assert.match(c.items[0].title, /outside walls are too tall/); assert.equal(checkPart({ ...base, size: { x: 64, y: 44, z: 36 } }).verdict, 'yes', 'nothing to cut outside');
assert.equal(holeTool({ diameter: 9, depth: 20, needs: 36 }, DEFAULT_TOOLS), null, 'the holder hits the step beside it');
c = checkPart({ ...base, sides: { sides: [{ name: 'Top' }, { name: 'Bottom' }], reorient: false, missed: null } }); assert.equal(c.verdict, 'care'); assert.match(c.items[0].title, /Needs 2 sides: top, bottom/);
c = checkPart({ ...base, sides: { ...base.sides, missed: { percent: 3.2, area: 90, box: [[1, 2], [3, 4], [5, 6]] } } }); assert.equal(c.verdict, 'no');
c = checkPart({ ...base, holes: [{ diameter: 4.2, depth: 8, tapDrillFor: 'M5×0.8', x: 0, y: 0 }], tools: DEFAULT_TOOLS.filter(t => !['thread', 'tap'].includes(t.type)) }); assert.ok(c.items.some(i => /M5×0.8/.test(i.title)));
c = checkPart({ ...base, reach: { tight: [{ x: [1, 2], y: [1, 2], z: [5, 5], max: 6, volume: 9, fits: 2 }, { x: [3, 3], y: [1, 2], z: [5, 5], max: 6, volume: 9, fits: null }], reach: [{ x: [1, 2], y: [1, 2], z: [0, 0], max: 6, volume: 9, needs: 33 }] }, thinWalls: [{ thickness: 1.2, bbox: [0, 0, 1, 9] }], floors: [{ z: 1, thickness: 0.6 }], corners: [{ x: 1, y: 1, r: 1.5, height: 4 }] });
assert.deepEqual(c.items.map(i => i.level), ['no', 'no', 'care', 'care', 'care', 'info']); assert.match(c.items.map(i => i.text).join(' '), /Ø2 or smaller[\s\S]*33 mm[\s\S]*dogbone/);
console.log('part check tests passed');
