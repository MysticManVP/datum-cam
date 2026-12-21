// The material-removal simulation: cutting, checkpoints and scrubbing, the display mesh, and the findings.
// Run: node test/sim.test.mjs
import assert from 'node:assert/strict';
import { StockCore, Timeline } from '../public/js/cam/stockcore.js';
import { SimJob } from '../public/js/cam/simjob.js';
import { buildChunk, buildWalls } from '../public/js/cam/stockmesh.js';
import { toolProfile } from '../public/js/cam/field.js';

const ok = m => console.log('ok   ' + m);
let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
const stock = { xmin: -3, ymin: 2, zmin: 0, xmax: 47, ymax: 37, zmax: 10 };
const T = { flat: { type: 'flat', diameter: 6 }, ball: { type: 'ball', diameter: 6 }, bull: { type: 'bull', diameter: 8, cornerRadius: 1.5 }, vbit: { type: 'vbit', diameter: 10, angle: 60 } };

// ---- every shortcut in the cutting code must give exactly the depth a plain check of every cell gives
function plain(c, tool, moves) { // moves: [[a, b], …]
  const R = tool.diameter / 2, prof = toolProfile(tool), flat = tool.type === 'flat', h = new Float32Array(c.nx * c.ny).fill(stock.zmax);
  for (const [a, b] of moves) {
    if (a[2] >= stock.zmax && b[2] >= stock.zmax) continue;
    const n = flat ? 1 : Math.max(1, Math.ceil(Math.abs(b[2] - a[2]) / (0.25 * Math.min(c.rx, c.ry))));
    for (let q = 0; q < n; q++) {
      const p0 = a.map((v, i) => v + (b[i] - v) * q / n), p1 = a.map((v, i) => v + (b[i] - v) * (q + 1) / n), ex = p1[0] - p0[0], ey = p1[1] - p0[1], ez = p1[2] - p0[2], L2 = ex * ex + ey * ey;
      for (let k = 0; k < h.length; k++) {
        const x = stock.xmin + (k % c.nx) * c.rx - p0[0], y = stock.ymin + Math.floor(k / c.nx) * c.ry - p0[1];
        const t = L2 < 1e-12 ? 0 : Math.max(0, Math.min(1, (x * ex + y * ey) / L2)), d2 = (x - t * ex) ** 2 + (y - t * ey) ** 2;
        if (d2 > R * R) continue;
        let z;
        if (L2 < 1e-12) z = Math.min(p0[2], p1[2]) + (flat ? 0 : prof(Math.sqrt(d2)));
        else if (flat) { const B = x * ex + y * ey, s = Math.sqrt(Math.max(0, B * B - L2 * (x * x + y * y - R * R))); z = p0[2] + ez * (ez >= 0 ? Math.max(0, (B - s) / L2) : Math.min(1, (B + s) / L2)); }
        else z = p0[2] + ez * t + prof(Math.sqrt(d2));
        if (z < h[k]) h[k] = z;
      }
    }
  }
  return h;
}
for (const [name, tool] of Object.entries(T)) {
  const c = new StockCore(stock, 12000), moves = [];
  let p = [5, 10, 8];
  for (let q = 0; q < 160; q++) { // chains of short moves (level, down, up, straight down), with jumps between them
    const kind = q % 8, d = [(rnd() - 0.4) * 4, (rnd() - 0.45) * 4];
    const b = [Math.max(-6, Math.min(50, p[0] + d[0])), Math.max(-1, Math.min(40, p[1] + d[1])), kind < 4 ? p[2] : Math.max(1, Math.min(9.5, p[2] + (rnd() - 0.55) * 2))];
    if (kind === 6) { b[0] = p[0]; b[1] = p[1]; }
    if (kind === 7) { p = [rnd() * 44, 2 + rnd() * 34, 2 + rnd() * 7]; continue; }
    moves.push([p, b]); p = b;
  }
  c.setTool(tool); c.cur = 0;
  for (const [a, b] of moves) c.segment(a, b);
  const want = plain(c, tool, moves); let worst = 0, cut = 0;
  for (let k = 0; k < want.length; k++) { worst = Math.max(worst, Math.abs(want[k] - c.h[k])); if (want[k] < stock.zmax) { cut++; assert.equal(c.owner[k], 0); } }
  assert(cut > 1000 && worst < 1e-5, `${name}: ${cut} cells cut, off by ${worst}`);
}
ok('cutting matches a plain check of every cell (flat, ball, bull, V)');

