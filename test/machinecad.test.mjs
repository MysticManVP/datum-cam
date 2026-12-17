// CAD machines: part tree from STEP text, the Fusion export format, standing upright, motion, travel, and AI edits.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as M from '../public/js/machinecad.js';
import { holderGeom } from '../public/js/tools.js';
import { box, R0, exported, at, parts } from './machine-fixture.mjs';

const near = (a, b, m, e = 0.15) => assert.ok(Math.abs(a - b) < e, `${m}: ${a} vs ${b}`);
// ---- any orientation ends up the same: upright, right numbers
let ref = null;
for (const [k, turn] of Object.entries(R0)) {
  const d = M.machineFromExport(exported(turn), 'test.datummachine'), c = M.analyzeMachine(d), n = M.machineNumbers(c);
  assert.ok(M.validCadConfig(c), k);
  const det = c.R[0][0] * (c.R[1][1] * c.R[2][2] - c.R[1][2] * c.R[2][1]) - c.R[0][1] * (c.R[1][0] * c.R[2][2] - c.R[1][2] * c.R[2][0]) + c.R[0][2] * (c.R[1][0] * c.R[2][1] - c.R[1][1] * c.R[2][0]);
  assert.equal(det, 1, k + ': not mirrored');
  near(n.travel.x, 300, k + ' X'); near(n.travel.y, 400, k + ' Y'); near(n.travel.z, 100, k + ' Z');
  assert.deepEqual(c.rangeFrom, { x: 'rails', y: 'rails', z: 'rails' });
  near(c.range.x[0], -50, 'X left'); near(c.range.y[0], 0, 'Y front'); near(c.range.z[0], -100, 'Z down');
  near(n.tableZ, 850, k + ': the bed is the frame, above the table'); near(n.clearance, 140, k + ': under the Z plate');
  near(c.nose[2], 1030, k + ': spindle nose');
  ref ??= n; assert.deepEqual(n, ref, k + ' gives the same machine');
  const id = i => d.nodes[i].id;
  assert.deepEqual(c.label, { [id(at('Moving:1'))]: 'z', [id(at('Z Axis:1'))]: 'x', [id(at('X Axis:1'))]: 'y' });
  assert.deepEqual(c.look[id(at('Panels:1'))], { opacity: 0.3, button: true });
  assert.equal(M.lookOf(d, c, at('Spindle v2:1')).color, M.SPINDLE_BLACK);
  assert.equal(M.lookOf(d, c, at('Z Plate:1')).color, M.GREY, 'everything else is grey');
  assert.equal(M.lookOf(d, c, at('Component1:1')).opacity, 0.3, 'panels pass their look to what is inside');
}

