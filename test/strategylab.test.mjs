// Strategy Lab helpers, the job "stamp" that expires simulation results.
// Run: node test/strategylab.test.mjs
import assert from 'node:assert/strict';
import { pricedTime, metrics, validTrial, validateRepair, repairTarget, revision, brief } from '../public/js/strategylab.js';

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

// cards show one short sentence; the rest is behind Details
assert.deepEqual(brief('Uses one cutter. Place the stock flat.'), { short: 'Uses one cutter.', more: true }); assert.deepEqual(brief('Spots 0.5 mm deep with the Ø4 drill.'), { short: 'Spots 0.5 mm deep with the Ø4 drill.', more: false }); assert.deepEqual(brief(null), { short: '', more: false });
const long = brief('Balanced machining: spot all 8 hole positions 0.5 mm deep with the 4 mm spot drill, then cut the perimeter with the 8 mm DLC end mill in 1 mm steps, with two finishing passes. The holes are marked only.'); assert.ok(long.short.length <= 120 && long.short.endsWith('…') && long.more, long.short);
console.log('strategy lab tests passed');
