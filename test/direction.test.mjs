// Cut direction: which side of the cutter does the material come off? Every operation is cut out of a real block, and the
// material under each step is counted left and right of the way the cutter goes. A climb cut (clockwise spindle) has it on
// the right. Run: node test/direction.test.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';

import { OPS, opDefaults, oldDirection } from '../public/js/ops.js';
import { cleanOp } from '../public/js/sanitize.js';
import { resetPartParams } from '../public/js/templates.js';

const replies = []; globalThis.self = { postMessage: m => replies.push(m) };
await import('../public/js/cam/worker.js');
const call = msg => { replies.length = 0; globalThis.self.onmessage({ data: { id: 1, ...msg } }); const r = replies[0]; if (!r?.ok) throw new Error(r?.error || 'no reply'); return r; };

const buf = fs.readFileSync(new URL('../assets/demo/circle-diamond-square.stl', import.meta.url)), n = buf.readUInt32LE(80), T = new Float32Array(n * 9);
for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) T[t * 9 + k] = buf.readFloatLE(84 + t * 50 + 12 + k * 4);
const b = { xmin: Infinity, ymin: Infinity, zmin: Infinity, xmax: -Infinity, ymax: -Infinity, zmax: -Infinity };
for (let i = 0; i < T.length; i += 3) for (const [k, a] of ['x', 'y', 'z'].entries()) { b[a + 'min'] = Math.min(b[a + 'min'], T[i + k]); b[a + 'max'] = Math.max(b[a + 'max'], T[i + k]); }
const stock = { xmin: b.xmin - 2, ymin: b.ymin - 2, zmin: b.zmin, xmax: b.xmax + 2, ymax: b.ymax + 2, zmax: b.zmax + 1 };
const machine = { maxDOC: 3, maxDOCxD: 1, maxWOC: 6, maxSlotDepth: 1.5, maxSlotDepthxD: 0.5 };
const flat = { type: 'flat', diameter: 6, fluteLength: 20 }, ball = { type: 'ball', diameter: 6, fluteLength: 20 }, mill = { type: 'thread', diameter: 3, pitch: 1, fluteLength: 20 };
call({ cmd: 'setModel', tris: T, bounds: b });

// share of the material that comes off on the right, how often the cutter lifts, and how far it cuts
function measure(moves, tool, before) {
  const res = 0.25, R = tool.diameter / 2, nx = Math.ceil((stock.xmax - stock.xmin) / res) + 1, ny = Math.ceil((stock.ymax - stock.ymin) / res) + 1, h = new Float32Array(nx * ny).fill(stock.zmax), m = Math.ceil(R / res) + 1;
  if (before) h.set(before);
  let p = null, left = 0, right = 0, lifts = 0, length = 0;
  for (let i = 0; i < moves.length; i += 4) {
    const t = moves[i], q = [moves[i + 1], moves[i + 2], moves[i + 3]]; if (t === 4) continue;
    if (p && t === 0 && q[2] > p[2] + 0.01) lifts++;
    if (p && t !== 0) {
      const L = Math.hypot(q[0] - p[0], q[1] - p[1]), steps = Math.max(1, Math.ceil(L / 0.25)), ux = L ? (q[0] - p[0]) / L : 0, uy = L ? (q[1] - p[1]) / L : 0; length += L;
      for (let s = 1; s <= steps; s++) {
        const x = p[0] + (q[0] - p[0]) * s / steps, y = p[1] + (q[1] - p[1]) * s / steps, z = p[2] + (q[2] - p[2]) * s / steps, ci = Math.round((x - stock.xmin) / res), cj = Math.round((y - stock.ymin) / res);
        for (let j = Math.max(0, cj - m); j <= Math.min(ny - 1, cj + m); j++) for (let k = Math.max(0, ci - m); k <= Math.min(nx - 1, ci + m); k++) {
          const dx = stock.xmin + k * res - x, dy = stock.ymin + j * res - y, r = Math.hypot(dx, dy); if (r > R) continue;
          const low = z + (tool.type === 'ball' ? R - Math.sqrt(R * R - r * r) : 0), c = j * nx + k, off = h[c] - low; if (off <= 1e-4) continue;
          h[c] = low; if (t !== 1) continue; // (going down is no cut along the material)
          const side = ux * dy - uy * dx; if (side < 0) right += off; else left += off;
        }
      }
    }
    p = q;
  }
  return { right: right / (left + right || 1), lifts, length, h };
}
const gen = (type, tool, params) => call({ cmd: 'generate', op: { type, params: { ...opDefaults(type), ...params } }, tool, machine, stock, fixtures: [] });
const pct = v => `${Math.round(v * 100)}%`.padStart(4);
const holes = { holeSelect: 'picked points', path: [[0, 0, 5]], holeDia: 14, top: 5, bottom: 1 };
const jobs = [['face', flat], ['adaptive', flat], ['adaptive2d', flat], ['pocket', flat], ['contour2d', flat], ['contour', flat], ['ramp', flat], ['horizontal', flat], ['flat', flat], ['steepShallow', ball], ['parallel', ball], ['scallop', ball], ['spiral', ball], ['morphedSpiral', ball], ['radial', ball], ['bore', flat, holes], ['circular', flat, holes]];