// ---- joints: exact limits, whichever way round they were drawn
const J = (one, two, dir, value, min, max) => ({ kind: 'slider', name: 'S', one: at(one), two: at(two), dir, value, min, max });
for (const flip of [1, -1]) {
  const s = (a, b, d, v, lo, hi) => flip > 0 ? J(a, b, d, v, lo, hi) : J(b, a, d, v, lo, hi); // moving part first or second
  const files = exported(R0.yUp, { joints: [
    s('Moving:1', 'Z Plate:1', [0, 1, 0], 10, 10 + (flip > 0 ? -90 : -5), 10 + (flip > 0 ? 5 : 90)),
    s('Linear Block:3', 'Linear Rail:3', [1, 0, 0], 0, flip > 0 ? -45 : -240, flip > 0 ? 240 : 45),
    s('Linear Block:1', 'Linear Rail:1', [0, 0, -1], 0, flip > 0 ? 0 : -390, flip > 0 ? 390 : 0),
    { kind: 'slider', one: 1, two: 2, dir: [0, 0], value: 0 }, { kind: 'revolute' }, null] });
  const d = M.machineFromExport(files, 'j.datummachine'), c = M.analyzeMachine(d), n = M.machineNumbers(c);
  assert.equal(d.joints.length, 3, 'unusable joints are ignored');
  assert.deepEqual(c.rangeFrom, { x: 'joint', y: 'joint', z: 'joint' });
  assert.deepEqual([c.range.x, c.range.y, c.range.z], [[-45, 240], [0, 390], [-90, 5]], 'limits from the current position, flip ' + flip);
  assert.deepEqual(n.travel, { x: 285, y: 390, z: 95 });
  assert.equal(c.label[d.nodes[at('X Axis:1')].id], 'y', 'a joint between two small parts moves their whole groups');
  assert.ok(!M.openQuestions(c).some(q => q.key.startsWith('travel')), 'joint limits need no check');
}
{ // drawn backwards compared with the rails: the direction with room wins
  const d = M.machineFromExport(exported(R0.upright, { joints: [J('Linear Block:1', 'Linear Rail:1', [0, 1, 0], 0, -400, 0)] }), 'b.datummachine'), c = M.analyzeMachine(d);
  assert.deepEqual(c.range.y, [0, 400]); assert.equal(c.rangeFrom.y, 'joint');
}
{ // joints to the whole assembly, and one without limits
  const d = M.machineFromExport(exported(R0.upright, { joints: [J('X Axis:1', 'Machine', [0, 1, 0], 0, 0, 380), J('Z Axis:1', 'X Axis:1', [1, 0, 0], 0, null, null), J('Moving:1', 'Z Axis:1', [0, 0, 1], 0, -80, 0)] }), 'a.datummachine'), c = M.analyzeMachine(d);
  assert.deepEqual(c.range.y, [0, 380]); assert.deepEqual(c.range.z, [-80, 0]);
  assert.equal(c.rangeFrom.x, 'rails', 'no limit on the joint: measured instead'); near(c.range.x[1] - c.range.x[0], 300, 'x');
}

{ // a work plate in the model is the bed, a block marking the work area above it is not, and the spoilboard is still asked for
  const i = parts.push(['Work Plate:1', 1, box(50, 50, 50, 550, 650, 80)]) - 1; parts.push(['Work area:1', 1, box(40, 40, 50, 560, 660, 110)]); const d = M.machineFromExport(exported(R0.yUp), 'p.datummachine'), c = M.analyzeMachine(d);
  assert.equal(c.bedPart, 'Work Plate'); assert.equal(c.spoilboard, null); near(M.machineNumbers(c).tableZ, 880, 'top of the plate');
  assert.match(M.openQuestions(c).find(q => q.key === 'spoilboard').text, /on top of the Work Plate/); assert.equal(M.referenceParts(d).length, 1); parts.splice(i, 2);
}

// ---- motion: the spindle nose follows the tool tip, the rest follows its axis
{
  const d = M.machineFromExport(exported(R0.yUp), 'm.datummachine'), c = M.analyzeMachine(d), rig = M.buildCadRig(THREE, d, c);
  const centre = name => { rig.root.updateMatrixWorld(true); let o; rig.root.traverse(q => { if (q.isMesh && q.userData.node === at(name)) o = q; }); return new THREE.Box3().setFromObject(o); };
  const b0 = centre('Beam:1'), f0 = centre('Frame:1'), p0 = centre('Z Plate:1');
  rig.pose(c.nose[0] + 100, c.nose[1] + 50, c.nose[2] - 60 - 25, 25); // a tool sticking out 25 mm
  const s = centre('Spindle v2:1'); near(s.min.z, c.nose[2] - 60, 'spindle nose sits 25 above the tip'); near((s.min.x + s.max.x) / 2, c.nose[0] + 100, 'spindle x');
  near(centre('Beam:1').min.y, b0.min.y + 50, 'gantry follows Y'); near(centre('Beam:1').min.x, b0.min.x, 'gantry ignores X');
  near(centre('Z Plate:1').min.x, p0.min.x + 100, 'carriage follows X'); near(centre('Z Plate:1').min.z, p0.min.z, 'carriage ignores Z'); near(centre('Frame:1').min.y, f0.min.y, 'frame stays');
  c.type = 'moving-table'; const q = M.cadPose(c, c.nose[0] + 10, c.nose[1] + 20, c.nose[2] - c.stickout - 5);
  assert.deepEqual([q.y, q.x, q.z], [[0, -20, 0], [10, 0, 0], [10, 0, -5]]);
  const panels = d.nodes[at('Panels:1')].id; c.type = 'gantry';
  rig.refresh(c, { [panels]: true }); let off = 0; rig.root.traverse(o => { if (o.isMesh && !o.visible) off++; }); assert.equal(off, 2, 'hiding a group hides what is inside');
}

