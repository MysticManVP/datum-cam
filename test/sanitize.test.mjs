// Cleaning of projects, tool libraries and templates that come from files, and what the AI may not write.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { OPS } from '../public/js/ops.js';
import { TOOL_TYPES } from '../public/js/tools.js';
import { postProcess } from '../public/js/post.js';
import { parseStepTree } from '../public/js/machinecad.js';
import { cleanOp, cleanProject, cleanTool, cleanTools, isRawCode, countRawCode } from '../public/js/sanitize.js';

const id = () => 'new', types = Object.keys(TOOL_TYPES);
const raw = text => ({ id: 'a', type: 'manual', name: 'Code', params: { manualKind: 'custom code', manualText: text } });
const post = (op, tool = null, postName = 'grbl') => postProcess([{ op, tool, moves: new Float32Array(0) }], { post: postName, units: 'mm', safeZ: 10 });

// custom G-code keeps its lines through save, reopen and post
{
  const code = '; lift\r\nG53 G0 Z0\nG91\nG0 Z5\nG90';
  let op = raw(code);
  for (let i = 0; i < 3; i++) op = cleanOp(JSON.parse(JSON.stringify(op)), OPS, id);
  assert.equal(op.params.manualText, '; lift\nG53 G0 Z0\nG91\nG0 Z5\nG90');
  assert.match(post(op), /^; lift\nG53 G0 Z0\nG91\nG0 Z5\nG90$/m);
  const p = cleanProject({ ops: [], setups: [{ id: 's', ops: [raw(code)] }] }, { ops: OPS, newId: id, defaultStock: {}, origins: [] });
  assert.equal(p.setups[0].ops[0].params.manualText.split('\n').length, 5);
  assert.equal(cleanOp(raw('G0\u0000 X1\u2028'), OPS, id).params.manualText.includes('\u0000'), false);
  const long = Array.from({ length: 2000 }, (_, i) => `G1 X${i}`).join('\n');
  assert.equal(cleanOp(raw(long), OPS, id).params.manualText, long, 'long code is not cut short');
}
// other text still loses line breaks
assert.equal(cleanOp({ ...raw('x'), name: 'A\nG0 Z-50' }, OPS, id).name, 'A G0 Z-50');

// tool numbers and sizes can only be numbers
{
  const t = cleanTool({ id: 'x', type: 'flat', diameter: '6', number: '1 G53 G0 Z-100', flutes: '<b>2</b>', fluteLength: '18', holder: { diameter: '30', length: '<i>' } }, types, id);
  assert.equal(t.number, undefined); assert.equal(t.flutes, undefined);
  assert.equal(t.diameter, 6); assert.equal(t.fluteLength, 18); assert.deepEqual(t.holder, { diameter: 30 });
  assert.equal(cleanTool({ type: 'flat', diameter: 6, number: '4' }, types, id).number, 4);
  for (const number of [0, -1, 1.5, true, null, {}]) assert.equal(cleanTool({ type: 'flat', diameter: 6, number }, types, id).number, undefined);
  const lib = cleanTools([{ type: 'flat', diameter: 6, number: 3 }, { type: 'flat', diameter: 3, number: 'x' }, { type: 'nope', diameter: 1 }], types, id);
  assert.deepEqual(lib.map(x => x.number), [3, 4]);
  const cut = number => [1, number].map(n => ({ op: { name: 'A', type: 'face', feeds: { rpm: 1000, feed: 100 } }, tool: { number: n, diameter: 6, type: 'flat' }, moves: new Float32Array([0, 0, 0, 5, 1, 5, 5, -1]) }));
  assert.throws(() => postProcess(cut('2 G0 Z-9'), { post: 'linuxcnc', units: 'mm', safeZ: 10 }), /whole tool number/);
  assert.match(postProcess(cut(2), { post: 'linuxcnc', units: 'mm', safeZ: 10 }), /^T2 M6$/m);
}

// raw G-code is recognised wherever it could come in
assert.ok(isRawCode('manual', { manualKind: 'pause' }, { manualKind: 'custom code' })); assert.ok(isRawCode('manual', { manualKind: 'custom code' }, undefined));
assert.ok(!isRawCode('manual', { manualKind: 'pause' })); assert.ok(!isRawCode('face', { manualKind: 'custom code' }));
assert.equal(countRawCode({ ops: [raw('G0')], setups: [{ ops: [raw('G1'), { type: 'face' }] }, null] }), 2); assert.equal(countRawCode(null), 0);
// every place that applies AI output goes through that check
{
  const app = fs.readFileSync('public/js/app.js', 'utf8'), body = name => app.slice(app.indexOf(`function ${name}(`)).split(/\n}\r?\n/)[0];
  assert.match(body('applyPlanOps'), /isRawCode\(o\.type, o\.params\)/);
  assert.match(body('applyActions'), /isRawCode\(op\.type, op\.params, a\.params\)/); assert.match(body('applyActions'), /isRawCode\(a\.op\.type, a\.op\.params\)/);
}

// a STEP file full of quotes must not hang the reader
{
  const at = Date.now();
  parseStepTree(`#1=PRODUCT(${"''".repeat(5000)}`);
  assert.ok(Date.now() - at < 2000, 'STEP reader took too long');
}
console.log('sanitize tests passed');
