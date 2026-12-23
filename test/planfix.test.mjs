// The check-and-fix loop for AI plans, and where leftover stock is reported.
// Run: node test/planfix.test.mjs
import assert from 'node:assert/strict';
import { scoreOf, improves, leftoverIssues, allowedActions, checkPlan } from '../public/js/planfix.js';
import { leftoverReport, leftoverSpots } from '../public/js/cam/leftover.js';
import { canReplace } from '../public/js/tools.js';
import { SimJob } from '../public/js/cam/simjob.js';

// --- scoring
const report = (o = {}) => ({ gouges: new Map(o.gouges || []), clamps: Array(o.clamps || 0), holder: Array(o.holder || 0), shank: [], spots: { volume: o.left || 0, list: [] } });
const S = (o, extra) => scoreOf(report(o), extra);
const deep = [['a', { depth: 2 }]], shallow = [['a', { depth: 0.5 }]];
assert.equal(improves(S({}), S({ gouges: deep })), true, 'gouge gone');
assert.equal(improves(S({ gouges: shallow }), S({ gouges: deep })), true, 'shallower gouge');
assert.equal(improves(S({ gouges: deep }), S({ gouges: shallow })), false);
assert.equal(improves(S({ clamps: 1 }), S({ gouges: deep })), false, 'a clamp hit is never an acceptable trade');
assert.equal(improves(S({ holder: 1, left: 0 }), S({ left: 500 })), false, 'nor for less leftover');
assert.equal(improves(S({ left: 100 }), S({ left: 500 })), true, 'clearly less leftover');
assert.equal(improves(S({ left: 480 }), S({ left: 500 })), false, 'about the same is not better');
assert.equal(improves(S({}), S({})), false, 'no change is not better');
assert.equal(improves(S({}, { failed: 1 }), S({ left: 500 })), false, 'a toolpath that no longer generates');
assert.equal(improves(S({}, { travel: ['Z- by 4.0'] }), S({}, { travel: ['Z- by 9.0'] })), true);
assert.equal(improves(S({ left: 0 }, { travel: ['Z- by 4.0'] }), S({ left: 500 })), false, 'leaving the machine travel');
assert.equal(S({ left: 500 }, { ignoreLeftover: true }).leftover, 0, 'roughing only');

// --- what the AI may do
const acts = allowedActions([{ action: 'update', id: 'a' }, { action: 'update', id: 'user' }, { action: 'delete', id: 'a' }, { action: 'machine', limits: {} }, { action: 'reorder', ids: [] }, null,
  { action: 'addTool', tool: {} }, ...Array(9).fill({ action: 'add', op: { type: 'flat' } })], new Set(['a']), { newTools: true });
assert.deepEqual(acts.map(a => a.action), ['update', 'addTool', ...Array(6).fill('add')]);
assert.deepEqual(allowedActions('nonsense', new Set()), []);
assert.deepEqual(allowedActions([{ action: 'addTool', tool: {} }], new Set()), [], 'no new cutters unless the user allowed them');

// --- a tool the AI asks for is only swapped for a library tool that reaches as far
const t1 = { type: 'flat', diameter: 6, fluteLength: 18 }; // sticks out 28 mm by default
assert.equal(canReplace(t1, { type: 'flat', diameter: 6 }), true);
assert.equal(canReplace(t1, { type: 'flat', diameter: 6, fluteLength: 15, stickout: 25 }), true);
assert.equal(canReplace(t1, { type: 'flat', diameter: 6, fluteLength: 18, stickout: 40 }), false, 'long reach');
assert.equal(canReplace(t1, { type: 'flat', diameter: 6, fluteLength: 25 }), false, 'longer flutes');
assert.equal(canReplace({ ...t1, stickout: 45 }, { type: 'flat', diameter: 6, stickout: 40 }), true);
assert.equal(canReplace(t1, { type: 'ball', diameter: 6 }), false); assert.equal(canReplace(t1, { type: 'flat', diameter: 3 }), false);

// --- where the leftover is: two separate patches, one of them a skin on a wall
const nx = 60, ny = 40, partZ = new Float32Array(nx * ny), h = new Float32Array(nx * ny);
for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) h[j * nx + i] = partZ[j * nx + i] = i < 20 ? 10 : 0;
for (let j = 5; j < 15; j++) for (let i = 40; i < 50; i++) h[j * nx + i] = 2;      // 10 × 10 cells, 2 mm high
for (let j = 20; j < 30; j++) for (let i = 20; i < 24; i++) h[j * nx + i] = 10;    // a skin beside the wall
h[35 * nx + 55] = 1;                                                               // a speck
const grid = { h, partZ, nx, ny };
const rep = leftoverReport({ ...grid, res: 1, maxSkin: 5 });
const spots = leftoverSpots({ ...grid, ...rep, rx: 0.5, ry: 0.5, xmin: -2, ymin: -2 });
assert.equal(spots.list.length, 2, 'the speck is ignored');
const [skin, floor] = [spots.list.find(s => s.wall), spots.list.find(s => !s.wall)];
assert.deepEqual([floor.x, floor.y, floor.z, floor.max, floor.volume], [[18, 22.5], [0.5, 5], [0, 0], 2, 50]);
assert.ok(skin && skin.max > 1 && skin.x[0] >= 8);
assert.ok(Math.abs(spots.volume - floor.volume - skin.volume) < 1e-6);
assert.match(leftoverIssues(spots).map(i => i.text).join(' '), /up to 2\.00 mm high, between X18\.0–22\.5 and Y0\.5–5\.0, where the part surface is at Z0\.0/);
assert.deepEqual(leftoverIssues(null), []);
assert.deepEqual(leftoverIssues({ list: [{ max: 0.12, volume: 90, x: [0, 1], y: [0, 1], z: [0, 0] }, { max: 3, volume: 1, x: [0, 1], y: [0, 1], z: [0, 0] }] }), [], 'too small to ask about');

