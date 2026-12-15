// Safety checks: complete-job check, swept clamp test, and the G-code motion reader
// (with no false alarms on any post processor's real output).
// Run: node test/checks.test.mjs
import assert from 'node:assert/strict';
import { requireComplete, sweptBox, inspectMotion, travelCheck } from '../public/js/checks.js';
import { postProcess, postSetups, POSTS } from '../public/js/post.js';

// --- every operation must be postable, and the error names the ones that aren't
const ops = [{ name: 'Rough', status: 'ok' }, { name: 'Finish', status: 'error' }, { name: 'Drill', status: 'error' }];
assert.throws(() => requireComplete(ops, o => o.status === 'ok'), /Finish, Drill/);
assert.equal(requireComplete(ops.slice(0, 1), o => o.status === 'ok').length, 1);
assert.throws(() => requireComplete([undefined], () => true), /missing operation/);

// --- swept box: a move that passes through a clamp is caught even when both ends are clear
const clamp = { xmin: 3, xmax: 5, ymin: -1, ymax: 1, ztop: 5 };
assert.equal(sweptBox([0, 0, 3], [10, 0, 3], clamp, 1), 0.2, 'rapid straight through the clamp');
assert.equal(sweptBox([10, 0, 0], [0, 0, 0], clamp, 1), 0.4, 'same, other direction');
assert.equal(sweptBox([0, 0, 8], [10, 0, 8], clamp, 1), null, 'above the clamp');
assert.equal(sweptBox([0, 0, 0], [0, 10, 0], clamp, 1), null, 'beside the clamp');
assert.equal(sweptBox([4, 0, 10], [4, 0, 0], clamp, 0), 0.5, 'plunge into the clamp');
assert.equal(sweptBox([0, 5, 3], [10, 5, 3], clamp, 1), null, 'passes the clamp with room to spare');
assert.equal(sweptBox([4, 0, 3], [4, 0, 3], clamp, 1), 0, 'standing inside the clamp');

// --- motion reader catches what text searches missed
assert.deepEqual(inspectMotion('G90G21\nM03\nG01X5F10\nM05\nG0Z2'), []);
const bad = {
  'cut before spindle (no spaces)': 'G90 G21\nG01X1',
  'units only in a comment': '(G90 G21)\nG0 X0',
  'modal cut after M5': 'G21 G90 M3\nG1 X1\nM5\nX2',
  'units change': 'G21 G90\nG20',
  'NaN coordinate': 'G21 G90\nG0 XNaN',
  'Infinity coordinate': 'G21 G90\nG0 X-Infinity',
  'move in G91': 'G21 G90\nG91\nG0 X5',
  'no G90': 'G21\nM3\nG1 X1',
};
for (const [what, code] of Object.entries(bad)) assert.ok(inspectMotion(code).length, what);