// finishing is measured on what roughing leaves behind
const rough = measure(gen('adaptive', flat, { radialLeave: 0.5, axialLeave: 0.5 }).moves, flat).h, FINISH = ['contour', 'ramp', 'horizontal', 'flat', 'steepShallow', 'parallel', 'scallop', 'spiral', 'morphedSpiral', 'radial'];
const out = {};
for (const [type, tool, extra = {}] of jobs) {
  const opts = OPS[type].params.find(p => p.key === 'direction')?.options || [], line = [];
  for (const direction of opts) { const r = gen(type, tool, { ...extra, direction }), m = measure(r.moves, tool, FINISH.includes(type) ? rough : null); (out[type] ||= {})[direction] = m; line.push(`${direction} ${pct(m.right)} right, ${String(m.lifts).padStart(3)} lifts, ${(m.length / 1000).toFixed(1)} m`); }
  console.log(type.padEnd(14), line.join(' | '));
}
for (const [type, d] of Object.entries(out)) {
  assert.ok(d.climb.right > 0.55 && d.conventional.right < 0.45, `${type}: climb has the material on the right, conventional on the left`);
  const off = a => { let n = 0; for (let i = 0; i < a.h.length; i++) n += Math.abs(a.h[i] - d.climb.h[i]); return n / a.h.length; }; // mean difference in mm
  assert.ok(off(d.conventional) < 0.03, `${type}: the same stock is left either way, ${off(d.conventional).toFixed(3)} mm`);
  if (d.both) { assert.ok(off(d.both) < 0.03, `${type}: and with both, ${off(d.both).toFixed(3)} mm`); assert.ok(Math.abs(d.both.right - d.climb.right) > 0.01 && d.both.right > d.conventional.right, `${type}: both is not the same as climb`); }
}
for (const t of ['face', 'parallel', 'radial']) assert.ok(out[t].both.lifts < out[t].climb.lifts / 2, `${t}: back and forth hardly lifts`);

// a separate finishing pass climbs, also with "both"
{ const f = d => measure(gen('contour2d', flat, { direction: d, wallFinish: 'once at full depth', springPasses: 0 }).moves, flat).h, a = f('both'), c = f('climb'); assert.ok(a.every((v, i) => Math.abs(v - c[i]) < 1e-3)); }

// threads: the other way round also goes the other way up or down, so the hand of the thread stays
for (const internal of [true, false]) for (const rightHand of [true, false]) for (const direction of ['climb', 'conventional']) {
  const m = gen('thread', mill, { ...holes, threadDia: internal ? 16 : 10, pitch: 1, internal, rightHand, direction }).moves; let turn = 0, rise = 0;
  for (let i = 4; i < m.length; i += 4) { const dz = m[i + 3] - m[i - 1]; if (m[i] !== 1 || Math.abs(dz) < 1e-6) continue; turn += Math.sign(m[i - 3] * m[i + 2] - m[i - 2] * m[i + 1]); rise += Math.sign(dz); }
  assert.ok(turn && rise, 'there is a helix');
  assert.equal(Math.sign(turn) === Math.sign(rise), rightHand, `${internal ? 'inside' : 'outside'} ${direction}: ${rightHand ? 'right' : 'left'} hand`);
  assert.equal(turn > 0, internal === (direction === 'climb'), 'inside climbs counter-clockwise, outside clockwise');
}

// jobs and templates from before this setting say what they did
const was = (type, params) => cleanOp({ type, params }, OPS, () => 'x').params.direction;
assert.deepEqual([was('face', {}), was('parallel', {}), was('parallel', { zigzag: true }), was('parallel', { zigzag: false }), was('radial', {}), was('spiral', {}), was('morphedSpiral', {}), was('bore', {}), was('thread', {}), was('thread', { rightHand: false }), was('adaptive', { direction: 'conventional' })],
  ['both', 'both', 'both', 'conventional', 'both', 'climb', 'conventional', 'climb', 'climb', 'conventional', 'conventional']);
assert.equal(resetPartParams('parallel', { zigzag: false }, OPS, opDefaults).params.direction, 'conventional');
assert.equal('direction' in oldDirection('drill', {}), false);
console.log('direction: all ok');
