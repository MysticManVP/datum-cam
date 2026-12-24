// Exact shapes from a CAD file. A STEP / IGES import says which triangles belong to which face of the original model, and
// their corners lie on the true surface, so planes, cylinders and cones can be recovered with their real sizes and directions.
// No DOM, so Node can test it.

// Smallest-eigenvalue direction of a symmetric 3x3 matrix [xx, xy, xz, yy, yz, zz] (Jacobi).
function smallestAxis(m) {
  const a = [[m[0], m[1], m[2]], [m[1], m[3], m[4]], [m[2], m[4], m[5]]], v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let n = 0; n < 30; n++) {
    let p = 0, q = 1;
    if (Math.abs(a[0][2]) > Math.abs(a[p][q])) [p, q] = [0, 2];
    if (Math.abs(a[1][2]) > Math.abs(a[p][q])) [p, q] = [1, 2];
    if (Math.abs(a[p][q]) < 1e-14) break;
    const t0 = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = Math.sign(t0 || 1) / (Math.abs(t0) + Math.sqrt(t0 * t0 + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
    for (let k = 0; k < 3; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
  }
  const i = [0, 1, 2].reduce((b, k) => a[k][k] < a[b][b] ? k : b, 0);
  return [v[0][i], v[1][i], v[2][i]];
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
const snap = a => { const u = unit(a).map(v => Math.abs(v) < 1e-4 ? 0 : v), k = u.findIndex(v => Math.abs(v) > 0.99999); return k < 0 ? unit(u) : [0, 1, 2].map(i => i === k ? Math.sign(u[k]) : 0); };

function circleFit(pts) { // least squares, then the largest distance off the circle
  let mx = 0, my = 0; for (const [x, y] of pts) { mx += x; my += y; } mx /= pts.length; my /= pts.length;
  let suu = 0, svv = 0, suv = 0, su = 0, sv = 0;
  for (const [x, y] of pts) { const u = x - mx, v = y - my, w = u * u + v * v; suu += u * u; svv += v * v; suv += u * v; su += u * w; sv += v * w; }
  const det = suu * svv - suv * suv; if (Math.abs(det) < 1e-12) return null;
  const a = (su * svv - sv * suv) / (2 * det), b = (sv * suu - su * suv) / (2 * det), r = Math.sqrt(a * a + b * b + (suu + svv) / pts.length);
  let err = 0; for (const [x, y] of pts) err = Math.max(err, Math.abs(Math.hypot(x - mx - a, y - my - b) - r));
  return { x: mx + a, y: my + b, r, err };
}

function wallOf(list, c) {
  const top = new Float32Array(360).fill(-Infinity), wide = new Float32Array(360), T = 2 * Math.PI;
  for (const tr of list) {
    const a = tr.map(p => Math.atan2(p[1] - c[1], p[0] - c[0])).map((v, _, all) => { let d = v - all[0]; d -= T * Math.round(d / T); return all[0] + d; });
    const lo = Math.min(...a), hi = Math.max(...a), z = Math.max(tr[0][2], tr[1][2], tr[2][2]);
    for (let d = Math.floor(lo / T * 360); d < hi / T * 360; d++) { const k = ((d % 360) + 360) % 360; if (z > top[k]) top[k] = z; if (hi - lo > wide[k]) wide[k] = hi - lo; }
  }
  return { top, wide };
}

// tris: 9 numbers a triangle; faceId: one id per triangle. Returns { cylinders, cones, planes }.
// cylinder: { axis, point (on the axis, nearest the origin), r, from, to (along the axis), hollow (a hole or an inside corner), sweep (degrees round) }
// An upright cylinder also has wall: for each whole degree round it (world X = 0), the height its face reaches there (-Infinity:
// no face) and the widest mesh facet there (radians), so a slice can tell a facet of the round wall from a real flat.
export function exactShapes(tris, faceId) {
  const faces = new Map(), nT = tris.length / 9;
  for (let t = 0; t < nT; t++) {
    const o = t * 9, p = [0, 3, 6].map(k => [tris[o + k], tris[o + k + 1], tris[o + k + 2]]);
    const n = cross(p[1].map((v, i) => v - p[0][i]), p[2].map((v, i) => v - p[0][i])), l = Math.hypot(...n);
    if (!(l > 1e-9)) continue;
    let f = faces.get(faceId[t]); if (!f) faces.set(faceId[t], f = { n: [], a: [], p: [], area: 0 });
    f.n.push(n.map(v => v / l)); f.a.push(l / 2); f.p.push(p); f.area += l / 2;
  }
  const cylinders = [], cones = [], planes = [];
  for (const f of faces.values()) {
    const mean = [0, 0, 0]; f.n.forEach((n, i) => { for (let k = 0; k < 3; k++) mean[k] += n[k] * f.a[i] / f.area; });
    const ml = Math.hypot(...mean), mu = unit(mean);
    if (ml > 0.99999 || f.n.every(n => dot(n, mu) > 0.99998)) { planes.push({ normal: snap(mu), at: dot(mu, f.p[0][0]), area: f.area }); continue; }
    // the axis: for a cylinder every normal is square to it, for a cone they all lean the same way
    const cov = [0, 0, 0, 0, 0, 0]; f.n.forEach((n, i) => { const w = f.a[i] / f.area; cov[0] += w * n[0] * n[0]; cov[1] += w * n[0] * n[1]; cov[2] += w * n[0] * n[2]; cov[3] += w * n[1] * n[1]; cov[4] += w * n[1] * n[2]; cov[5] += w * n[2] * n[2]; });
    const c0 = snap(smallestAxis(cov)), pts = f.p.flat();
    if (f.n.every(n => Math.abs(dot(n, c0)) < 0.01)) {
      const axis = c0.find(v => Math.abs(v) > 1e-6) < 0 ? c0.map(v => -v) : c0, u = unit(cross(axis, Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), v = cross(axis, u);
      const flat = pts.map(p => [dot(p, u), dot(p, v)]), c = circleFit(flat);
      if (!c || c.err > Math.max(0.01, c.r * 0.004) || c.r > 1e4) continue;
      const along = pts.map(p => dot(p, axis)), centre = [0, 1, 2].map(k => u[k] * c.x + v[k] * c.y);
      let inward = 0; f.n.forEach((n, i) => { const q = f.p[i][0].map((_, k) => (f.p[i][0][k] + f.p[i][1][k] + f.p[i][2][k]) / 3 - centre[k]); inward -= Math.sign(dot(n, q)) * f.a[i]; });
      const seen = new Uint8Array(360); // which way round it goes
      f.p.forEach(tr => { const an = tr.map(p => Math.atan2(dot(p, v) - c.y, dot(p, u) - c.x) * 180 / Math.PI); let lo = Math.min(...an), hi = Math.max(...an); if (hi - lo > 180) { const w = an.map(x => x < 0 ? x + 360 : x); lo = Math.min(...w); hi = Math.max(...w); } for (let d = Math.floor(lo); d < hi; d++) seen[(d + 720) % 360] = 1; });
      cylinders.push({ axis, point: centre, r: c.r, from: Math.min(...along), to: Math.max(...along), hollow: inward > 0, seen, ...(Math.abs(axis[2]) > 0.99999 ? { wall: wallOf(f.p, centre) } : {}) });
      continue;
    }
    const cc = [cov[0] - mean[0] * mean[0], cov[1] - mean[0] * mean[1], cov[2] - mean[0] * mean[2], cov[3] - mean[1] * mean[1], cov[4] - mean[1] * mean[2], cov[5] - mean[2] * mean[2]];
    const axis = snap(smallestAxis(cc)), lean = f.n.map(n => dot(n, axis)), l0 = lean.reduce((a, b) => a + b, 0) / lean.length;
    if (lean.every(v => Math.abs(v - l0) < 0.012) && Math.abs(l0) > 0.02) cones.push({ axis: l0 < 0 ? axis.map(v => -v) : axis, half: Math.asin(Math.min(1, Math.abs(l0))) * 180 / Math.PI, area: f.area });
  }
  // a CAD hole is often two half cylinders, or one cut in pieces by a slot: join pieces of the same cylinder that touch
  const out = [];
  for (const c of cylinders) {
    const m = out.find(o => o.hollow === c.hollow && Math.abs(o.r - c.r) < 0.005 && dot(o.axis, c.axis) > 0.99999 && Math.hypot(...o.point.map((v, k) => v - c.point[k])) < 0.01 && c.from <= o.to + 0.02 && c.to >= o.from - 0.02);
    if (m) { m.from = Math.min(m.from, c.from); m.to = Math.max(m.to, c.to); c.seen.forEach((v, k) => { if (v) m.seen[k] = 1; });
      if (m.wall && c.wall) for (let k = 0; k < 360; k++) { m.wall.top[k] = Math.max(m.wall.top[k], c.wall.top[k]); m.wall.wide[k] = Math.max(m.wall.wide[k], c.wall.wide[k]); }
    } else out.push(c);
  }
  return { cylinders: out.map(({ seen, ...c }) => ({ ...c, r: Math.round(c.r * 1e4) / 1e4, sweep: seen.reduce((a, b) => a + b, 0) })), cones, planes };
}

// Upright round holes that can be cut from above, in the form features.js uses. surface(x, y): height of the part seen from above.
export function uprightHoles(shapes, bounds, surface) {
  const r3 = v => Math.round(v * 1000) / 1000, list = [];
  for (const c of shapes.cylinders) {
    if (!c.hollow || Math.abs(c.axis[2]) < 0.99999 || c.sweep < 300 || c.r > 60 || c.to - c.from < 0.05) continue;
    const [x, y] = c.point, s = c.axis[2] > 0 ? 1 : -1, bottom = s > 0 ? c.from : -c.to, top = s > 0 ? c.to : -c.from;
    const seen = surface(x, y); // open from above: nothing over its middle
    if (seen > bottom + 0.2) continue;
    list.push({ x: r3(x), y: r3(y), diameter: r3(c.r * 2), top: r3(top), bottom: r3(bottom), depth: r3(top - bottom), through: seen < bounds.zmin + 0.05, exact: true });
  }
  return list;
}

// Heights read from the grid, corrected with (and completed by) the exact holes.
export function withExactHoles(holes, exact) {
  const left = exact.slice();
  const out = holes.map(h => {
    const i = left.findIndex(e => Math.hypot(e.x - h.x, e.y - h.y) < 0.4 && Math.abs(e.diameter - h.diameter) < Math.max(0.4, h.diameter * 0.05) && e.bottom < h.top + 0.1 && e.top > h.bottom - 0.1);
    if (i < 0) return h;
    const e = left.splice(i, 1)[0], top = Math.max(h.top, e.top); // a countersink or chamfer: the hole starts at its rim
    // a grid hole that goes on below this step (a counterbore over a smaller hole) keeps its own floor
    const bottom = h.through ? h.bottom : e.bottom;
    return { ...h, x: e.x, y: e.y, diameter: e.diameter, top, bottom, depth: Math.round((top - bottom) * 1000) / 1000, exact: true };
  });
  return [...out, ...left.map(e => ({ ...e, bottom: e.through ? Math.min(e.bottom, e.bottom) : e.bottom }))].sort((a, b) => a.diameter - b.diameter || a.x - b.x);
}

// Inside corners of pockets: upright hollow cylinders that go only part of the way round.
export const insideCorners = shapes => shapes.cylinders.filter(c => c.hollow && Math.abs(c.axis[2]) > 0.99999 && c.sweep >= 20 && c.sweep < 200 && c.to - c.from > 0.2)
  .map(c => ({ x: c.point[0], y: c.point[1], r: c.r, height: c.to - c.from }));
