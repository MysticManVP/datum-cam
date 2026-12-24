// Contours and pockets follow the real circles of a STEP part, not the facets of its mesh.
// Run: node test/roundwall.test.mjs
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import * as THREE from 'three';
const root = pathToFileURL(path.resolve(process.env.DATUM_JS || 'public/js') + '/').href; // (another folder: compare two versions)
const { opDefaults } = await import(root + 'ops.js');
const { runStrategy, resolveParams } = await import(root + 'cam/strategies.js');
const { buildHeightmap } = await import(root + 'cam/field.js');
const { exactShapes } = await import(root + 'cam/cadfeatures.js');
const { link } = await import(root + 'cam/link.js');
const { fitArcs } = await import(root + 'post.js');
const old = !!process.env.DATUM_JS;

// --- a plate from outlines of true lines and arcs. Material is on the left of every outline
const STEP = 0.3; // radians a facet: what the STEP reader uses
const line = (a, b) => ({ a, b, pts: [a, b], dist: (x, y) => { const dx = b[0] - a[0], dy = b[1] - a[1], u = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(x - a[0] - u * dx, y - a[1] - u * dy); } });
const arc = (cx, cy, r, a0, a1) => {
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / STEP)), at = a => [cx + r * Math.cos(a), cy + r * Math.sin(a)], pts = Array.from({ length: n + 1 }, (_, i) => at(a0 + (a1 - a0) * i / n));
  const lo = Math.min(a0, a1), hi = Math.max(a0, a1);
  return { r, a: pts[0], b: pts[n], pts, dist: (x, y) => { let t = Math.atan2(y - cy, x - cx); while (t < lo) t += 2 * Math.PI; return t <= hi ? Math.abs(Math.hypot(x - cx, y - cy) - r) : Math.min(...[pts[0], pts[n]].map(p => Math.hypot(x - p[0], y - p[1]))); } };
};
const P = Math.PI;
const rounded = (x0, y0, x1, y1, r) => [line([x0 + r, y0], [x1 - r, y0]), arc(x1 - r, y0 + r, r, -P / 2, 0), line([x1, y0 + r], [x1, y1 - r]), arc(x1 - r, y1 - r, r, 0, P / 2), line([x1 - r, y1], [x0 + r, y1]), arc(x0 + r, y1 - r, r, P / 2, P), line([x0, y1 - r], [x0, y0 + r]), arc(x0 + r, y0 + r, r, P, 1.5 * P)];
const turned = segs => segs.slice().reverse().map(s => ({ ...s, a: s.b, b: s.a, pts: s.pts.slice().reverse() }));
const outer = rounded(0, 0, 100, 60, 15);
// a round pocket with a real flat as short as a mesh facet: the flat has to stay flat
const F = 0.15, c = [28, 30], rp = 20, flat = arc(c[0], c[1], rp, F, 2 * P - F), round = turned([flat, line(flat.b, flat.a)]);
const slotted = turned(rounded(58, 14, 90, 46, 6));
const top = 12, floor = 5, T = [], FID = []; let id = 0;
const tri = (a, b, d) => { T.push(...a, ...b, ...d); FID.push(id); };
const cap = (loop, holes, z) => { const v = l => l.flatMap(s => s.pts.slice(0, -1)).map(p => new THREE.Vector2(...p)), all = [v(loop), ...holes.map(v)], flatV = all.flat(); for (const f of THREE.ShapeUtils.triangulateShape(all[0], all.slice(1))) { const [p, q, r] = f.map(i => flatV[i]), up = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) > 0; const o = up === (z > 0) ? [p, q, r] : [p, r, q]; tri(...o.map(w => [w.x, w.y, z])); } id++; };
const wall = (loop, z0, z1) => { for (const s of loop) { for (let i = 0; i + 1 < s.pts.length; i++) { const p = s.pts[i], q = s.pts[i + 1]; tri([...p, z0], [...q, z0], [...q, z1]); tri([...p, z0], [...q, z1], [...p, z1]); } id++; } };
cap(outer, [round, slotted], top); cap(outer, [], 0); cap(turned(round), [], floor); cap(turned(slotted), [], floor);
wall(outer, 0, top); wall(round, floor, top); wall(slotted, floor, top);
const tris = Float32Array.from(T), part = { xmin: 0, ymin: 0, zmin: 0, xmax: 100, ymax: 60, zmax: top }, stock = { xmin: -3, ymin: -3, zmin: 0, xmax: 103, ymax: 63, zmax: top };
const shapes = exactShapes(tris, FID);
assert.deepEqual(shapes.cylinders.map(s => Math.round(s.r * 1000) / 1000).sort((a, b) => a - b), [6, 6, 6, 6, 15, 15, 15, 15, 20]);

