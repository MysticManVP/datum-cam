// Splitting a job into files: names, order, program steps and the run sheet. Run: node test/fileset.test.mjs
import assert from 'node:assert/strict';
import { slug, toolSlug, perTool, perOperation, operationFiles, runSheet } from '../public/js/fileset.js';

const T1 = { number: 1, type: 'flat', diameter: 6, name: '6 mm flat 2FL' }, T5 = { number: 5, type: 'vbit', diameter: 12.7, angle: 90 }, T12 = { number: 12, type: 'tap', diameter: 5, pitch: 0.8 };
const e = (name, tool, seconds = 60) => ({ op: { name, type: 'face', stats: { seconds } }, tool });
const pause = { op: { name: 'Flip clamp', type: 'manual' }, tool: null };

assert.equal(slug('  Wall finish (waterline) '), 'Wall-finish-waterline');
assert.equal(slug('Bohrung Ø5 – größe/90°'), 'Bohrung-D5-gro-e-90deg');
assert.equal(slug('../../etc\\x'), 'etc-x', 'no paths'); assert.equal(slug('…'), '');
assert.deepEqual([T1, T5, T12, { type: 'bull', diameter: 6, cornerRadius: 1 }, { type: 'drill', diameter: 4.2 }, { type: 'thread', diameter: 3.2 }].map(t => toolSlug(t)),
  ['6mm-flat', '90deg-vbit', 'M5x0.8-tap', '6mm-bull-R1', '4.2mm-drill', '3.2mm-threadmill']);
assert.equal(toolSlug({ type: 'flat', diameter: 3.175 }, 'inch'), '0.125in-flat');

const job = [pause, e('Face', T1), e('Adaptive Clearing', T1), pause, e('2D Chamfer', T5)];
assert.deepEqual(perOperation(job).map(g => g.list.length), [2, 2, 1], 'program steps stay with their operation');
assert.deepEqual(perTool(job).map(g => g.list.length), [4, 1]);
assert.deepEqual(perOperation([pause]), []);

const one = operationFiles([{ name: 'Setup 1', entries: job }], { job: 'My bracket', ext: 'nc', units: 'mm' });
assert.deepEqual(one.map(f => f.name), ['My-bracket_01_Face_T1_6mm-flat.nc', 'My-bracket_02_Adaptive-Clearing_T1_6mm-flat.nc', 'My-bracket_03_2D-Chamfer_T5_90deg-vbit.nc']);
const two = operationFiles([{ name: 'Top', entries: job }, { name: 'Flipped', workOffset: 'G55', entries: [e('Face', T1)] }], { job: 'x', ext: 'nc' });
assert.equal(two[0].name, 'x_S1-Top_01_Face_T1_6mm-flat.nc'); assert.equal(two[3].name, 'x_S2-Flipped_04_Face_T1_6mm-flat.nc');
// many operations with the same name: still unique, and sorting by name is the run order
const many = operationFiles([{ name: 'S', entries: Array.from({ length: 120 }, () => e('Drill', T1)) }], { job: 'x', ext: 'nc' }).map(f => f.name);
assert.equal(new Set(many).size, 120); assert.deepEqual([...many].sort(), many);

const sheet = runSheet(two, { job: 'x', fmtTime: s => `${s} s`, note: ', then re-zero Z only' });
assert.match(sheet, /4 files, about 240 s/); assert.match(sheet, /Same tool \(T1\)/); assert.match(sheet, /Load T5 .*re-zero Z only/); assert.match(sheet, /== Flipped \(G55\) ==/);
assert.equal(sheet.match(/re-zero Z only/g).length, 1, 'not where X, Y and Z are set anyway');
console.log('file set tests passed');
