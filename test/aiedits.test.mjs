// The assistant's changes: every setting is checked, nothing is dropped quietly, and tabs can't disappear.
// Run: node test/aiedits.test.mjs
import assert from 'node:assert/strict';
import { OPS, opDefaults } from '../public/js/ops.js';
import { toPoints, checkParams, checkFeeds, checkSetup, opChanges, looksLikeChange } from '../public/js/aiedits.js';
import { cleanOp } from '../public/js/sanitize.js';
import { runStrategy, resolveParams } from '../public/js/cam/strategies.js';
import { extractJson } from '../server/ai.js';

const C = OPS.contour2d, d = opDefaults('contour2d'), chk = (p, before) => checkParams(C, p, { ...d, ...before });
// --- points in every form the AI uses
assert.deepEqual(toPoints([{ x: 0, y: 44.5 }, { x: '60', y: 44.5 }]), [[0, 44.5], [60, 44.5]]);
assert.deepEqual(toPoints([[1, 2], [3, 4, 5]]), [[1, 2], [3, 4, 5]]); assert.deepEqual(toPoints([1, 2]), [[1, 2]]);
for (const bad of ['left', [['a', 1]], [null], [[1]], { x: 1 }]) assert.equal(toPoints(bad), null);
// --- every setting of every operation: its own default is accepted and garbage is reported
for (const [type, def] of Object.entries(OPS)) for (const p of def.params) {
  const same = checkParams(def, { [p.key]: opDefaults(type)[p.key] }, opDefaults(type));
  assert.deepEqual(same.problems.filter(x => !/needs a list/.test(x)), [], `${type}.${p.key} default`);
  if (p.type === 'text') continue;
  const bad = checkParams(def, { [p.key]: { nonsense: 1 } }, opDefaults(type)); assert.equal(bad.problems.length, 1, `${type}.${p.key}: garbage is reported`); assert.ok(!(p.key in bad.params));
}
assert.deepEqual(chk({ stepdown: '1.5 mm', direction: 'Conventional', springPasses: '2' }), { params: { stepdown: 1.5, direction: 'conventional', springPasses: 2 }, problems: [] });
assert.match(chk({ stepOver: 1 }).problems[0], /no setting called “stepOver”/); assert.match(chk({ direction: 'left' }).problems[0], /climb, conventional/); assert.match(chk({ stepdown: '40%' }).problems[0], /must be a number/);
// --- settings that only work together
assert.deepEqual(chk({ tabCount: 2 }, { tabs: true }).params, { tabCount: 2 });
assert.deepEqual(chk({ tabCount: 2 }).params, { tabCount: 2, tabs: true }, 'a number of tabs switches them on');
assert.equal(chk({ tabCount: 2 }, { tabs: true, tabMode: 'picked', tabPoints: [[0, 0], [1, 1], [2, 2]] }).params.tabMode, 'auto (avoids clamps)', 'old picked spots no longer decide the number');
assert.equal(chk({ tabCount: 0 }, { tabs: true }).params.tabs, false);
{ const r = chk({ tabs: true, tabCount: 2, tabMode: 'picked', tabPoints: [{ x: 0, y: 44.5 }, { x: 60, y: 44.5 }] }); assert.deepEqual(r.params.tabPoints, [[0, 44.5], [60, 44.5]]); assert.equal(r.problems.length, 0); }
{ const r = chk({ tabMode: 'picked' }); assert.equal(r.params.tabMode, 'auto (avoids clamps)'); assert.equal(r.problems.length, 1); }
assert.equal(checkParams(OPS.drill, { minDia: 5, maxDia: 6 }, opDefaults('drill')).params.holeSelect, 'diameter range');
// --- feeds, material and stock
assert.deepEqual(checkFeeds({ rpm: '18000 rpm', feed: 900, coolant: 'Air' }), { feeds: { rpm: 18000, feed: 900, coolant: 'air' }, problems: [] });
assert.equal(checkFeeds({ feed: 0, speed: 3, coolant: 'oil', rpm: 'fast' }).problems.length, 4);
const S = { stock: { mode: 'offset', side: 2, top: 1, bottom: 0, fixed: [100, 100, 25], wcs: 'top-front-left' }, material: 'Oak', materials: ['Oak', 'Aluminum 6061', 'Aluminum 7075'], origins: ['top-front-left', 'top-center'] };
{ const r = checkSetup({ material: '6061', stock: { fixed: [100, 120, 12.7], wcs: 'top-center' } }, S); assert.deepEqual([r.material, r.stock.mode, r.stock.fixed, r.stock.wcs, r.problems], ['Aluminum 6061', 'fixed', [100, 120, 12.7], 'top-center', []]); assert.equal(S.stock.mode, 'offset', 'the job itself is not touched'); }
assert.equal(checkSetup({ material: 'aluminum', stock: { side: 'x', wcs: 'middle', size: 1 } }, S).problems.length, 4);
// --- the list of changes comes from the job
assert.deepEqual(opChanges(C, { name: 'A', params: { ...d, tabCount: 4 }, feeds: { rpm: 1 } }, { name: 'A', params: { ...d, tabCount: 2 }, feeds: { rpm: 2 } }), ['Tab count 4 → 2', 'Spindle 1 → 2']);
assert.deepEqual(opChanges(C, { name: 'A', params: d, feeds: {} }, { name: 'A', params: { ...d }, feeds: {} }), []);
for (const t of ['also only use 2 tabs and only 2 ops total please.', 'make roughing faster', 'can you change the stepdown to 1?', '2 tabs only']) assert.ok(looksLikeChange(t), t);
for (const t of ['what is a spring pass?', 'why is this slow?', 'is the feed ok?']) assert.ok(!looksLikeChange(t), t);
// --- reading the answer: brackets in the progress lines must not hide it, and a cut-off answer is not half used
assert.equal(extractJson('STATUS: Checking [T1] at [0, 44.5]\nSTATUS: "tabs"\n{"reply":"a","actions":[{"id":"b"}]}').reply, 'a');
assert.equal(extractJson('{"reply":"cut off","actions":[{"action":"update","id":"x"}'), null); assert.deepEqual(extractJson('```json\n{"a":[1]}\n```'), { a: [1] }); assert.deepEqual(extractJson('[1,2]'), [1, 2]);
// --- a saved job with {x, y} positions (as older versions stored them) gets its tabs
assert.deepEqual(cleanOp({ type: 'contour2d', params: { tabPoints: [{ x: 0, y: 44.5 }] } }, OPS, () => 'n').params.tabPoints, [[0, 44.5]]);
const q8 = [[0, 0, 0], [60, 0, 0], [60, 89, 0], [0, 89, 0]], T = [], quad = (a, b, c, e) => T.push(...a, ...b, ...c, ...a, ...c, ...e), up = p => [p[0], p[1], 12.7];
quad(...q8.map(up)); quad(q8[0], q8[3], q8[2], q8[1]); for (let i = 0; i < 4; i++) quad(q8[i], q8[(i + 1) % 4], up(q8[(i + 1) % 4]), up(q8[i]));
const cut = params => {
  const tool = { type: 'flat', diameter: 8, fluteLength: 25, stickout: 30, flutes: 2 }, ctx = { tris: Float32Array.from(T), tool, stock: { xmin: -20, ymin: -6, zmin: 0, xmax: 80, ymax: 95, zmax: 12.7 }, part: { xmin: 0, ymin: 0, zmin: 0, xmax: 60, ymax: 89, zmax: 12.7 }, warn: [], fixtures: [] };
  ctx.q = resolveParams('contour2d', { ...d, stepdown: 2, finishPasses: 2, stepover: 0.2, tabs: true, tabHeight: 3, tabWidth: 10, bottom: -0.2, ...params }, tool, { rigidity: 'medium', maxRpm: 24000 }).q;
  const out = runStrategy('contour2d', ctx), pts = out.passes[out.passes.length - 1].pts; let rises = 0;
  for (let i = 0; i < pts.length; i++) if (pts[(i + 1) % pts.length][2] > pts[i][2] + 1) rises++;
  return { tabs: ctx.tabs?.length || 0, rises, warn: ctx.warn };
};
for (const tabPoints of [[{ x: 0, y: 44.5 }, { x: 60, y: 44.5 }], [[0, 44.5], [60, 44.5]]]) { const r = cut({ tabMode: 'picked', tabCount: 2, tabPoints, springPasses: 0 }); assert.deepEqual([r.tabs, r.rises, r.warn], [2, 2, []]); }
{ const r = cut({ tabMode: 'picked', tabCount: 3, tabPoints: [[500, 500], [600, 1]], springPasses: 0 }); assert.equal(r.tabs, 3, 'wrong spots: automatic tabs instead of none'); assert.match(r.warn[0], /placed automatically/); }
{ const r = cut({ tabCount: 5, tabPoints: [], tabMode: 'picked', springPasses: 0 }); assert.equal(r.tabs, 5); }
{ const r = cut({ bottom: 5, tabHeight: 0, springPasses: 0 }); assert.equal(r.tabs, 0); assert.match(r.warn[0], /No tabs were left/); }
// --- moving a tool gives every place its number again
{ const { moveTool } = await import('../public/js/tools.js'), L = (...n) => n.map((number, i) => ({ id: 'abcd'[i], number })), out = l => l.map(t => t.id + t.number).join(' ');
  assert.equal(out(moveTool(L(1, 2, 3, 4), 0, 2)), 'b1 c2 a3 d4'); assert.equal(out(moveTool(L(1, 2, 5, 13), 3, 0)), 'd1 a2 b3 c4', 'no gaps are left'); assert.equal(out(moveTool(L(1, 1, 3), 2, 0)), 'c1 a2 b3', 'doubles are sorted out'); }
console.log('assistant changes: all checks passed');