// ---- a job to simulate
const packed = (...m) => new Float32Array(m.flat());
const box = (x0, y0, x1, y1, z) => { // 12 triangles
  const v = [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0], [x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]];
  return [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]].flatMap(t => t.flatMap(i => v[i]));
};
const part = new Float32Array(box(0, 5, 44, 34, 6));
const face = z => { const m = [[0, -8, 2, 12], [2, -8, 2, z]]; for (let y = 2, s = 0; y <= 38; y += 2.5, s++) m.push([1, s % 2 ? 52 : -8, y, z], [1, s % 2 ? -8 : 52, y, z]); m.push([4, 1.5, 0, 0], [0, 0, 0, 12]); return packed(...m); };
const spiral = () => { const m = [[0, 20, 20, 12]]; for (let a = 0; a < 40; a += 0.12) m.push([1, 20 + 0.2 * a * Math.cos(a), 20 + 0.2 * a * Math.sin(a), 6 - 0.02 * a]); m.push([0, 20, 20, 12]); return packed(...m); };
const long = { fluteLength: 20, stickout: 40 }, feeds = { feed: 800, plunge: 200 };
const entry = (id, type, tool, moves, seconds) => ({ op: { id, type, name: id }, tool: { ...long, ...tool }, moves, feeds, seconds });
const job = extra => ({ stock, entries: [entry('A', 'face', T.flat, face(6), 90), entry('B', 'pocket', T.ball, spiral(), 60)], rapid: 5000, fixtures: [], maxCells: 40000, memory: 3e7, ...extra });
const finish = j => { let n = 0; while (!j.run(5)) n++; return j; };

// ---- timeline
{
  const tl = new Timeline(job().entries, 5000);
  assert(Math.abs(tl.total - 150) < 1e-9);
  const dwell = Array.from({ length: tl.length }, (_, k) => tl.seg(k)).findIndex(s => s.dwell);
  assert(dwell > 0 && tl.seg(dwell).a === undefined);
  const s = tl.seg(5), mid = tl.poseAt((s.t0 + s.t1) / 2);
  assert(Math.abs(mid.p[0] - (s.a[0] + s.b[0]) / 2) < 1e-6 && mid.k === 5);
  assert.deepEqual(tl.poseAt((tl.t0[dwell] + tl.t1[dwell]) / 2).p, tl.seg(dwell - 1).b, 'the tool waits where the last move ended');
  assert.deepEqual(tl.poseAt(0).p.map(Math.round), [-8, 2, 12]);
  ok('timeline and tool position');
}

// ---- any moment looks the same however you get there
{
  const j = new SimJob(job(), part); j.quantum = 5e4; // checkpoints more often than in the app
  finish(j); j.report();
  assert(j.points.length >= 5, `${j.points.length} checkpoints`);
  const end = j.core.h.slice(), same = (a, b, what) => { for (const k of ['h', 'dx', 'dy', 'wnx', 'wny', 'deep', 'owner']) assert.deepEqual(a[k], b[k], `${what}: ${k}`); };
  for (const f of [0.95, 0.2, 0.61, 0.6, 0, 1, 0.33]) {
    const t = f * j.tl.total, fresh = new SimJob(job({ memory: 0 }), part);
    fresh.seek(t); while (j.seek(t, 1) < t - 1e-9);
    same(j.core, fresh.core, `at ${f}`);
  }
  j.seek(j.tl.total); assert.deepEqual(j.core.h, end, 'back at the end');
  ok(`scrubbing back and forth is exact (${j.points.length} checkpoints)`);
}

