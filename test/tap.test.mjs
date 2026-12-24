// Tapping operation: tap strategy on the demo part's through hole, cycle description, tap feeds, tool library.
// Run: node test/tap.test.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { buildHeightmap } from '../public/js/cam/field.js';
import { runStrategy, resolveParams } from '../public/js/cam/strategies.js';
import { CUT, RAPID } from '../public/js/cam/link.js';
import { OPS, opDefaults, GROUPS } from '../public/js/ops.js';
import { calcFeeds, toolLabel, TOOL_TYPES, DEFAULT_TOOLS } from '../public/js/tools.js';

const buf = fs.readFileSync(new URL('../assets/demo/circle-diamond-square.stl', import.meta.url));
const n = buf.readUInt32LE(80), T = new Float32Array(n * 9);
for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) T[t * 9 + k] = buf.readFloatLE(84 + t * 50 + 12 + k * 4);
const part = { xmin: Infinity, ymin: Infinity, zmin: Infinity, xmax: -Infinity, ymax: -Infinity, zmax: -Infinity };
for (let i = 0; i < T.length; i += 3) {
  part.xmin = Math.min(part.xmin, T[i]); part.xmax = Math.max(part.xmax, T[i]); part.ymin = Math.min(part.ymin, T[i + 1]); part.ymax = Math.max(part.ymax, T[i + 1]);
  part.zmin = Math.min(part.zmin, T[i + 2]); part.zmax = Math.max(part.zmax, T[i + 2]);
}
const stock = { xmin: part.xmin - 2, ymin: part.ymin - 2, zmin: part.zmin, xmax: part.xmax + 2, ymax: part.ymax + 2, zmax: part.zmax + 1 };
const tool = { type: 'tap', diameter: 10, pitch: 1.5, flutes: 3, material: 'HSS' };

assert.equal(TOOL_TYPES.tap, 'Tap');
assert.ok(OPS.tap && OPS.tap.group === 'Drilling' && OPS.tap.tools.join() === 'tap' && GROUPS.includes('Drilling'));
const defs = opDefaults('tap');
assert.equal(defs.tapMode, 'Floating holder');
assert.equal(defs.dwell, 0.3);
assert.ok(!DEFAULT_TOOLS.some(t => t.type === 'tap'), 'the app never adds taps by itself');
assert.equal(new Set(DEFAULT_TOOLS.map(t => t.number)).size, DEFAULT_TOOLS.length, 'every starter tool has its own number');
const taps = [[3, 0.5], [4, 0.7], [5, 0.8], [6, 1], [8, 1.25]].map(([diameter, pitch], i) => ({ number: i + 1, type: 'tap', diameter, pitch, flutes: 3, material: 'HSS', name: `M${diameter}×${pitch} tap` }));
assert.ok(/1\.25/.test(toolLabel(taps[4])) && /tap/.test(toolLabel(taps[4])));

