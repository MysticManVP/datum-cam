// What still holds the part (cam/holding.js), from the state after each operation to the finding in the simulation report.
import assert from 'node:assert/strict';
import { SimJob } from '../public/js/cam/simjob.js';
import { holdIssue } from '../public/js/cam/holding.js';

const v = [[0, 0, 0], [40, 0, 0], [40, 30, 0], [0, 30, 0], [0, 0, 10], [40, 0, 10], [40, 30, 10], [0, 30, 10]];
const part = new Float32Array([[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]].flatMap(t => t.flatMap(i => v[i])));
const plate = { xmin: -20, ymin: -20, zmin: 0, xmax: 60, ymax: 50, zmax: 11 }, flat = { type: 'flat', diameter: 6, fluteLength: 30, stickout: 40 }, loops = [[[0, 0], [40, 0], [40, 30], [0, 30]]];
// round the outside at depth z; tab: height of a tab on the left and right side
const round = (z, tab = 0) => { const m = [[0, -3, -3, 20], [1, -3, -3, z], [1, 43, -3, z]]; for (const [x, a, b] of [[43, -3, 33], [-3, 33, -3]]) { const s = Math.sign(b - a), y = 15 - 7 * s; m.push([1, x, a, z]); if (tab) m.push([1, x, y, z], [1, x, y, tab], [1, x, y + 14 * s, tab], [1, x, y + 14 * s, z]); m.push([1, x, b, z]); } return new Float32Array(m.flat()); };
const face = z => { const m = [[0, -3, 0, 20]]; for (let y = 0, d = 1; y <= 30; y += 4, d = -d) m.push([1, d > 0 ? -3 : 43, y, z], [1, d > 0 ? 43 : -3, y, z]); return new Float32Array(m.flat()); };
const op = (id, moves, more = {}) => ({ op: { id, name: id, type: 'contour2d', ...more }, tool: flat, moves, feeds: { feed: 1000, plunge: 300, ramp: 500 } });
const find = (entries, more = {}, stock = plate) => { const j = new SimJob({ stock, entries, rapid: 5000, maxCells: 60000, hold: { loops, thin: 3.4 }, ...more }, part); j.runBefore(); while (!j.run(1000)); return j.report().hold; };

const top = op('top', face(10), { type: 'face' }), out = op('out', round(0)), tabs = op('tabs', round(0, 3), { tabs: true }), hole = op('hole', new Float32Array([0, 20, 15, 20, 1, 20, 15, 2]), { type: 'pocket' });
assert.equal(find([top, op('deep', round(5))]), null, 'half way down it is still held');
assert.deepEqual([find([top, out])].map(h => [h.state, h.opId, h.later])[0], ['free', 'out', 0], 'cut free, last');
assert.deepEqual([find([out, top, hole])].map(h => [h.state, h.opId, h.later])[0], ['free', 'out', 2], 'cut free, and then cut some more');
assert(find([top, out]).t > 0);
assert.equal(find([top, tabs]), null, 'tabs at the very end are how it should be');
assert.deepEqual([find([tabs, hole])].map(h => [h.state, h.opId, h.later])[0], ['thin', 'tabs', 1], 'only tabs, and more to cut');
assert.equal(find([tabs, op('edge', face(9.8), { type: 'chamfer2d' })]), null, 'a chamfer hardly pushes');
assert.equal(find([top, op('skin', round(0.5), { tabs: true })]), null, 'a skin left on purpose');
console.log('ok   the frame, tabs and a skin');

const clamp = { kind: 'clamp', name: 'C', xmin: 5, ymin: 5, xmax: 15, ymax: 15, zbot: 11, ztop: 20 }, beside = { ...clamp, xmin: -18, xmax: -8 }, jaw = { kind: 'vise', name: 'J', xmin: -20, xmax: 60, ymin: -30, ymax: -20, zbot: -10, ztop: 5 };
assert.equal(find([out], { fixtures: [clamp] }), null, 'a clamp on the part itself');
assert.equal(find([out], { fixtures: [beside, { ...clamp, kind: 'keep-out' }] }).state, 'free', 'a clamp on the frame does not hold the part, nor does a keep-out zone');
assert.equal(find([out], { fixtures: [jaw] }).state, 'free', 'jaws on the plate: the part inside still comes loose');
assert.equal(find([op('one', new Float32Array([0, -3, -10, 20, 1, -3, -10, 0, 1, -3, 40, 0]))], { fixtures: [jaw] }), null);
assert.equal(find([out], {}, { ...plate, xmin: 0, ymin: 0, xmax: 40, ymax: 30 }), null, 'no stock round the part: it was never held by it');
assert.equal(find([out], { hold: undefined }), null, 'not asked');
console.log('ok   clamps, a vise, and stock as small as the part');

const s = (...l) => l.map(state => ({ state }));
assert.equal(holdIssue('free', s('free')), null, 'loose from the start: held some other way'); assert.deepEqual(holdIssue('thin', s('thin')), { state: 'thin', at: -1, later: 1 }); assert.equal(holdIssue('none', s('free')), null);
assert.deepEqual(holdIssue('held', s('held', 'thin')), { state: 'thin', at: 1, later: 0 }, 'facing takes the last web away: only the tabs of the other side are left');
console.log('holding tests passed');