// ---- the display mesh: follows every cell, covers the stock once, no gaps between chunks
{
  const j = finish(new SimJob(job({ maxCells: 60000 }), part)), c = j.core, tol = 0.09 * Math.min(c.rx, c.ry) + 1e-4; // (0.06 to the smooth patch, a little more to its two triangles)
  let area = 0, tris = 0; const border = new Map(), seen = new Uint8Array(c.nx * c.ny);
  for (let b = 0; b < c.cy; b++) for (let a = 0; a < c.cx; a++) {
    const m = buildChunk(c, a, b);
    for (let q = 0; q < m.idx.length; q += 3) {
      const [p0, p1, p2] = [0, 1, 2].map(e => [...m.pos.subarray(3 * m.idx[q + e], 3 * m.idx[q + e] + 3)]);
      const A = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
      area += A / 2; tris++;
      // (beside a wall, points sit on the exact cutter edge instead of on the grid)
      if (A < 1e-9 || [p0, p1, p2].some(p => [(p[0] - stock.xmin) / c.rx, (p[1] - stock.ymin) / c.ry].some(g => Math.abs(g - Math.round(g)) > 1e-3))) continue;
      // cells inside this face: is the face where the stock is?
      const i0 = Math.ceil((Math.min(p0[0], p1[0], p2[0]) - stock.xmin) / c.rx), i1 = Math.floor((Math.max(p0[0], p1[0], p2[0]) - stock.xmin) / c.rx);
      const j0 = Math.ceil((Math.min(p0[1], p1[1], p2[1]) - stock.ymin) / c.ry), j1 = Math.floor((Math.max(p0[1], p1[1], p2[1]) - stock.ymin) / c.ry);
      for (let v = j0; v <= j1; v++) for (let u = i0; u <= i1; u++) {
        const k = v * c.nx + u, x = stock.xmin + u * c.rx, y = stock.ymin + v * c.ry;
        const w1 = ((x - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (y - p0[1])) / A, w2 = ((p1[0] - p0[0]) * (y - p0[1]) - (x - p0[0]) * (p1[1] - p0[1])) / A;
        if (w1 < 0 || w2 < 0 || w1 + w2 > 1) continue;
        assert(Math.abs(p0[2] + w1 * (p1[2] - p0[2]) + w2 * (p2[2] - p0[2]) - c.h[k]) < tol, `face off the stock at ${x}, ${y}`); seen[k] = 1;
      }
    }
    for (let q = 0; q < m.pos.length; q += 3) { const [x, y, z] = m.pos.subarray(q, q + 3), on = [m.rect[0], m.rect[2]].some(e => Math.abs(e - x) < 1e-3) || [m.rect[1], m.rect[3]].some(e => Math.abs(e - y) < 1e-3); if (on) { const key = `${x.toFixed(3)},${y.toFixed(3)}`; if (border.has(key)) assert.equal(border.get(key), z, 'chunks meet'); border.set(key, z); } }
  }
  // no T-junctions: both sides of a shared border, and the outside walls, use exactly the same points
  const line = (pos, axis, at) => { const r = new Set(); for (let q = 0; q < pos.length; q += 3) if (Math.abs(pos[q + axis] - at) < 1e-3) r.add(pos[q + 1 - axis].toFixed(3)); return [...r].sort(); };
  const mesh = (a, b) => buildChunk(c, a, b), w = buildWalls(c), tops = w.pos.filter((_, q) => q % 6 < 3);
  for (let b = 0; b < c.cy; b++) for (let a = 0; a < c.cx; a++) {
    const m = mesh(a, b);
    if (a + 1 < c.cx) assert.deepEqual(line(m.pos, 0, m.rect[2]), line(mesh(a + 1, b).pos, 0, m.rect[2]), `chunks ${a},${b} and the next in X`);
    if (b + 1 < c.cy) assert.deepEqual(line(m.pos, 1, m.rect[3]), line(mesh(a, b + 1).pos, 1, m.rect[3]), `chunks ${a},${b} and the next in Y`);
  }
  for (const [axis, at] of [[0, stock.xmin], [0, stock.xmax], [1, stock.ymin], [1, stock.ymax]]) {
    const all = new Set(); for (let b = 0; b < c.cy; b++) for (let a = 0; a < c.cx; a++) for (const v of line(mesh(a, b).pos, axis, at)) all.add(v);
    assert.deepEqual([...all].sort(), line(tops, axis, at), 'walls meet the top');
  }
  assert(Math.abs(area - (stock.xmax - stock.xmin) * (stock.ymax - stock.ymin)) < 0.02, `area ${area}`);
  assert(seen.reduce((a, b) => a + b) > 0.7 * seen.length);
  const cells = 2 * (c.nx - 1) * (c.ny - 1);
  assert(tris < cells / 3, `${tris} triangles for ${cells}`);
  assert.equal(Math.max(...w.idx), w.pos.length / 3 - 1); assert(w.pos.every(Number.isFinite));
  ok(`display mesh follows the stock, no gaps (${tris} triangles instead of ${cells})`);
}

// ---- findings
{
  const clean = finish(new SimJob(job({ entries: [entry('A', 'face', T.flat, face(6))] }), part)).report();
  assert.equal(clean.gouges.size, 0); assert(clean.leftover.floors.maxMm < 0.05 && !clean.holder.length && !clean.clamps.length);
  const deep = finish(new SimJob(job({ entries: [entry('A', 'face', T.flat, face(6)), entry('B', 'pocket', T.flat, spiral())] }), part)).report();
  assert.deepEqual([...deep.gouges.keys()], ['B']); assert(Math.abs(deep.gouges.get('B').depth - 0.8) < 0.05);
  assert.equal(finish(new SimJob(job({ entries: [entry('B', 'engrave', T.flat, spiral())] }), part)).report().gouges.size, 0, 'engraving cuts in on purpose');
  assert(Math.abs(finish(new SimJob(job({ entries: [entry('A', 'face', T.flat, face(6.5))] }), part)).report().leftover.floors.maxMm - 0.5) < 0.02, '0.5 mm left on the floor');
  const clamp = { name: 'Clamp 1', xmin: 48, xmax: 60, ymin: 10, ymax: 20, zbot: 10, ztop: 18 };
  assert.equal(finish(new SimJob(job({ fixtures: [clamp] }), part)).report().clamps[0].name, 'Clamp 1');
  const stubby = { ...T.flat, fluteLength: 3, stickout: 3.5, holder: { diameter: 30, length: 30 } };
  const h = finish(new SimJob(job({ entries: [entry('H', 'pocket', stubby, packed([0, 20, 20, 12], [2, 20, 20, 2], [1, 30, 20, 2]))] }), part)).report().holder;
  assert.equal(h.length, 1); assert.equal(h[0].opId, 'H'); assert(h[0].needed >= 9);
  // starting from the stock left by earlier operations
  const after = new SimJob(job({ entries: [entry('B', 'pocket', T.ball, spiral())], before: [{ tool: T.flat, moves: face(6) }] }), part);
  after.runBefore(); assert(Math.abs(after.core.heightAt(40, 30) - 6) < 1e-6 && after.core.owner.every(o => o === -1));
  finish(after); after.seek(0); assert(Math.abs(after.core.heightAt(20, 20) - 6) < 1e-6, 'time 0 keeps the earlier cuts');
  ok('findings: gouges, leftover stock, clamps, holder, earlier operations');
}