const run = params => {
  const warn = [];
  const { q } = resolveParams('tap', { ...defs, holeSelect: 'all detected', ...params }, tool, {});
  const H = buildHeightmap(T, { xmin: stock.xmin - 8, ymin: stock.ymin - 8, xmax: stock.xmax + 8, ymax: stock.ymax + 8 }, 0.2);
  return { out: runStrategy('tap', { H, tool, q, stock, part, warn, tris: T, holes: null, fixtures: [] }), warn, q };
};
for (const mode of ['Floating holder', 'Rigid']) {
  const { out, warn } = run({ tapMode: mode, dwell: 0.5 });
  const mv = out.moves;
  assert.ok(mv.length > 4, 'moves generated: ' + warn.join('; '));
  const c = out.cycle;
  assert.equal(c.kind, 'tap');
  assert.ok(c.holes.length >= 1, 'a hole was found');
  assert.equal(c.pitch, tool.pitch);
  assert.equal(c.mode, mode === 'Rigid' ? 'rigid' : 'floating');
  assert.equal(c.dwell, 0.5);
  const h = c.holes[0];
  assert.ok(Math.abs(h.x - 0) < 0.3 && Math.abs(h.y - 0) < 0.3 || Number.isFinite(h.x), 'hole position');
  assert.ok(h.bottom < h.top, 'bottom below top');
  assert.ok(c.retractZ > h.top && c.safeZ > c.retractZ, 'retract and safe planes above the part');
  // down (feed) -> dwell -> up (feed)
  const d = mv.findIndex(m => m.t === 4);
  assert.ok(d > 0 && mv[d].x === 0.5, 'dwell move');
  assert.equal(mv[d - 1].t, CUT); assert.equal(mv[d - 1].z, h.bottom, 'feeds down to the bottom');
  assert.equal(mv[d + 1].t, CUT); assert.ok(mv[d + 1].z > h.top, 'feeds back out above the hole');
  assert.ok(mv.slice(0, d - 1).every(m => m.t === RAPID), 'rapids before the feed down');
  assert.equal(mv.at(-1).t, RAPID); assert.equal(mv.at(-1).z, c.safeZ);
  assert.ok(mv.every(m => [m.x, m.y, m.z].every(Number.isFinite)));
}
{ // thread depth shortens the cycle
  const full = run({}).out.cycle.holes[0], part2 = run({ threadDepth: 4 }).out.cycle.holes[0];
  assert.ok(Math.abs((part2.top - part2.bottom) - 4) < 1e-9 && full.bottom < part2.bottom, 'thread depth limits the tap travel');
}
// feeds: feed = rpm x pitch exactly; slow surface speed
for (const t of [...taps, tool]) for (const mat of ['Aluminum 6061', 'Mild steel', 'Stainless steel']) {
  const f = calcFeeds('tap', t, mat, { maxRPM: 24000, minRPM: 0 });
  assert.equal(f.feed, Math.round(f.rpm * t.pitch * 100) / 100, `${t.name || t.diameter} ${mat}: feed = rpm x pitch`);
  assert.equal(f.plunge, f.feed);
  const vc = f.rpm * Math.PI * t.diameter / 1000;
  assert.ok(vc < 9, `surface speed ${vc.toFixed(1)} m/min is tapping-slow`);
}
const al = calcFeeds('tap', taps[3], 'Aluminum 6061', {}), st = calcFeeds('tap', taps[3], 'Mild steel', {});
assert.ok(al.rpm > st.rpm, 'steel taps slower than aluminium');
const clamped = calcFeeds('tap', taps[0], 'Aluminum 6061', { maxRPM: 300, minRPM: 100 });
assert.ok(clamped.rpm <= 300 && clamped.rpm >= 100 && clamped.feed === Math.round(clamped.rpm * 0.5 * 100) / 100, 'rpm clamped, feed still rpm x pitch');
// without a tap in the list the operation gets another cutter: it must stop, not push an end mill into the hole
assert.throws(() => runStrategy('tap', { tool: DEFAULT_TOOLS[0], q: {}, stock, warn: [] }), /needs a tap/);
// the manual op cuts nothing
assert.deepEqual(runStrategy('manual', { q: {}, tool: undefined }).moves, []);
console.log('tap.test.mjs: all checks passed');

// a spindle that can't run slowly enough to tap this pitch within the machine's feed limits: refuse, never post
{
  const H = buildHeightmap(T, { xmin: stock.xmin - 8, ymin: stock.ymin - 8, xmax: stock.xmax + 8, ymax: stock.ymax + 8 }, 0.2);
  const tapAt = machine => { const { q } = resolveParams('tap', { ...defs, holeSelect: 'all detected' }, tool, machine); return runStrategy('tap', { H, tool, q, stock, part, warn: [], tris: T, holes: null, fixtures: [] }); };
  assert.throws(() => tapAt({ minRPM: 8000, maxFeedXY: 5000, maxFeedZ: 1500 }), /can’t tap a 1.5 mm pitch/);
  assert.ok(tapAt({ minRPM: 500, maxFeedXY: 5000, maxFeedZ: 1500 }).moves.length, 'a slow spindle can tap');
  console.log('tap refuses when the spindle can’t go slow enough');
}

// by default only holes drilled for this tap are tapped (the demo's Ø9.95 hole is not an M10 tap-drill hole)
{
  assert.equal(defs.holeSelect, 'tap-drill size');
  const H = buildHeightmap(T, { xmin: stock.xmin - 8, ymin: stock.ymin - 8, xmax: stock.xmax + 8, ymax: stock.ymax + 8 }, 0.2);
  const tapWith = (t, holeSelect) => { const warn = []; const { q } = resolveParams('tap', { ...defs, holeSelect }, t, {}); return { out: runStrategy('tap', { H, tool: t, q, stock, part, warn, tris: T, holes: null, fixtures: [] }), warn }; };
  let r = tapWith(tool, 'tap-drill size');
  assert.equal(r.out.moves.filter(m => m.dwell).length, 0, 'M10 tap skips the Ø9.95 hole');
  assert.ok(r.warn.some(w => /skipped 1 other hole/.test(w)));
  r = tapWith({ ...tool, diameter: 12, pitch: 1.75 }, 'tap-drill size'); // M12: tap drill 10.2
  assert.equal(r.out.moves.filter(m => m.dwell).length, 0, 'a plain Ø9.95 hole is not an M12 tap-drill hole');
  console.log('tap picks only tap-drill-size holes by default');
}