// ---- the real collet nut and spindle are what must stay clear of the part
{
  const d = M.machineFromExport(exported(R0.yUp), 's.datummachine'), c = M.analyzeMachine(d), shape = M.spindleShape(d, c);
  assert.equal(shape.length, 2, 'collet, then body'); near(shape[0].r, Math.hypot(10, 10), 'collet radius'); assert.deepEqual([shape[0].z, shape[0].top, shape[1].z], [0, 30, 30]); near(shape[1].top, 220, 'to the top', 1.5); near(shape[1].r, Math.hypot(40, 40), 'body radius');
  const g = holderGeom({ diameter: 6, fluteLength: 18 }, shape);
  near(g.holderD, 2 * Math.hypot(10, 10), 'the nut replaces the default holder', 0.3); assert.equal(g.steps.length, 2);
  const own = holderGeom({ diameter: 6, fluteLength: 18, holder: { diameter: 50, length: 60 } }, shape);
  assert.deepEqual([own.holderD, own.holderL, own.steps[1].z], [50, 60, 60], "a tool's own holder is kept, with the spindle above it");
  assert.deepEqual(holderGeom({ diameter: 6 }).steps, [{ z: 0, r: 17.5, top: 45 }], 'no CAD machine: as before');
  const rig = M.buildCadRig(THREE, d, c); assert.equal(rig.spindleShown(), true);
  rig.refresh(c, { [d.nodes[at('Z Axis:1')].id]: true }); assert.equal(rig.spindleShown(), false);
}

// ---- edits from the AI are checked
{
  const d = M.machineFromExport(exported(R0.upright), 'e.datummachine'), c = M.analyzeMachine(d);
  const r = M.applyMachineActions(d, c, [
    { action: 'look', parts: [at('Table:1')], opacity: 50, button: true }, { action: 'look', parts: [999], opacity: 10 }, { action: 'look', parts: [at('Panels:1')], opacity: 0, color: 'red', visible: false },
    { action: 'set', field: 'spoilboard', value: 18 }, { action: 'set', field: 'xTravel', value: 280 }, { action: 'set', field: 'zTravel', value: 'lots' }, { action: 'set', field: 'controller', value: 'grblHAL' },
    { action: 'set', field: 'controller', value: '<b>' }, { action: 'set', field: 'maxRPM', value: 24000 }, { action: 'set', field: 'maxRPM', value: -4 }, { action: 'set', field: '__proto__', value: 1 },
    { action: 'moves', part: 0, axis: 'x' }, { action: 'explode' }, null], { controllers: ['grbl', 'grblHAL'] });
  assert.deepEqual(c.look[d.nodes[at('Table:1')].id], { button: true, opacity: 0.5 });
  assert.equal(c.look[d.nodes[at('Panels:1')].id].opacity, 0.05, 'never fully invisible by opacity');
  assert.deepEqual(r.hidden, { [d.nodes[at('Panels:1')].id]: true });
  assert.deepEqual(r.limits, { controller: 'grblHAL', maxRPM: 24000 });
  assert.equal(c.spoilboard, 18); assert.equal(M.machineNumbers(c).tableZ, 868); assert.equal(M.machineNumbers(c).travel.x, 280); assert.equal(c.rangeFrom.x, 'you');
  assert.equal(r.skipped.length, 6);
  M.measure(d, c); assert.equal(M.machineNumbers(c).travel.x, 280, 'a travel you set is never measured over');
  assert.match(M.treeForAI(d, c), /Panels \(2 shapes\)/); assert.doesNotMatch(M.treeForAI(d, c), /Component1/);
  for (const bad of [undefined, 'x', {}, [5, 'a']]) M.applyMachineActions(d, c, bad);
  const back = structuredClone(c.R); for (let i = 0; i < 4; i++) M.turnMachine(d, c, 'x'); assert.deepEqual(c.R, back, 'four quarter turns');
  assert.ok(!M.validCadConfig({ ...c, nose: [1, NaN, 2] })); assert.ok(!M.validCadConfig(null)); assert.ok(M.validCadConfig(JSON.parse(JSON.stringify(c))));
}

