// The plan without AI, on the test bracket through the real worker, and what is learned from the user.
// Run: node scripts/make-test-part.mjs && node test/autoplan.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { autoPlan } from '../public/js/autoplan.js';
import { validTrial } from '../public/js/strategylab.js';
import { checkPart } from '../public/js/partcheck.js';
import { OPS, opDefaults } from '../public/js/ops.js';
import { DEFAULT_TOOLS } from '../public/js/tools.js';
import { SimJob } from '../public/js/cam/simjob.js';
import * as LN from '../public/js/learn.js';

// ---- learning
const L = LN.freshLearn(), T1 = DEFAULT_TOOLS[0], ctx = { material: 'Oak', tool: T1 };
const planned = { type: 'contour2d', params: { stepdown: 'auto', tabs: false, bottom: 0, path: [] } }, now = { type: 'contour2d', params: { stepdown: '1', tabs: true, bottom: -2, path: [[1, 2]] } };
const e = LN.editsOf(planned, now); assert.deepEqual(e.map(x => x.key).sort(), ['stepdown', 'tabs'], 'heights and picked points belong to one part');
LN.learnEdits(L, now, e, ctx); assert.deepEqual(LN.habitsFor(L, 'contour2d', T1, 'Oak'), {}, 'once is not a habit');
LN.learnEdits(L, now, e, ctx); assert.deepEqual(LN.habitsFor(L, 'contour2d', T1, 'Oak'), { stepdown: '1', tabs: true });
assert.deepEqual(LN.habitsFor(L, 'contour2d', T1, 'Steel'), {}, 'not for another material'); assert.deepEqual(LN.habitsFor(L, 'contour2d', DEFAULT_TOOLS[1], 'Oak'), {}, 'nor another cutter');
LN.learnEdits(L, now, [{ key: 'stepdown', from: 'auto', to: 2 }], ctx); assert.equal(LN.habitsFor(L, 'contour2d', T1, 'Oak').stepdown, undefined, 'changed your mind: starts over');
LN.learnNote(L, 'Held with tape,  no tabs\n'); LN.learnNote(L, 'held with tape, no tabs'); LN.learnNote(L, ''); assert.deepEqual(L.notes.map(n => n.n), [2]);
LN.learnRules(L, ['Never uses holding tabs', 'x', { a: 1 }, 'never uses holding tabs!']); assert.deepEqual(L.rules, [{ text: 'Never uses holding tabs', n: 1 }]);
LN.learnRules(L, ['never uses holding tabs!']); assert.equal(L.rules[0].n, 2);
for (const p of ['Balanced', 'Surface finish', 'Surface finish']) LN.learnPick(L, p); LN.learnPick(L, 'x', true); assert.equal(LN.favourite(L), 'Surface finish');
LN.learnPick(L, 'Balanced'); assert.equal(LN.favourite(L), null, 'a tie is no favourite'); LN.learnPick(L, 'Balanced');
const p = LN.forPrompt(L, 'Oak', { contour2d: '2D Contour' }); assert.match(p, /Said: Never uses holding tabs \(2 times\)/); assert.match(p, /Changed 2 times: 2D Contour: holding tabs on instead of off/); assert.match(p, /usually picks "Balanced"/); assert.match(p, /Held with tape/);
const list = LN.learned(L); LN.forget(L, list.find(x => x.kind === 'From your notes').id); LN.forget(L, list.find(x => /holding tabs on/.test(x.text)).id); assert.ok(!/tabs on|Never uses/.test(LN.forPrompt(L, 'Oak')));
assert.deepEqual(LN.cleanLearn(JSON.parse(JSON.stringify(L))), L, 'survives saving'); assert.deepEqual(LN.cleanLearn({ edits: { a: { key: 'evil' } }, notes: 'x', picks: null }), LN.freshLearn());

