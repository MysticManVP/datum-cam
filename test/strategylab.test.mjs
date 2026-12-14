// Strategy Lab helpers, the job "stamp" that expires simulation results, and off-screen stock simulation.
// Run: node test/strategylab.test.mjs
import assert from 'node:assert/strict';
import { pricedTime, metrics, validTrial, validateRepair, repairTarget, revision } from '../public/js/strategylab.js';
import { StockSim } from '../public/js/sim.js';

// --- metrics: hidden operations don't count; tool changes counted in order
const ops = [{ toolId: 'a', type: 'face', stats: { seconds: 15 } }, { toolId: 'b', stats: { seconds: 25 } }, { toolId: 'a', visible: false, stats: { seconds: 11 } }];
assert.deepEqual(metrics(ops, { gouges: 1, holders: 0, shanks: 1, fixtures: 1 }), { seconds: 40, changes: 1, tools: 2, count: 2, conflicts: 3, warnings: 0 });
assert.throws(() => metrics([{ toolId: 'a', stats: { seconds: 0 } }], { gouges: 0, holders: 0, shanks: 0, fixtures: 0 }), /No timed motion/);
assert.equal(pricedTime({ seconds: 31, changes: 3 }, 25), 106);
assert.equal(pricedTime({ seconds: 31, changes: 3 }, -5), 31, 'negative allowance ignored');
assert.equal(pricedTime({ seconds: 31, changes: 1 }, 99999), 31 + 3600, 'allowance capped at an hour');

// --- AI options must use library tools that suit the operation
const types = { face: { tools: ['flat'] }, manual: { tools: [] } }, tools = [{ id: 'a', type: 'flat' }, { id: 'd', type: 'drill' }];
validTrial({ operations: [{ type: 'face', toolId: 'a' }] }, types, tools);
for (const [plan, why] of [
  [{ operations: [{ type: 'face', toolId: 'z' }] }, 'unknown tool'],
  [{ operations: [{ type: 'face', toolId: 'd' }] }, 'wrong tool type'],
  [{ operations: [{ type: 'unknown', toolId: 'a' }] }, 'unknown operation'],
  [{ operations: [{ type: 'manual' }] }, 'program step'],
  [{ operations: [{ type: 'face', toolId: 'a' }], newTools: [{}] }, 'new tools'],
  [{ operations: [{ type: 'face', toolId: 'a', feeds: { feed: -1 } }] }, 'negative feed'],
  [{ operations: [] }, 'empty'],
]) assert.throws(() => validTrial(plan, types, tools), undefined, why);

// --- repairs may only update the affected operation
validateRepair([{ action: 'update', id: 'a', params: { angle: 90 } }], 'a');
for (const bad of [{ action: 'machine' }, { action: 'delete', id: 'a' }, { action: 'update', id: 'z' }, { action: 'update', id: 'a', visible: false }])
  assert.throws(() => validateRepair([bad], 'a'));
assert.throws(() => validateRepair([], 'a'));
assert.equal(repairTarget({ findings: [['a', {}]] }), 'a');
assert.equal(repairTarget({ findings: [{ opId: 'b' }] }), 'b');

// --- the job stamp changes with any edit or regeneration, so old simulation results expire
const job = [{ id: 'o1', type: 'face', params: { angle: 0 }, status: 'ok', moves: new Float32Array(4) }];
const state = { settings: {}, part: { raw: {} }, stock: { top: 1 }, tools: [], machine: { limits: {} }, setups: [] };
const stamp = revision(state, job);
assert.equal(stamp, revision(state, job), 'same job, same stamp');
state.stock.top = 2; assert.notEqual(stamp, revision(state, job), 'stock edit'); state.stock.top = 1;
job[0].params.angle = 45; assert.notEqual(stamp, revision(state, job), 'operation edit'); job[0].params.angle = 0;
assert.equal(stamp, revision(state, job));
job[0].moves = new Float32Array(4); assert.notEqual(stamp, revision(state, job), 'regenerated toolpath');

// --- the off-screen (compute-only) stock simulation cuts exactly like the on-screen one
const stock = { xmin: 0, xmax: 20, ymin: 0, ymax: 10, zmin: 0, zmax: 5 };
const shown = new StockSim(stock, 20000), hidden = new StockSim(stock, 20000, true);
assert.equal(hidden.geo, undefined, 'no 3D mesh');
for (const grid of [shown, hidden]) {
  grid.cur = 3;
  for (const type of ['flat', 'ball', 'bull', 'drill']) {
    grid.setTool({ type, diameter: 3, cornerRadius: 0.4 });
    grid.segment([1, 1, 5], [18, 9, 1]); grid.segment([18, 9, 1], [4, 8, 2]);
  }
  grid.sync();
}
assert.deepEqual(hidden.h, shown.h); assert.deepEqual(hidden.owner, shown.owner);
console.log('strategy lab tests passed');