// --- through the real simulation: a 20 × 20 × 5 part in taller stock, with half of the top never cut
const tri = [[0, 0], [20, 0], [20, 20], [0, 0], [20, 20], [0, 20]];
const tris = new Float32Array([...tri.flatMap(([x, y]) => [x, y, 5]), ...tri.flatMap(([x, y]) => [x, 20 - y, 0])]);
const moves = [0, -5, -5, 20]; for (let y = 0; y <= 9; y += 3) moves.push(0, -5, y, 5, 1, 25, y, 5, 0, 25, y, 20, 0, -5, y, 20);
const run = spotsOn => {
  const j = new SimJob({ stock: { xmin: 0, ymin: 0, zmin: 0, xmax: 20, ymax: 20, zmax: 7 }, entries: [{ op: { id: 'f', type: 'face', name: 'Face' }, tool: { type: 'flat', diameter: 6, flutes: 2, fluteLength: 20 }, moves: new Float32Array(moves), feeds: { feed: 1000, plunge: 300, ramp: 500 }, seconds: 10 }],
    rapid: 5000, fixtures: [], maxCells: 40000, spots: spotsOn }, tris);
  while (!j.run(1000)); return j.report();
};
const r = run(true), [half] = r.spots.list;
assert.ok(Math.abs(half.max - 2) < 0.01 && half.y[0] > 11 && half.y[0] < 13 && half.y[1] > 19, JSON.stringify(half));
assert.ok(Math.abs(half.volume - 20 * 8 * 2) < 25, 'volume ' + half.volume);
assert.equal(run(false).spots, null, 'only worked out when asked');

// --- the loop. Jobs are numbers here: the state is "how many problems", an AI answer changes it
const world = (start, answers, opts = {}) => {
  let now = start; const log = { asked: 0, kept: null, history: [] };
  const job = () => ({ data: now, issues: Array(now).fill({ text: 'x' }), score: S({ left: now * 100 }) });
  return { log, run: () => checkPlan({
    simulate: async () => { if (opts.simFails) throw new Error('no sim'); return job(); },
    propose: async (best, rounds) => {
      log.history.push(rounds.length); now = best.data;
      const a = answers[log.asked++];
      if (a instanceof Error) { now = 99; throw a; }
      if (a === null) return { changed: false, reply: 'leave it' };
      now = a; return { changed: true, reply: 'r' + a, done: ['d'] };
    },
    keep: best => { now = best.data; log.kept = best.data; }, stopped: () => opts.stopAt === log.asked, max: opts.max }) };
};
let w = world(0, []); let out = await w.run();
assert.deepEqual([w.log.asked, w.log.kept, out.rounds.length], [0, 0, 0], 'a clean plan costs no AI request');
w = world(3, [1, 0]); out = await w.run();
assert.deepEqual([w.log.asked, w.log.kept, out.rounds.map(r => r.kept)], [2, 0, [true, true]]);
w = world(3, [0, 0]); await w.run(); assert.equal(w.log.asked, 1, 'stops once clean');
w = world(3, [5, 2]); out = await w.run();
assert.deepEqual([w.log.kept, out.rounds.map(r => r.kept), w.log.history], [2, [false, true], [0, 1]], 'a bad fix is undone and the next try starts from the good job, knowing about it');
w = world(3, [5, 6, 0]); out = await w.run(); assert.deepEqual([w.log.asked, w.log.kept], [2, 3], 'never more than two tries, original kept');
w = world(3, [null, 0]); await w.run(); assert.deepEqual([w.log.asked, w.log.kept], [1, 3], 'the AI declines: not asked again');
w = world(3, [1, new Error('usage limit')]); out = await w.run(); assert.deepEqual([w.log.kept, out.rounds.at(-1).error], [1, 'usage limit'], 'an AI error keeps the best job');
w = world(3, [1, 0], { stopAt: 2 }); out = await w.run(); assert.deepEqual([w.log.kept, out.stopped], [1, true], 'Stop keeps the best job so far');
w = world(3, [1], { simFails: true }); out = await w.run(); assert.deepEqual([w.log.asked, out.best, out.error], [0, null, 'no sim'], 'no simulation: say so, and do not ask the AI');

console.log('plan check tests passed');