const tool = { type: 'flat', diameter: 6, fluteLength: 20, stickout: 25, flutes: 2 }, R = 3;
const machine = { rigidity: 'medium', maxRpm: 24000, maxFeed: 3000 };
// how far the wall that the cutter leaves is from the true wall: + too much material, - cut into the part
function run(type, params, lines, zAt) {
  const { q } = resolveParams(type, { ...opDefaults(type), ...params }, tool, machine);
  const res = 0.25, H = buildHeightmap(tris, { xmin: stock.xmin - 8, ymin: stock.ymin - 8, xmax: stock.xmax + 8, ymax: stock.ymax + 8 }, res);
  const warn = [], t0 = performance.now(), out = runStrategy(type, { H, Hfix: null, tool, q, stock, part, tris, warn, holes: null, fixtures: [], walls: shapes.cylinders.filter(s => s.wall) });
  const ms = performance.now() - t0, dist = (x, y) => Math.min(...lines.flat().map(s => s.dist(x, y)));
  const near = out.passes.filter(p => Math.abs(p.pts[0][2] - zAt) < 0.01);
  let lo = Infinity, hi = -Infinity, arcs = 0; // walk the real wall and look for the closest the cutter's edge comes to it
  const segs = near.flatMap(p => (p.closed ? [...p.pts, p.pts[0]] : p.pts).slice(1).map((b, i) => [p.pts[i], b]));
  for (const [a, b] of segs) for (let k = 0; k <= 4; k++) lo = Math.min(lo, dist(a[0] + (b[0] - a[0]) * k / 4, a[1] + (b[1] - a[1]) * k / 4) - R);
  const reach = (x, y) => { let m = Infinity; for (const [a, b] of segs) { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, u = l ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0; m = Math.min(m, Math.hypot(x - a[0] - u * dx, y - a[1] - u * dy)); } return m; };
  for (const s of lines.flat()) for (let i = 1; i < s.pts.length; i++) for (const k of [0.25, 0.5, 0.75]) { // the points of the true wall
    let x = s.pts[i - 1][0] + (s.pts[i][0] - s.pts[i - 1][0]) * k, y = s.pts[i - 1][1] + (s.pts[i][1] - s.pts[i - 1][1]) * k;
    if (s.r) { const o = s.centre || (s.centre = centreOf(s)); const d = Math.hypot(x - o[0], y - o[1]); x = o[0] + (x - o[0]) * s.r / d; y = o[1] + (y - o[1]) * s.r / d; }
    if ([flat.a, flat.b].some(p => Math.hypot(x - p[0], y - p[1]) < 5)) continue; // the two sharp ends of the flat: no round cutter reaches in
    hi = Math.max(hi, reach(x, y) - R);
  }
  const moves = link(out.passes.filter(p => p.pts.length >= 2), { safeZ: top + 10, retractZ: top + 4, cl: out.cl, stayDown: out.stayDown || 0, rampAngle: 3, maxStep: q.stepdown, tool });
  const wallPts = near[near.length - 1].pts; for (const s of fitArcs([...wallPts, wallPts[0]], 0.005)) if (s.arc) arcs++;
  const lifts = moves.filter((m, i) => i && m.t === 0 && moves[i - 1].t !== 0).length;
  return { lo, hi, arcs, near, ms, moves: moves.length, lifts, warn };
}
const centreOf = s => { const [a, b] = [s.pts[0], s.pts[1]], mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy), h = Math.sqrt(s.r * s.r - L * L / 4); const o = [1, -1].map(k => [mx - dy / L * h * k, my + dx / L * h * k]); const last = s.pts[s.pts.length - 1]; return o.sort((u, v) => Math.abs(Math.hypot(last[0] - u[0], last[1] - u[1]) - s.r) - Math.abs(Math.hypot(last[0] - v[0], last[1] - v[1]) - s.r) || 0)[0]; };
const show = (n, r) => console.log(`${n}: wall ${r.lo.toFixed(4)} .. ${r.hi.toFixed(4)} mm off, ${r.arcs} arcs on the last pass, ${r.moves} moves, ${r.lifts} lifts, ${Math.round(r.ms)} ms ${r.warn.join('; ')}`);
const good = (n, r, most) => { show(n, r); if (old) return; assert.ok(r.lo > -0.0005, `${n}: cuts ${(-r.lo).toFixed(4)} mm into the part`); assert.ok(r.hi < 0.008, `${n}: leaves ${r.hi.toFixed(4)} mm`); if (most) assert.ok(r.arcs <= most, `${n}: ${r.arcs} arcs`); };

