// Which sides does a part have to be cut from? Every patch of its surface is tested from the six straight directions: a 3-axis
// machine can cut it if nothing is above it. Then the fewest sides that cover everything are picked. No DOM.
import { buildHeightmap, NEG } from './field.js';

// up: which way of the part points up. to(p): part coordinates -> that view (z up). flip: rotation about X / Y in degrees that puts it up.
export const SIDES = [
  { id: 'top', name: 'Top', up: [0, 0, 1], to: (x, y, z) => [x, y, z] },
  { id: 'bottom', name: 'Bottom', up: [0, 0, -1], to: (x, y, z) => [-x, y, -z] },       // turned about Y
  { id: 'front', name: 'Front', up: [0, -1, 0], to: (x, y, z) => [x, z, -y] },          // turned about X
  { id: 'back', name: 'Back', up: [0, 1, 0], to: (x, y, z) => [x, -z, y] },
  { id: 'left', name: 'Left', up: [-1, 0, 0], to: (x, y, z) => [z, y, -x] },            // turned about Y
  { id: 'right', name: 'Right', up: [1, 0, 0], to: (x, y, z) => [-z, y, x] },
];

// tris: part triangles; stockBottom: how much stock is under the part (0: its flat underside is the stock's own face and needs no cutting)
export function sideCover(tris, bounds, { stockBottom = 0, samples = 40000 } = {}) {
  const nT = tris.length / 9, size = [bounds.xmax - bounds.xmin, bounds.ymax - bounds.ymin, bounds.zmax - bounds.zmin];
  let total = 0; const area = new Float32Array(nT), normal = new Float32Array(nT * 3);
  for (let t = 0; t < nT; t++) {
    const o = t * 9, u = [0, 1, 2].map(k => tris[o + 3 + k] - tris[o + k]), v = [0, 1, 2].map(k => tris[o + 6 + k] - tris[o + k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n);
    if (!(l > 1e-9)) continue;
    area[t] = l / 2; total += l / 2; for (let k = 0; k < 3; k++) normal[t * 3 + k] = n[k] / l;
  }
  const cell = total / samples, pts = []; // { p, n, a }: points spread evenly over the surface
  for (let t = 0; t < nT; t++) {
    if (!area[t]) continue;
    const o = t * 9, m = Math.min(400, Math.max(1, Math.ceil(area[t] / cell))), g = Math.ceil(Math.sqrt(m)), a = area[t] / (g * g), n = [normal[t * 3], normal[t * 3 + 1], normal[t * 3 + 2]];
    for (let i = 0; i < g; i++) for (let j = 0; j < g; j++) {
      let r = (i + 0.5) / g, s = (j + 0.5) / g; if (r + s > 1) { r = 1 - r; s = 1 - s; }
      pts.push({ p: [0, 1, 2].map(k => tris[o + k] + (tris[o + 3 + k] - tris[o + k]) * r + (tris[o + 6 + k] - tris[o + k]) * s), n, a });
    }
  }
  const res = Math.max(0.12, Math.sqrt((size[0] * size[1] + size[0] * size[2] + size[1] * size[2]) / 3 / 1.2e5)), eps = res * 1.6;
  const mask = new Uint8Array(pts.length);
  SIDES.forEach((side, si) => {
    const T = new Float32Array(tris.length), b = { xmin: Infinity, ymin: Infinity, xmax: -Infinity, ymax: -Infinity };
    for (let i = 0; i < tris.length; i += 3) { const q = side.to(tris[i], tris[i + 1], tris[i + 2]); T[i] = q[0]; T[i + 1] = q[1]; T[i + 2] = q[2]; b.xmin = Math.min(b.xmin, q[0]); b.xmax = Math.max(b.xmax, q[0]); b.ymin = Math.min(b.ymin, q[1]); b.ymax = Math.max(b.ymax, q[1]); }
    const H = buildHeightmap(T, { xmin: b.xmin - 3 * eps, ymin: b.ymin - 3 * eps, xmax: b.xmax + 3 * eps, ymax: b.ymax + 3 * eps }, res);
    pts.forEach((s, k) => {
      const lean = s.n[0] * side.up[0] + s.n[1] * side.up[1] + s.n[2] * side.up[2];
      if (lean < -0.02) return; // faces away
      const q = side.to(...s.p.map((v, i) => v + s.n[i] * eps)); // a step off the surface: is there anything above?
      const i = Math.round((q[0] - H.x0) / res), j = Math.round((q[1] - H.y0) / res);
      let h = Infinity; // the lowest of the cells around: the grid is padded at walls
      for (let b2 = -1; b2 <= 1; b2++) for (let a2 = -1; a2 <= 1; a2++) { const x = i + a2, y = j + b2; h = Math.min(h, x < 0 || y < 0 || x >= H.nx || y >= H.ny ? NEG : H.data[y * H.nx + x]); }
      if (h <= q[2] + Math.max(0.15, eps * 1.2 * (1 - lean))) mask[k] |= 1 << si;
    });
  });
  // flat outermost faces: whichever one lies on the bed first can be the stock's own face, which needs no cutting
  const ends = [bounds.zmax, bounds.zmin, bounds.ymin, bounds.ymax, bounds.xmin, bounds.xmax], outer = new Int8Array(pts.length).fill(-1);
  pts.forEach((s, k) => { for (let i = 0; i < 6; i++) { const a = SIDES[i].up.findIndex(v => v); if (s.n[a] * SIDES[i].up[a] > 0.9999 && Math.abs(s.p[a] - ends[i]) < 0.02) outer[k] = i; } });
  return { pts, mask, outer, total, stockBottom };
}

// Fewest sides that reach everything any side can reach. first: keep this side as the first one unless another start needs fewer.
export function pickSides({ pts, mask, outer, total, stockBottom }, first = 0) {
  const small = Math.max(1.5, total * 0.0015);
  const onBed = start => start !== first || stockBottom < 0.02 ? start ^ 1 : -1; // the face that may stay as it is
  const cover = start => {
    const skip = onBed(start), all = {}; pts.forEach((s, k) => { if (skip < 0 || outer[k] !== skip) all[mask[k]] = (all[mask[k]] || 0) + s.a; });
    const chosen = [start]; let bits = 1 << start;
    for (;;) {
      const gain = SIDES.map((_, i) => Object.entries(all).reduce((g, [m, a]) => g + (!(m & bits) && (m & (1 << i)) ? a : 0), 0));
      const opposite = start ^ 1; if (gain[opposite] > small) gain[opposite] *= 1.15; // turning it over is easier than standing it on edge
      const best = gain.indexOf(Math.max(...gain));
      if (!(gain[best] > small)) break;
      chosen.push(best); bits |= 1 << best;
    }
    const missed = Object.entries(all).reduce((g, [m, a]) => g + (m & bits ? 0 : a), 0);
    return { chosen, missed };
  };
  const keep = cover(first), best = SIDES.map((_, i) => cover(i)).sort((a, b) => a.chosen.length - b.chosen.length)[0];
  const plan = best.chosen.length < keep.chosen.length ? best : keep;
  const bits = plan.chosen.reduce((b, i) => b | (1 << i), 0), asIs = onBed(plan.chosen[0]);
  const sides = plan.chosen.map((i, order) => {
    // what only this side can reach (for the first side: everything it reaches), as flat levels in its own view
    const levels = new Map(); let only = 0, reach = 0, top = -Infinity; // top: highest point in this view, to say how deep a floor is
    for (const p of pts) top = Math.max(top, SIDES[i].to(...p.p)[2]);
    pts.forEach((s, k) => {
      if (!(mask[k] & (1 << i)) || outer[k] === asIs) return;
      reach += s.a;
      const others = mask[k] & bits & ~(1 << i); if (others) return;
      only += s.a;
      const up = SIDES[i].up; if (s.n[0] * up[0] + s.n[1] * up[1] + s.n[2] * up[2] > 0.9995) { const z = Math.round(SIDES[i].to(...s.p)[2] * 50) / 50; levels.set(z, (levels.get(z) || 0) + s.a); }
    });
    return { side: i, id: SIDES[i].id, name: SIDES[i].name, order, reach: reach / total, only: only / total, levels: [...levels].filter(([, a]) => a > 1).map(([z, a]) => ({ z, area: Math.round(a), deep: Math.round((top - z) * 10) / 10 })).sort((a, b) => b.z - a.z) };
  });
  const missedPts = pts.filter((_, k) => !(mask[k] & bits) && outer[k] !== asIs), box = missedPts.length ? [0, 1, 2].map(k => [Math.min(...missedPts.slice(0, 5000).map(s => s.p[k])), Math.max(...missedPts.slice(0, 5000).map(s => s.p[k]))]) : null;
  return { sides, reorient: plan.chosen[0] !== first, missed: plan.missed > small ? { area: Math.round(plan.missed), percent: Math.round(1000 * plan.missed / total) / 10, box } : null };
}
