// A small part in a much bigger plate, through the real worker: only the part is machined, it still comes out complete, and a
// spot drill never goes deeper than a mark. Run: node test/plate.test.mjs
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { autoPlan } from '../public/js/autoplan.js';
import { OPS, opDefaults } from '../public/js/ops.js';
import { SimJob } from '../public/js/cam/simjob.js';

const slab = (x1, z0, h, holes) => { const s = new THREE.Shape([[0, 0], [x1, 0], [x1, 74], [0, 74]].map(v => new THREE.Vector2(...v))); for (const [x, y] of holes) s.holes.push(new THREE.Path().absarc(x, y, 3.25, 0, Math.PI * 2, true)); return new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false, curveSegments: 24 }).translate(0, 0, z0).attributes.position.array; };
const hi = [[10, 10], [10, 64], [60, 10], [60, 64]], tris = Float32Array.from([...slab(100, 0, 5, [...hi, [88, 20], [88, 54]]), ...slab(75, 5, 7, hi)]);
const bounds = { xmin: 0, ymin: 0, zmin: 0, xmax: 100, ymax: 74, zmax: 12 }, stock = { xmin: -5, xmax: 175, ymin: -3, ymax: 77, zmin: 0, zmax: 15 };
const limits = { maxFeedXY: 5000, maxFeedZ: 1500, rapid: 5000, minRPM: 8000, maxRPM: 24000, maxDOC: 3, maxDOCxD: 1, maxWOC: 6, maxSlotDepth: 1.5, maxSlotDepthxD: 0.5, maxToolDiameter: 12.7, rigidity: 'rigid', fixtureClearance: 3 };
const tools = [{ id: 'A', number: 1, type: 'flat', diameter: 8, flutes: 3, fluteLength: 22, stickout: 34, shankDiameter: 8 }, { id: 'S', number: 7, type: 'spot', diameter: 4, angle: 60, flutes: 2, fluteLength: 8, stickout: 30, shankDiameter: 4 }];
let reply; globalThis.self = { postMessage: m => { reply = m; } }; await import('../public/js/cam/worker.js');
const call = m => { self.onmessage({ data: { id: 1, ...m } }); if (!reply.ok) throw new Error(reply.error); return reply; };
call({ cmd: 'setModel', tris: new Float32Array(tris), bounds }); const { summary } = call({ cmd: 'analyze', stock }), found = call({ cmd: 'check', stock, tools, limits }); summary.holes = found.holes;
assert.ok(summary.insideArea > 1500 && summary.insideArea < 1900, 'the recess: ' + summary.insideArea);

const make = (o, seeStock = true) => { const tool = tools.find(t => t.id === o.toolId), params = { ...opDefaults(o.type), ...o.params }; return { tool, g: call({ cmd: 'generate', op: { type: o.type, params }, tool, machine: limits, stock, fixtures: [], useRemain: !!params.restOnly, seeStock }) }; };
const span = m => { let x = -Infinity, z = Infinity, cut = 0, p = null; for (let i = 0; i < m.length; i += 4) { if (m[i] === 4) continue; if (m[i] !== 0) { x = Math.max(x, m[i + 1]); z = Math.min(z, m[i + 3]); if (p) cut += Math.hypot(m[i + 1] - p[0], m[i + 2] - p[1]); } p = [m[i + 1], m[i + 2]]; } return { x, z, cut }; };

// the whole plan: every cut stays at the part, and nothing is left on it or cut into it
const plan = autoPlan({ summary, chain: found.chain, tools, limits, quality: 'Standard', margins: { left: 5, right: 75, front: 3, back: 3 } });
console.log(plan.operations.map(o => `${o.type}: ${o.name}`).join('\n'), plan.warnings); assert.deepEqual(plan.operations.map(o => o.type), ['face', 'adaptive', 'contour', 'flat', 'drill', 'contour2d']);
call({ cmd: 'stockReset', stock }); const entries = [];
for (const o of plan.operations) {
  for (const k of Object.keys(o.params)) assert.ok(OPS[o.type].params.some(p => p.key === k), `${o.type} has no setting ${k}`);
  const { tool, g } = make(o), hole = o.type === 'drill', r = call({ cmd: 'stockApply', moves: g.moves, tool, trim: !hole, ramp: hole ? 0 : 3 }), e = span(r.moves); assert.ok(r.moves.length, o.name); assert.ok(e.x <= 100 + 8, `${o.name} stays at the part: X${e.x}`);
  if (hole) assert.ok(Math.abs(e.z - 4.5) < 1e-3, 'the recess holes are marked 0.5 mm deep: Z' + e.z);
  entries.push({ op: { id: o.name, type: o.type, name: o.name }, tool, moves: r.moves, feeds: { rpm: 18000, feed: 1200, plunge: 300, ramp: 600 }, seconds: 60 });
}
const sim = new SimJob({ stock, entries, rapid: 5000, fixtures: [], maxCells: 300000, spots: true }, tris); while (!sim.run(5000)); const rep = sim.report();
assert.equal(rep.gouges.size, 0); assert.equal(rep.holder.length, 0); assert.ok(rep.spots.volume < 5, 'nothing left on the part: ' + rep.spots.volume.toFixed(1));

// clearing around the part is much less work than clearing the plate; a small step along the edge is still cleared
call({ cmd: 'stockReset', stock }); const len = area => span(make({ type: 'adaptive', toolId: 'A', params: { area } }).g.moves).cut, some = len('around the part'), all = len('whole stock'); console.log(`roughing: ${(some / 1000).toFixed(1)} m around the part, ${(all / 1000).toFixed(1)} m for the whole plate`); assert.ok(some < all * 0.35);

// a spot drill: refused through solid material, never deeper than 1 mm, whatever the setting says
const spot = p => make({ type: 'drill', toolId: 'S', params: { holeSelect: 'diameter range', minDia: 6, maxDia: 7, ...p } });
assert.throws(() => spot({ spotOnly: 0.5 }), /A spot drill can’t go through that/);
const blind = p => { const o = { type: 'drill', toolId: 'S', params: p }; return span(make(o, false).g.moves).z; }; assert.ok(Math.abs(blind({}) - 4.5) < 1e-3); assert.ok(Math.abs(blind({ spotOnly: 10 }) - 4) < 1e-3); assert.ok(Math.abs(blind({ spotOnly: true }) - 4.5) < 1e-3);
console.log('plate tests passed');