// ---- damaged files are refused
for (const f of [{}, { 'machine.json': new TextEncoder().encode('{"format":"x"}'), 'shapes.bin': new Uint8Array(4) }]) assert.throws(() => M.machineFromExport(f, 'x'), /not a Datum CAM machine/);
{ const f = exported(R0.upright); f['shapes.bin'] = f['shapes.bin'].slice(0, 400); assert.throws(() => M.machineFromExport(f, 'x'), /incomplete/); }
{ const f = exported(R0.upright), j = JSON.parse(new TextDecoder().decode(f['machine.json'])); j.nodes[2].parent = 9; f['machine.json'] = new TextEncoder().encode(JSON.stringify(j)); assert.throws(() => M.machineFromExport(f, 'x'), /damaged part tree/); }

// ---- STEP part tree: nesting, repeated parts, folded and escaped names
const step = `ISO-10303-21;
DATA;
#1=PRODUCT('r','My; CNC','',(#9));
#2=PRODUCT('a','Panels','',(#9));
#3=PRODUCT('b','Side','',(#9));
#11=PRODUCT_DEFINITION_FORMATION('',$,#1);
#12=PRODUCT_DEFINITION_FORMATION('',$,#2);
#13=PRODUCT_DEFINITION_FORMATION('',$,#3);
#21=PRODUCT_DEFINITION('','',#11,#9);
#22=PRODUCT_DEFINITION('','',#12,#9);
#23=PRODUCT_DEFINITION('','',#13,#9);
#31=NEXT_ASSEMBLY_USAGE_OCCURRENCE('Panels:1','Panels:1','',#21,#22,'');
#32=NEXT_ASSEMBLY_USAGE_OCCURRENCE('s1','Sid
e \\X2\\0142\\X0\\:1','',#22,#23,'');
#33=NEXT_ASSEMBLY_USAGE_OCCURRENCE('s2','Side:2','',#22,#23,'');
#41=PRODUCT_DEFINITION_SHAPE('',$,#23);
#42=PRODUCT_DEFINITION_SHAPE('',$,#22);
#51=SHAPE_DEFINITION_REPRESENTATION(#41,#61);
#52=SHAPE_DEFINITION_REPRESENTATION(#42,#63);
#61=SHAPE_REPRESENTATION('',(#9),#9);
#62=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#71,#72,#9),#9);
#63=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#73),#9);
#64=SHAPE_REPRESENTATION_RELATIONSHIP('','',#61,#62);
#71=MANIFOLD_SOLID_BREP('',#9);
#72=BREP_WITH_VOIDS('',#9,(#9));
#73=MANIFOLD_SOLID_BREP('',#9);
ENDSEC;`;
for (const text of [step, step.replace(/\n/g, '\r\n')]) {
  const t = M.parseStepTree(text);
  assert.deepEqual(t.list, [{ name: 'My; CNC', parent: -1 }, { name: 'Panels:1', parent: 0 }, { name: 'Side ł:1', parent: 1 }, { name: 'Side:2', parent: 1 }]);
  assert.deepEqual(t.solids, [2, 2, 3, 3, 1], "an assembly's own solid comes after its children");
}
{ // shapes that don't line up with the text fall back to the reader's own groups
  const b = box(0, 0, 0, 1, 1, 1), mesh = { name: 'A', attributes: { position: { array: [...b.pos] } }, index: { array: [...b.idx] } };
  const d = M.machineFromStep({ meshes: [mesh], root: { name: '', meshes: [], children: [{ name: 'Grp', meshes: [0], children: [] }] } }, step, 'f.step');
  assert.equal(d.nodes[d.meshes[0].node].name, 'Grp');
}
assert.deepEqual(M.makeNodes([{ name: 'R', parent: -1 }, { name: 'P', parent: 0 }, { name: 'P', parent: 0 }]).map(n => n.id), ['R', 'R/P', 'R/P#2']);
console.log('machinecad tests passed');