// --- no false alarms on real programs from every post, in every tool-change mode
const mv = (...m) => new Float32Array(m.flat());
const tap = { number: 9, diameter: 6, type: 'tap', name: 'M6 tap' };
const entries = [
  { op: { name: 'Face', type: 'face', feeds: { rpm: 18000, feed: 1000, plunge: 250, ramp: 500, coolant: 'air' } }, tool: { number: 1, diameter: 6, type: 'flat' },
    moves: mv([0, 0, 0, 10], [0, 0, 0, 1], [2, 0, 0, -1], [1, 10, 0, -1], [3, 20, 0, -1.5], [1, 20, 5, -1.5], [1, 25, 10, -1.5], [1, 30, 20, -1.5], [0, 20, 0, 10]) },
  { op: { name: 'Pause', type: 'manual', params: { manualKind: 'pause', manualText: 'Check the clamps' } }, tool: null, moves: null },
  { op: { name: 'Drill', type: 'drill', feeds: { rpm: 8000, feed: 480, plunge: 480 } }, tool: { number: 6, diameter: 5, type: 'drill' },
    moves: mv([0, 5, 5, 10], [2, 5, 5, -5], [4, 0.5, 0, -5], [0, 5, 5, 10]) },
  { op: { name: 'Tap', type: 'tap', feeds: { rpm: 300 } }, tool: tap, moves: mv([0, 5, 5, 10]),
    cycle: { mode: 'floating', pitch: 1, safeZ: 10, retractZ: 2, dwell: 0.2, holes: [{ x: 5, y: 5, bottom: -8 }, { x: 15, y: 5, bottom: -8 }] } },
];
let programs = 0;
for (const post of Object.keys(POSTS)) {
  for (const toolChange of ['pause', 'probe', 'm6']) {
    for (const units of ['mm', 'inch']) {
      const opts = { post, units, toolChange, programName: 'test', wcs: [0, 0, 0], safeZ: 15, spindleDelay: 2, forceFirstToolChange: toolChange === 'probe' };
      const single = postProcess(entries, opts);
      assert.deepEqual(inspectMotion(single), [], `${post} ${toolChange} ${units}`);
      const multi = postSetups([{ name: 'Top', workOffset: 'G54', entries }, { name: 'Bottom', workOffset: 'G55', wcs: [0, 0, 2], entries }], opts);
      assert.deepEqual(inspectMotion(multi), [], `${post} ${toolChange} ${units} two setups`);
      programs += 2;
    }
  }
  // rigid tapping with the G84 cycle where the controller has one
  if (POSTS[post].cycles) {
    const rigid = [{ ...entries[3], cycle: { ...entries[3].cycle, mode: 'rigid' } }];
    assert.deepEqual(inspectMotion(postProcess(rigid, { post, units: 'mm', wcs: [0, 0, 0], safeZ: 15 })), [], `${post} rigid tap`);
    programs++;
  }
}
console.log(`checks tests passed (${programs} real programs read without false alarms)`);

// --- names can't add G-code lines (a line break in an operation, tool, setup or program name)
const evil = 'Rough\nG0 X500 Z-50\n(';
const named = [{ ...entries[0], op: { ...entries[0].op, name: evil }, tool: { ...entries[0].tool, name: evil } }, { ...entries[1], op: { ...entries[1].op, params: { manualKind: 'pause', manualText: evil } } }];
for (const post of Object.keys(POSTS)) {
  const code = postSetups([{ name: evil, workOffset: 'G54', entries: named }, { name: evil, workOffset: 'G55', entries: named }], { post, units: 'mm', toolChange: 'pause', programName: evil, wcs: [0, 0, 0], safeZ: 15 });
  assert.ok(!code.split('\n').some(l => /^\s*(N\d+\s*)?G0 X500/.test(l)), `${post}: a name became a G-code line`);
  assert.deepEqual(inspectMotion(code), [], `${post}: names leave the program valid`);
}
console.log('names stay inside comments for every post');

// --- machine travel: a through hole goes into the spoilboard, it doesn't leave the machine
{
  const env = { min: [0, 0, 0], max: [800, 800, 100] }, off = [-380, -380, 0]; // stock bottom at part Z0, on the bed
  const op = (name, z0, z1, x0 = 0, x1 = 40) => ({ name, min: [x0, 0, z0], max: [x1, 40, z1] });
  let r = travelCheck([op('Face', 9, 20), op('Drill', -2, 20)], off, env, 0);
  assert.deepEqual(r.bad, []); assert.ok(Math.abs(r.below - 2) < 1e-9, 'drill tip 2 mm below the stock');
  r = travelCheck([op('Too deep', -8, 20)], off, env, 0);
  assert.deepEqual(r.bad, ['Z- by 8.0'], 'far below the bed is still a problem'); assert.deepEqual(r.ops, ['Too deep']);
  r = travelCheck([op('High', 0, 104)], off, env, 0); assert.deepEqual(r.bad, ['Z+ by 4.0']);
  r = travelCheck([op('Side', 0, 20, -400, 10)], off, env, 0); assert.deepEqual(r.bad, ['X- by 20.0']);
  r = travelCheck([op('Drill', -2, 20)], [-380, -380, 10], env, 0); // bed 10 mm below the machine's reach
  assert.equal(r.bad.length, 1, 'a bed the tool cannot reach is a problem');
}
console.log('machine travel tests passed');