// ---- the plan
const buf = fs.readFileSync('samples/test-bracket.stl'), n = buf.readUInt32LE(80), tris = new Float32Array(n * 9);
for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) tris[i * 9 + k] = buf.readFloatLE(84 + i * 50 + 12 + k * 4);
const bounds = { xmin: 0, ymin: 0, zmin: 0, xmax: 120, ymax: 80, zmax: 36 }, stock = { xmin: -2, ymin: -2, zmin: 0, xmax: 122, ymax: 82, zmax: 37 };
const limits = { maxFeedXY: 5000, maxFeedZ: 1500, rapid: 5000, minRPM: 8000, maxRPM: 24000, maxDOC: 3, maxDOCxD: 1, maxWOC: 6, maxSlotDepth: 1.5, maxSlotDepthxD: 0.5, maxToolDiameter: 12.7, rigidity: 'hobby', fixtureClearance: 3 };
let reply; globalThis.self = { postMessage: m => { reply = m; } }; await import('../public/js/cam/worker.js');
const call = m => { self.onmessage({ data: { id: 1, ...m } }); if (!reply.ok) throw new Error(reply.error); return reply; };
call({ cmd: 'setModel', tris: new Float32Array(tris), bounds }); const { summary } = call({ cmd: 'analyze', stock });
let t = performance.now(); const c = call({ cmd: 'check', stock, tools: DEFAULT_TOOLS, limits }); const checkMs = performance.now() - t;
const verdict = checkPart({ size: summary.partSize, stock: summary.stockSize, holes: c.holes, corners: c.corners, reach: c.reach, floors: c.floors, sides: c.sides, tools: DEFAULT_TOOLS, limits, room: { x: 300, y: 300, z: 100 } });
console.log(`check in ${Math.round(checkMs)} ms: ${verdict.verdict}; cutters ${c.chain.join(' then ')}; sides ${c.sides.sides.map(s => s.id)}\n  ` + verdict.items.map(i => `${i.level}: ${i.title}. ${i.text}`).join('\n  '));
assert.ok(checkMs < 15000 && c.chain.length >= 1 && c.sides.sides.length === 1 && !c.sides.missed);

summary.holes = c.holes;
const plan = autoPlan({ summary, chain: c.chain, tools: DEFAULT_TOOLS, limits, quality: 'Standard (rough + finish)' });
console.log(plan.operations.map(o => `${o.type} ${o.toolId} ${JSON.stringify(o.params)}`).join('\n')); console.log(plan.warnings.join('\n'));
validTrial(plan, OPS, DEFAULT_TOOLS);
for (const o of plan.operations) for (const k of Object.keys(o.params)) assert.ok(OPS[o.type].params.some(x => x.key === k), `${o.type} has no setting ${k}`);
assert.ok(plan.operations.some(o => o.type === 'thread') && plan.operations.some(o => o.type === 'scallop') && plan.operations.some(o => o.params.restOnly));
assert.ok(!autoPlan({ summary, chain: c.chain, tools: DEFAULT_TOOLS, limits, quality: 'Fast / roughing only' }).operations.some(o => ['contour', 'flat', 'scallop'].includes(o.type)));
assert.equal(autoPlan({ summary, chain: [], tools: [], limits }).operations.length, 0);
assert.equal(autoPlan({ summary, chain: c.chain, tools: DEFAULT_TOOLS, limits, habits: type => type === 'contour' ? { springPasses: 3 } : {} }).operations.find(o => o.type === 'contour').params.springPasses, 3, 'your habits are used');

// ---- and it really makes the part: every operation generated, applied and simulated
call({ cmd: 'stockReset', stock }); const entries = [];
for (const o of plan.operations) {
  const tool = DEFAULT_TOOLS.find(x => x.id === o.toolId), params = { ...opDefaults(o.type), ...o.params };
  const g = call({ cmd: 'generate', op: { type: o.type, params }, tool, machine: limits, stock, fixtures: [], useRemain: !!params.restOnly });
  const r = call({ cmd: 'stockApply', moves: g.moves, tool, trim: !!params.restOnly || o.type === 'adaptive', ramp: ['drill', 'bore', 'thread'].includes(o.type) ? 0 : 3, load: ['drill', 'thread'].includes(o.type) ? null : { feeds: { rpm: 18000, feed: 1200, ramp: 600, plunge: 300 }, material: 'Aluminum 6061' } });
  assert.ok(r.moves.length, o.name + ' made a toolpath'); if (r.caps) assert.equal(r.caps.length * 4, r.moves.length);
  entries.push({ op: { id: o.name, type: o.type, name: o.name }, tool, moves: r.moves, feeds: { rpm: 18000, feed: 1200, plunge: 300, ramp: 600 }, seconds: 60 }); if (r.load) console.log(`  ${o.name}: ${JSON.stringify(r.load)}`);
}
const sim = new SimJob({ stock, entries, rapid: 5000, fixtures: [], maxCells: 400000, spots: true }, tris); while (!sim.run(5000)); const rep = sim.report();
console.log('gouges', [...rep.gouges].map(([k, g]) => `${k} ${g.depth.toFixed(2)}`), 'holder', rep.holder.map(h => `${h.opId} needs ${h.needed}`), 'left', rep.spots.volume.toFixed(0), rep.spots.list.slice(0, 4).map(s => `${s.max.toFixed(2)}mm X${s.x.map(v => v.toFixed(0))} Y${s.y.map(v => v.toFixed(0))} Z${s.z.map(v => v.toFixed(0))} ${s.volume.toFixed(0)}mm³`));
assert.equal(rep.gouges.size, 0, 'nothing is cut that should stay'); assert.equal(rep.clamps.length, 0); assert.equal(rep.holder.length, 0, 'the holder stays clear');
console.log('auto plan tests passed');