good('Outside contour', run('contour2d', { side: 'outer only', bottom: 0, stepdown: 4, tabs: false }, [outer], 0), 8);
good('Pockets', run('pocket2d', { bottom: floor, stepdown: 3.5, radialLeave: 0, axialLeave: 0 }, [round, slotted], floor));
good('Round pocket with a flat', run('pocket2d', { bottom: floor, stepdown: 3.5, radialLeave: 0, axialLeave: 0 }, [round], floor));
good('Adaptive', run('adaptive', { bottom: floor, stepdown: 7, radialLeave: 0, axialLeave: 0 }, [round, slotted], floor));
if (!old) { // a clamp over part of a pocket: the exact wall pass keeps clear of it like the rest of the toolpath
  const clamp = { xmin: 60, ymin: 10, xmax: 72, ymax: 26, ztop: top + 15 }, gap = 3, { q } = resolveParams('pocket2d', { ...opDefaults('pocket2d'), bottom: floor, stepdown: 3.5, radialLeave: 0, axialLeave: 0 }, tool, machine);
  const res = 0.25, H = buildHeightmap(tris, { xmin: -11, ymin: -11, xmax: 111, ymax: 71 }, res), Hfix = { ...H, data: H.data.slice() };
  for (let j = 0; j < H.ny; j++) for (let i = 0; i < H.nx; i++) { const x = H.x0 + i * res, y = H.y0 + j * res; if (x > clamp.xmin - gap && x < clamp.xmax + gap && y > clamp.ymin - gap && y < clamp.ymax + gap) Hfix.data[j * H.nx + i] = clamp.ztop; }
  const out = runStrategy('pocket2d', { H, Hfix, tool, q, stock, part, tris, warn: [], holes: null, fixtures: [clamp], fixtureGap: gap, walls: shapes.cylinders.filter(w => w.wall) });
  let near = Infinity, right = 0; for (const p of out.passes) for (const [x, y] of p.pts) { near = Math.min(near, Math.hypot(Math.max(clamp.xmin - x, 0, x - clamp.xmax), Math.max(clamp.ymin - y, 0, y - clamp.ymax))); if (x > 80) right++; }
  console.log(`Clamp in a pocket: the cutter's edge stays ${(near - R).toFixed(2)} mm away`); assert.ok(near - R >= gap - res * 1.5, 'clear of the clamp'); assert.ok(right > 20, 'the rest of the pocket is still cut');
}
if (!old) console.log('round walls: all checks passed');
