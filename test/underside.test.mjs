// The underside of the simulated stock, where earlier setups cut up from below: drawn where it is, closed all round,
// kept up to date while cutting, and nothing changes for a stock with a flat bottom.
// Run: node test/underside.test.mjs
import assert from 'node:assert/strict';
import { StockCore } from '../public/js/cam/stockcore.js';
import { buildChunk, buildWalls } from '../public/js/cam/stockmesh.js';
import { stockEdges, extractSimEdges } from '../public/js/display/simedges.js';
import { SimJob } from '../public/js/cam/simjob.js';
import { StockView } from '../public/js/sim.js';

const ok = m => console.log('ok   ' + m);
const stock = { xmin: -5, ymin: 3, zmin: 0, xmax: 65, ymax: 43, zmax: 12 };
// from below: a pocket (ceiling 7), a round one (ceiling 5), a notch in the edge (ceiling 8), and a corner gone completely
const carve = (x, y) => x > 0 && x < 20 && y > 10 && y < 30 ? 7 : Math.hypot(x - 35, y - 22) < 8 ? 5 : x > 50 && y < 12 ? 8 : 0;
function made(cells = 60000, carved = true) {
  const c = new StockCore(stock, cells), top = new Float32Array(c.h.length).fill(12), floor = new Float32Array(c.h.length);
  if (carved) for (let k = 0; k < top.length; k++) {
    const x = stock.xmin + k % c.nx * c.rx, y = stock.ymin + Math.floor(k / c.nx) * c.ry;
    floor[k] = carve(x, y); if (x > 60 && y > 38) { top[k] = 0; floor[k] = 12; }
  }
  c.start(top, floor); return c;
}
// all triangles as they are drawn: chunks first, then the walls (as the worker does it)
function mesh(c) {
  const parts = [];
  for (let b = 0; b < c.cy; b++) for (let a = 0; a < c.cx; a++) { const m = buildChunk(c, a, b); if (!m.empty) parts.push(m, m.below); }
  parts.push(buildWalls(c)); return parts;
}
// closed: every edge is used as often one way as the other. Returns the volume inside.
function closed(parts, what) {
  const ids = new Map(), edges = new Map(); let vol = 0;
  const id = p => { const k = p.map(v => Math.round(v * 1e4)).join(); if (!ids.has(k)) ids.set(k, ids.size); return ids.get(k); };
  for (const m of parts) for (let q = 0; q < m.idx.length; q += 3) {
    const P = [0, 1, 2].map(e => [...m.pos.subarray(3 * m.idx[q + e], 3 * m.idx[q + e] + 3)]), [a, b, c] = P, I = P.map(id);
    vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    for (let e = 0; e < 3; e++) { const u = I[e], v = I[(e + 1) % 3]; if (u !== v) edges.set(u < v ? `${u},${v}` : `${v},${u}`, (edges.get(u < v ? `${u},${v}` : `${v},${u}`) || 0) + (u < v ? 1 : -1)); }
  }
  const open = [...edges.values()].filter(n => n).length;
  assert.equal(open, 0, `${what}: ${open} open edges of ${edges.size}`);
  return vol;
}
const solid = c => { let v = 0; for (let j = 0; j < c.ny; j++) for (let i = 0; i < c.nx; i++) { const k = j * c.nx + i; if (c.h[k] > 1e-3) v += (c.h[k] - c.floor[k]) * c.rx * c.ry * (i % (c.nx - 1) ? 1 : 0.5) * (j % (c.ny - 1) ? 1 : 0.5); } return v; };

const c = made();
{
  const parts = mesh(c), vol = closed(parts, 'carved');
  assert(Math.abs(vol / solid(c) - 1) < 0.01, `volume ${vol}, expected ${solid(c)}`);
  const low = parts.filter(m => !m.below && m.nor && !(m.idx instanceof Uint32Array)); let tris = 0;
  for (const m of low) { tris += m.idx.length / 3; for (let q = 0; q < m.pos.length; q += 3) {
    const [x, y, z] = m.pos.subarray(q, q + 3), i = Math.round((x - stock.xmin) / c.rx), j = Math.round((y - stock.ymin) / c.ry), k = j * c.nx + i;
    if (c.h[k] > 1e-3) assert(Math.abs(z - c.floor[k]) < 1e-4, `underside at ${x}, ${y}: ${z}, expected ${c.floor[k]}`);
    if (x < 58 && [-1, 0, 1].every(u => [-1, 0, 1].every(v => carve(x + u, y + v) === carve(x, y)))) assert(m.nor[q / 3 * 4 + 2] < -32000, 'flat areas face down');
  } }
  assert(tris < (c.nx - 1) * (c.ny - 1) / 3, `flat areas are merged (${tris} triangles)`);
  const walls = parts.at(-1), at = (x, y) => { const z = []; for (let q = 0; q < walls.pos.length; q += 3) if (Math.abs(walls.pos[q] - x) < 0.1 && Math.abs(walls.pos[q + 1] - y) < 1e-3) z.push(walls.pos[q + 2]); return z; };
  const z = []; for (let x = 52; x < 64; x += 0.1) z.push(...at(x, 3)); assert.equal(Math.min(...z), 8, 'the side stops at the notch');
  let side = 0; for (let q = 0; q < walls.idx.length; q += 3) { // no face folds over another: their sizes add up to the side's own
    const [a, b, d] = [0, 1, 2].map(e => walls.pos.subarray(3 * walls.idx[q + e], 3 * walls.idx[q + e] + 3)), n = [0, 1, 2].map(i => { const u = (i + 1) % 3, v = (i + 2) % 3; return (b[u] - a[u]) * (d[v] - a[v]) - (b[v] - a[v]) * (d[u] - a[u]); });
    const o = 4 * walls.idx[q]; assert(n[0] * walls.nor[o] + n[1] * walls.nor[o + 1] > -1e-3 * 32767, 'faces look outwards'); side += Math.hypot(...n) / 2;
  }
  assert(Math.abs(side - (2 * 70 * 12 + 2 * 40 * 12 - 15 * 8 - 9 * 8 - 5 * 12 - 5 * 12)) < 12, `outside walls ${side} mm²`);
  ok(`underside where it was cut, closed all round (${tris} triangles, ${vol.toFixed(0)} mm³)`);
}
{ // cutting down into a pocket from above opens it
  const shut = c.heightAt(10, 20); c.cur = 0; c.dirty.fill(0);
  c.setTool({ type: 'flat', diameter: 6 }); c.segment([10, 20, 6], [35, 22, 6]); c.segment([10, 20, 4], [10, 20, 4]); c.segment([5, 2, 9], [12, 2, 9]); c.segment([64, 20, 9], [70, 25, 9]);
  assert.equal(shut, 12); assert.equal(c.heightAt(10, 20), 0, 'open'); assert.equal(c.heightAt(28, 21.5), 6, 'solid between'); assert(c.dirty.some(v => v));
  const vol = closed(mesh(c), 'opened'); assert(Math.abs(vol / solid(c) - 1) < 0.015, `volume ${vol}, expected ${solid(c)}`);
  // only the changed chunks are built again: they must be the same as building everything
  const fresh = made(); fresh.cur = 0; fresh.setTool({ type: 'flat', diameter: 6 }); fresh.segment([10, 20, 6], [35, 22, 6]); fresh.segment([10, 20, 4], [10, 20, 4]); fresh.segment([5, 2, 9], [12, 2, 9]); fresh.segment([64, 20, 9], [70, 25, 9]);
  for (let b = 0; b < c.cy; b++) for (let a = 0; a < c.cx; a++) assert.deepEqual(buildChunk(c, a, b), buildChunk(fresh, a, b));
  mesh(c); const e = stockEdges(c), zs = new Set(); for (let q = 2; q < e.length; q += 3) zs.add(+e[q].toFixed(2));
  assert(zs.has(0) && zs.has(12) && zs.has(7), `edges at ${[...zs]}`); assert(Math.min(...zs) >= 0 && Math.max(...zs) <= 12);
  ok('a cut that breaks through opens both faces, and stays closed all round');
}
{ // a flat bottom: exactly the picture there was
  const a = made(20000, false), b = new StockCore(stock, 20000); assert.equal(a.floor, null);
  for (const s of [a, b]) { s.cur = 0; s.setTool({ type: 'flat', diameter: 6 }); s.segment([0, 20, 5], [40, 20, 5]); s.segment([50, 30, -1], [55, 30, -1]); }
  const m = buildChunk(a, 1, 0); assert.deepEqual(m, buildChunk(b, 1, 0)); assert.equal(m.below, undefined); assert(m.under.length); assert.equal(a.under, null);
  assert.deepEqual(stockEdges(a), extractSimEdges(a.h, a.nx, a.ny, -5, 3, a.rx, a.ry, { zmin: 0, zmax: 12, offX: a.dx, offY: a.dy }));
  ok('a flat bottom is drawn as before');
}
{ // nothing to simulate: just the stock as earlier setups left it
  const flat = { type: 'flat', diameter: 6, number: 1 }, box = { xmin: 0, ymin: 0, zmin: 0, xmax: 40, ymax: 30, zmax: 10 };
  const j = new SimJob({ stock: box, entries: [], before: [], maxCells: 20000, carry: [{ stock: box, M: [[-1, 0, 0], [0, 1, 0], [0, 0, -1]], t: [40, 0, 10], ops: [{ tool: flat, moves: new Float32Array([0, 10, 15, 20, 2, 10, 15, 6, 1, 30, 15, 6]) }] }] }, new Float32Array(9));
  j.runBefore(); assert.equal(j.run(), true); const r = j.report(); assert.equal(j.tl.total, 0); assert.equal(r.gouges.size, 0); assert.equal(r.leftover.floors.cells, 0);
  assert.equal(j.core.floor[Math.round(15 / j.core.ry) * j.core.nx + Math.round(20 / j.core.rx)], 4); assert.equal(j.tl.poseAt(0), null);
  // two views at once, one of them see-through: getting rid of one leaves the other's materials alone
  const patch = () => { const chunks = []; for (let b = 0; b < j.core.cy; b++) for (let a = 0; a < j.core.cx; a++) chunks.push(buildChunk(j.core, a, b)); return { chunks, walls: buildWalls(j.core), edges: stockEdges(j.core) }; };
  const g = new StockView(box, { ghost: true }), v = new StockView(box); g.apply(patch()); v.apply(patch()); g.apply(patch());
  const mats = s => { const m = new Set(); s.group.traverse(o => o.isMesh && !o.isLineSegments2 && m.add(o.material)); return [...m]; };
  assert.equal(mats(g).filter(m => mats(v).includes(m)).length, 0); assert(mats(g).every(m => m.transparent)); let gone = 0; mats(v).forEach(m => m.addEventListener('dispose', () => gone++)); mats(g).forEach(m => m.addEventListener('dispose', () => gone++));
  g.group.traverse(o => { if (o.isMesh) assert.doesNotThrow(() => o.raycast(null, null), 'clicks go through'); }); g.dispose(); assert.equal(gone, 0); assert.equal(g.group.children.length, 0);
  ok('the starting stock alone, solid and see-through side by side');
}
console.log('underside tests passed');
