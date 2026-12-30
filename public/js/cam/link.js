// Turns cutting passes into a full move list: ordering, stay-down links, minimal-lift
// retracts, ramp / helix / plunge entries. Moves are { t, x, y, z } with
// t: 0 rapid, 1 cut, 2 plunge, 3 ramp/lead.
import { sample, NEG, toolProfile } from './field.js';

export const RAPID = 0, CUT = 1, PLUNGE = 2, RAMP = 3;

const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Rotate a closed loop so it starts at the vertex nearest to p.
function rotateTo(pts, p) {
  let bi = 0, bd = Infinity;
  for (let i = 0; i < pts.length; i++) { const d = d2(pts[i], p); if (d < bd) { bd = d; bi = i; } }
  return bi ? [...pts.slice(bi), ...pts.slice(0, bi)] : pts;
}

// Distance from p to a pass (best orientation). Passes that carry spring passes are pinned (not rotated/reversed).
function unitDist(p, cur, allowReverse, pinned) {
  if (p.closed) {
    if (pinned) return { d: d2(p.pts[0], cur), rev: false, start: p.pts[0] };
    let m = Infinity, sp = p.pts[0];
    const step = Math.max(1, Math.floor(p.pts.length / 64));
    for (let k = 0; k < p.pts.length; k += step) { const d = d2(p.pts[k], cur); if (d < m) { m = d; sp = p.pts[k]; } }
    return { d: m, rev: false, start: sp };
  }
  const a = d2(p.pts[0], cur), b = d2(p.pts[p.pts.length - 1], cur);
  if (allowReverse && !pinned && !p.noReverse && b < a) return { d: b, rev: true, start: p.pts[p.pts.length - 1] };
  return { d: a, rev: false, start: p.pts[0] };
}

// Spring passes must directly follow the pass they repeat. A separate spring pass (pass.spring, starting where the
// previous pass ended) is bound to that pass as one unit. A spring that was concatenated into its own pass
// (pass.spring on the pass itself, repeated loop) simply travels with that pass.
const endOf = (p) => p.closed ? p.pts[0] : p.pts[p.pts.length - 1];
function bindUnits(passes) {
  const units = [];
  for (const p of passes) {
    const u = units[units.length - 1];
    if (p.spring && u && p.pts?.length && d2(p.pts[0], endOf(u.sp.length ? u.sp[u.sp.length - 1] : u.p)) < 0.05) u.sp.push(p);
    else units.push({ p, sp: p._sp ? p._sp.slice() : [] });
  }
  return units;
}
function emitUnit(u, cur, allowReverse, out) {
  const pinned = u.sp.length > 0;
  let p = u.p;
  const { rev } = unitDist(p, cur, allowReverse, pinned);
  if (p.closed && !pinned) p = { ...p, pts: rotateTo(p.pts, cur) };
  else if (rev) p = { ...p, pts: p.pts.slice().reverse() };
  if (p._sp) { const { _sp, ...r } = p; p = r; }
  out.push(p);
  for (const s of u.sp) out.push(s);
  return endOf(u.sp.length ? u.sp[u.sp.length - 1] : p);
}

// Greedy nearest-neighbour ordering. Open passes may be reversed, closed ones rotated.
// Spring passes stay directly behind the pass they repeat.
export function orderPasses(passes, start, { allowReverse = true } = {}) {
  const left = bindUnits(passes);
  const out = [];
  let cur = start;
  while (left.length) {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < left.length; i++) {
      const { d } = unitDist(left[i].p, cur, allowReverse, left[i].sp.length > 0);
      if (d < bd) { bd = d; bi = i; }
    }
    cur = emitUnit(left.splice(bi, 1)[0], cur, allowReverse, out);
  }
  return out;
}

// Waterline / contour order: levels stay top-down inside one region (a "chain" of similar loops at successive
// depths), and the chains are visited nearest-first, so the cutter steps down a wall without hopping elsewhere.
export function orderLevels(passes, start) {
  const units = bindUnits(passes);
  // a loop's region: centroid + size (not point count: a spring pass repeats the loop several times)
  const geo = (p) => {
    let x = 0, y = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const a of p.pts) { x += a[0]; y += a[1]; x0 = Math.min(x0, a[0]); x1 = Math.max(x1, a[0]); y0 = Math.min(y0, a[1]); y1 = Math.max(y1, a[1]); }
    return { c: [x / p.pts.length, y / p.pts.length], size: Math.max(x1 - x0, y1 - y0) };
  };
  const chains = [];
  for (const u of units) {
    const { c, size } = geo(u.p);
    let ch = chains.find(h => Math.hypot(h.c[0] - c[0], h.c[1] - c[1]) < 1.5 && Math.abs(h.size - size) < Math.max(1, h.size * 0.3) && !!h.closed === !!u.p.closed);
    if (!ch) { ch = { c, size, closed: u.p.closed, list: [] }; chains.push(ch); }
    ch.list.push(u);
  }
  const out = [];
  let cur = start;
  const rem = chains.slice();
  const lvl = (u) => u.p.level ?? u.p.pts[0][2];
  while (rem.length) {
    let bi = 0, bd = Infinity;
    rem.forEach((ch, i) => {
      const top = Math.max(...ch.list.map(lvl));
      for (const u of ch.list) if (lvl(u) === top) { const d = unitDist(u.p, cur, true, u.sp.length > 0).d; if (d < bd) { bd = d; bi = i; } }
    });
    const ch = rem.splice(bi, 1)[0];
    const byL = new Map();
    for (const u of ch.list) (byL.get(lvl(u)) || byL.set(lvl(u), []).get(lvl(u))).push(u);
    for (const l of [...byL.keys()].sort((a, b) => b - a)) {
      const sub = byL.get(l).map(u => ({ ...u.p, _sp: u.sp }));
      for (const p of orderPasses(sub, cur)) { out.push(p); cur = endOf(p); }
    }
  }
  // springs were emitted by orderPasses (flattened with _sp stripped); keep their bound order
  return out;
}

// Adaptive order: levels top-down; within a level nearest-neighbour, but a pass may only start where the
// level is already cleared (outside the stock, or swept by an earlier pass), because its entry is a plunge.
// If nothing is eligible the lowest remaining wavefront group goes next. Finishing passes (group >= 1e9) last.
export function orderGroups(passes, start, { stock, R = 3 } = {}) {
  const units = bindUnits(passes);
  const key = (u) => u.p.pts[0][2].toFixed(4);
  const levels = new Map();
  for (const u of units) (levels.get(key(u)) || levels.set(key(u), []).get(key(u))).push(u);
  const keys = [...levels.keys()].sort((a, b) => b - a);
  const out = [];
  let cur = start;
  // cleared-this-level mask
  let g = null;
  if (stock) {
    const m = R + 2, w = stock.xmax - stock.xmin + 2 * m, h = stock.ymax - stock.ymin + 2 * m;
    const res = Math.max(0.5, Math.sqrt(w * h / 4e5));
    g = { res, x0: stock.xmin - m, y0: stock.ymin - m, nx: Math.ceil(w / res) + 1, ny: Math.ceil(h / res) + 1 };
    g.data = new Uint8Array(g.nx * g.ny);
  }
  const rr = R * 0.9, n = g ? Math.ceil(rr / g.res) : 0, offs = [];
  if (g) for (let dj = -n; dj <= n; dj++) for (let di = -n; di <= n; di++) if (Math.hypot(di, dj) * g.res <= rr) offs.push(di, dj);
  const resetMask = () => {
    if (!g) return;
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
      const x = g.x0 + i * g.res, y = g.y0 + j * g.res;
      g.data[j * g.nx + i] = (x < stock.xmin || x > stock.xmax || y < stock.ymin || y > stock.ymax) ? 1 : 0;
    }
  };
  const cleared = (pt) => {
    const i = Math.round((pt[0] - g.x0) / g.res), j = Math.round((pt[1] - g.y0) / g.res);
    return i < 0 || j < 0 || i >= g.nx || j >= g.ny || g.data[j * g.nx + i] === 1;
  };
  const stampPath = (p) => {
    const pts = p.closed ? [...p.pts, p.pts[0]] : p.pts;
    const stampAt = (x, y) => {
      const ci = Math.round((x - g.x0) / g.res), cj = Math.round((y - g.y0) / g.res);
      for (let k = 0; k < offs.length; k += 2) {
        const i = ci + offs[k], j = cj + offs[k + 1];
        if (i >= 0 && j >= 0 && i < g.nx && j < g.ny) g.data[j * g.nx + i] = 1;
      }
    };
    stampAt(pts[0][0], pts[0][1]);
    for (let k = 1; k < pts.length; k++) {
      const L = d2(pts[k], pts[k - 1]), m = Math.max(1, Math.ceil(L / g.res));
      for (let s = 1; s <= m; s++) { const t = s / m; stampAt(pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * t, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * t); }
    }
  };
  const grp = (u) => u.p.group ?? 0;
  for (const k of keys) {
    const left = levels.get(k);
    resetMask();
    while (left.length) {
      const main = left.filter(u => grp(u) < 1e9);
      const pool = main.length ? main : left;
      const info = pool.map(u => ({ u, ...unitDist(u.p, cur, true, u.sp.length > 0) }));
      let cand = main.length && g ? info.filter(x => cleared(x.start)) : info;
      if (!cand.length) { const mg = Math.min(...info.map(x => grp(x.u))); cand = info.filter(x => grp(x.u) === mg); }
      let best = cand[0];
      for (const x of cand) if (x.d < best.d) best = x;
      left.splice(left.indexOf(best.u), 1);
      const before = out.length;
      cur = emitUnit(best.u, cur, true, out);
      if (g) for (let q = before; q < out.length; q++) stampPath(out[q]);
    }
  }
  return out;
}

// Highest tool-compensated surface along a straight XY line.
function maxAlong(cl, a, b) {
  if (!cl) return NEG;
  const L = d2(a, b), n = Math.max(1, Math.ceil(L / (cl.res * 0.75)));
  let m = NEG;
  for (let s = 0; s <= n; s++) {
    const t = s / n;
    const v = sample(cl, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
    if (v > m) m = v;
  }
  return m;
}

function rampAlong(loop, zFrom, zTo, angleDeg) {
  // Walk backwards from loop[0] far enough to descend (zFrom - zTo) at angleDeg; return
  // a forward ramp ending at loop[0] (z decreasing linearly).
  const drop = zFrom - zTo;
  if (drop <= 1e-4) return [];
  const need = drop / Math.tan(Math.max(0.5, angleDeg) * Math.PI / 180);
  const n = loop.length;
  const back = [loop[0]];
  let acc = 0, i = 0, guard = 0;
  while (acc < need && guard++ < 100000) {
    const a = loop[(i % n + n) % n], b = loop[((i - 1) % n + n) % n];
    const L = d2(a, b);
    if (acc + L >= need) {
      const t = (need - acc) / L;
      back.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      acc = need;
      break;
    }
    acc += L; back.push(b); i--;
    if (back.length > 20000) break;
  }
  back.reverse();
  let run = 0;
  const out = [];
  for (let k = 0; k < back.length; k++) {
    if (k) run += d2(back[k], back[k - 1]);
    out.push([back[k][0], back[k][1], zFrom - drop * (acc > 0 ? run / acc : 1)]);
  }
  return out;
}

// Point on a closed loop nearest to p: { d, i, p } with p between vertices i and i + 1.
function nearestOnLoop(loop, p) {
  let best = { d: Infinity };
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length], dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    const u = L > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
    const q = [a[0] + dx * u, a[1] + dy * u, a[2] + (b[2] - a[2]) * u], d = d2(q, p);
    if (d < best.d - 1e-9) best = { d, i, p: q };
  }
  return best;
}

// Step down onto a closed loop without stopping: from point `on` of the loop at height zFrom, follow the loop forward
// while sinking at angleDeg, then cut the whole loop from where the ramp ended. The loop's own heights (tabs) are kept.
// Returns { ramp, loop }: ramp ends at loop[0]. Small loops are followed several times round, like a helix.
function rampOnto(loop, on, zFrom, angleDeg) {
  const n = loop.length, ring = [on.p];
  for (let k = 1; k <= n; k++) ring.push(loop[(on.i + k) % n]);
  if (d2(ring[1], ring[0]) < 1e-6) ring.splice(1, 1);
  if (d2(ring[ring.length - 1], ring[0]) < 1e-6) ring.pop();
  const m = ring.length;
  let per = 0; for (let k = 0; k < m; k++) per += d2(ring[k], ring[(k + 1) % m]);
  if (m < 3 || per < 0.5) return null;
  const low = Math.min(...loop.map(p => p[2])), drop = zFrom - low;
  const need = Math.min(drop / Math.tan(Math.max(0.5, angleDeg) * Math.PI / 180), per * 12), ramp = [];
  let run = 0, k = 0;
  while (run < need - 1e-6) {
    const a = ring[k % m], b = ring[(k + 1) % m], L = d2(a, b), u = L > 0 ? Math.min(1, (need - run) / L) : 1;
    const steps = Math.max(1, Math.ceil(L * u / 2)); // short pieces, so a tab in the way is followed
    for (let s = 1; s <= steps; s++) { const v = u * s / steps; ramp.push([a[0] + (b[0] - a[0]) * v, a[1] + (b[1] - a[1]) * v, Math.max(zFrom - drop * (run + L * v) / need, a[2] + (b[2] - a[2]) * v)]); }
    run += L * u;
    if (u < 1) { const q = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u], out = [q]; for (let j = 1; j <= m; j++) out.push(ring[(k + j) % m]); return { ramp, loop: out }; }
    k++;
  }
  return { ramp, loop: Array.from({ length: m }, (_, j) => ring[(k + j) % m]) };
}

const STEEP = Math.tan(20 * Math.PI / 180);
/**
 * Safety net for finished toolpaths: wherever the cutter would drop into material (a plunge, or a step down at cutting
 * feed, such as after a tab), it zigzags down along the path it is about to cut instead. The path itself is unchanged,
 * so nothing is cut that wasn't going to be, and no mark is left. Rapids that would run into standing material (an
 * operation that expected earlier roughing) go over it, and feed down instead.
 * moves: [{ t, x, y, z }]; grid: the material still standing (gets cut); angle in degrees.
 */
export function rampDescents(moves, { tool, grid, angle = 3 }) {
  const trk = makeTracker(grid, tool), R = tool.diameter / 2, out = [], P = m => [m.x, m.y, m.z];
  const tan = Math.tan(Math.max(0.5, angle) * Math.PI / 180);
  let last = null, added = 0, skipped = 0;
  const emit = (t, p) => { if (t !== RAPID && last) trk.seg(last, p); out.push({ t, x: p[0], y: p[1], z: p[2] }); last = p; };
  const steep = (a, b) => a[2] - b[2] > 0.02 && a[2] - b[2] > d2(a, b) * STEEP;
  moves = moves.slice();
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m.t === 4) { out.push(m); continue; }
    if (m.t === RAPID && last) {
      const to = P(m), L = d2(last, to), z = Math.min(last[2], to[2]);
      if (L > 0.01) {
        let top = -Infinity;
        for (let s = 0, n = Math.max(1, Math.ceil(L / grid.res)); s <= n; s++) top = Math.max(top, trk.hit(last[0] + (to[0] - last[0]) * s / n, last[1] + (to[1] - last[1]) * s / n));
        if (top > z + 0.1) { // over it, then down
          const up = Math.max(last[2], to[2], top + 1);
          if (up > last[2]) emit(RAPID, [last[0], last[1], up]);
          emit(RAPID, [to[0], to[1], up]); added++;
          if (to[2] < up - 1e-6) i--; // now straight down: checked below
          continue;
        }
      } else if (to[2] < last[2] - 0.01) {
        const top = trk.hit(to[0], to[1]);
        if (top > to[2] + 0.1) {
          if (top + 0.5 < last[2]) emit(RAPID, [to[0], to[1], top + 0.5]);
          moves[i--] = { ...m, t: PLUNGE }; added++;
          continue;
        }
      }
    }
    if (m.t === RAPID || !last || !steep(last, P(m))) { emit(m.t, P(m)); continue; }
    // the whole drop: steep moves one after another
    let j = i, across = d2(last, P(m));
    while (j + 1 < moves.length && moves[j + 1].t !== RAPID && moves[j + 1].t !== 4 && steep(P(moves[j]), P(moves[j + 1]))) { j++; across += d2(P(moves[j - 1]), P(moves[j])); }
    const e = P(moves[j]), top = trk.under(e[0], e[1]), from = Math.min(last[2], top + 0.3), drop = from - e[2];
    // moving down a steep surface is not a plunge, and dropping through air is fine
    if (across > R || Math.min(last[2], top) - e[2] < 0.1) { for (; i <= j; i++) emit(moves[i].t, P(moves[i])); i--; continue; }
    // the path ahead, as far as it is needed and can be followed back
    const need = drop / tan, ahead = [e]; let len = 0;
    for (let k = j + 1; k < moves.length && len < need / 2; k++) {
      const a = ahead[ahead.length - 1]; let b = P(moves[k]);
      if (moves[k].t === RAPID || moves[k].t === 4 || steep(a, b) || steep(b, a)) break;
      const L = d2(a, b), room = need / 2 - len;
      if (L > room) b = a.map((v, q) => v + (b[q] - v) * room / L);
      ahead.push(b); len += Math.min(L, room);
    }
    if (len < 0.2) { // no room to move sideways at all: stay on top of this spot and say so, rather than force the cutter in
      if (drop < 0.3) { for (; i <= j; i++) emit(moves[i].t, P(moves[i])); i--; continue; }
      const stay = Math.min(last[2], top + 0.1);
      let k = i;
      while (k < moves.length && moves[k].t !== RAPID && moves[k].t !== 4 && moves[k].z < stay && d2(e, P(moves[k])) < Math.max(0.5, R * 0.25)) { emit(moves[k].t, [moves[k].x, moves[k].y, stay]); k++; }
      if (k > i) { skipped++; i = k - 1; continue; }
      emit(m.t, P(m)); continue;
    }
    const trips = Math.max(1, Math.ceil(need / (2 * len) - 1e-6)), total = 2 * len * trips;
    if (d2(last, e) > 1e-3) emit(m.t, [e[0], e[1], last[2]]);
    if (last[2] > from + 0.01) emit(PLUNGE, [e[0], e[1], from]);
    let run = 0;
    const go = b => { const a = last; run += d2(a, b); emit(RAMP, [b[0], b[1], Math.max(from - drop * Math.min(1, run / total), b[2])]); };
    for (let q = 0; q < trips; q++) { for (let k = 1; k < ahead.length; k++) go(ahead[k]); for (let k = ahead.length - 2; k >= 0; k--) go(ahead[k]); }
    if (d2(last, e) > 1e-6 || Math.abs(last[2] - e[2]) > 1e-6) emit(RAMP, e);
    added++; i = j;
  }
  return { moves: out, added, skipped };
}

// a0: start angle; ccw: turning direction; level: end with a flat circle
function helix(cx, cy, r, zFrom, zTo, angleDeg, { a0 = 0, ccw = true, level = true } = {}) {
  const pts = [];
  const circ = 2 * Math.PI * Math.max(r, 0.05);
  const perRev = circ * Math.tan(Math.max(0.5, angleDeg) * Math.PI / 180);
  const revs = Math.max(1, (zFrom - zTo) / perRev);
  const steps = Math.ceil(revs * 48);
  for (let s = 0; s <= steps; s++) {
    const a = a0 + (ccw ? 1 : -1) * (s / steps) * revs * 2 * Math.PI;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a), zFrom - (zFrom - zTo) * (s / steps)]);
  }
  // finish with one level circle
  for (let s = 1; level && s <= 48; s++) {
    const a = a0 + (ccw ? 1 : -1) * (revs * 2 * Math.PI + (s / 48) * 2 * Math.PI);
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a), zTo]);
  }
  return pts;
}

// Is the straight move a -> b (3D) clear of the tool-compensated surface? The first / last grid cell are
// skipped (1.25 cells): at a vertical wall the surface jumps there although both end points are valid positions.
function pathClear(cl, a, b, tol) {
  if (!cl) return true;
  const L = d2(a, b), res = cl.res;
  const skip = res * 1.25; // bilinear sampling reaches one cell beyond a node
  if (L <= 2 * skip) return true;
  const t0 = skip / L, t1 = 1 - t0, n = Math.max(1, Math.ceil((t1 - t0) * L / (res * 0.75)));
  for (let s = 0; s <= n; s++) {
    const t = t0 + (t1 - t0) * s / n;
    const v = sample(cl, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
    if (v > a[2] + (b[2] - a[2]) * t + tol) return false;
  }
  return true;
}

// Coarse record of what the cutter has removed (a heightfield stamped along cutting moves) so that entries
// can start just above the material that is really still there. Conservative: stamps are a little smaller
// than the tool, queries a little larger.
function makeTracker(g, tool) {
  const R = tool.diameter / 2, prof = toolProfile(tool), res = g.res;
  const sr = Math.max(0, R - res * 0.5), qr = R + res, sn = Math.ceil(sr / res), qn = Math.ceil(qr / res);
  const fp = [], qo = [];
  for (let dj = -sn; dj <= sn; dj++) for (let di = -sn; di <= sn; di++) { const rho = Math.hypot(di, dj) * res; if (rho <= sr) fp.push(di, dj, prof(rho)); }
  for (let dj = -qn; dj <= qn; dj++) for (let di = -qn; di <= qn; di++) if (Math.hypot(di, dj) * res <= qr) qo.push(di, dj);
  let top = -Infinity;
  for (let k = 0; k < g.data.length; k++) if (g.data[k] > top) top = g.data[k];
  const stampAt = (x, y, z) => {
    const ci = Math.round((x - g.x0) / res), cj = Math.round((y - g.y0) / res);
    for (let k = 0; k < fp.length; k += 3) {
      const i = ci + fp[k], j = cj + fp[k + 1];
      if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) continue;
      const idx = j * g.nx + i, zz = z + fp[k + 2];
      if (zz < g.data[idx]) g.data[idx] = zz;
    }
  };
  // the middle of the cutter's tip: an end mill hardly cuts there, so this is what must never be pushed straight down
  const cr = R * 0.55, cn = Math.ceil(cr / res), co = [];
  for (let dj = -cn; dj <= cn; dj++) for (let di = -cn; di <= cn; di++) if (Math.hypot(di, dj) * res <= cr) co.push(di, dj);
  const highest = cells => (x, y) => {
      const ci = Math.round((x - g.x0) / res), cj = Math.round((y - g.y0) / res);
      let m = -Infinity;
      for (let k = 0; k < cells.length; k += 2) {
        const i = ci + cells[k], j = cj + cells[k + 1];
        if (i >= 0 && j >= 0 && i < g.nx && j < g.ny && g.data[j * g.nx + i] > m) m = g.data[j * g.nx + i];
      }
      return m <= NEG ? -Infinity : m;
  };
  // the whole cutter, a little smaller than it is, so a wall it only touches doesn't count
  const hr = Math.max(0, R - res), hn = Math.ceil(hr / res), ho = [];
  for (let dj = -hn; dj <= hn; dj++) for (let di = -hn; di <= hn; di++) if (Math.hypot(di, dj) * res <= hr) ho.push(di, dj);
  return {
    under: highest(co), // highest material under the middle of the cutter at (x, y); -Infinity where there is none
    hit: highest(ho),   // the same for the whole cutter
    seg(a, b) {
      if (Math.min(a[2], b[2]) > top) return;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), n = Math.max(1, Math.ceil(L / (res * 0.75)));
      for (let s = 1; s <= n; s++) { const u = s / n; stampAt(a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u); }
    },
    // highest material under the tool footprint at (x, y); Infinity when unknown (outside the record)
    top(x, y) {
      const ci = Math.round((x - g.x0) / res), cj = Math.round((y - g.y0) / res);
      let m = -Infinity;
      for (let k = 0; k < qo.length; k += 2) {
        const i = ci + qo[k], j = cj + qo[k + 1];
        if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) return Infinity;
        const v = g.data[j * g.nx + i];
        if (v > m) m = v;
      }
      return m;
    },
    // the same along a straight line
    along(a, b) {
      const n = Math.max(1, Math.ceil(d2(a, b) / res));
      let m = -Infinity;
      for (let s = 0; s <= n; s++) m = Math.max(m, this.top(a[0] + (b[0] - a[0]) * s / n, a[1] + (b[1] - a[1]) * s / n));
      return m;
    },
  };
}

const SAME_XY = 0.05;

// Tangent lead-in / lead-out quarter arcs for finishing wall passes. loop = open polyline [[x,y,z]..] that ends
// where it starts (closed). Returns { inn, out } (arrays of [x,y,z]; inn[0] is the lead start, inn ends at the loop
// start; out begins after the loop end) or null when unsure / not clear of material.
function leadArcs(loop, D, cl, trk, pass, needIn, needOut) {
  const n = loop.length;
  if (n < 4) return null;
  const rl = Math.min(0.5 * D, 2);
  if (!(rl > 0.05)) return null;
  const z = loop[0][2];
  const dirAt = (a, b) => { const L = d2(a, b); return L > 1e-6 ? [(b[0] - a[0]) / L, (b[1] - a[1]) / L] : null; };
  let tIn = null, tOut = null, tPrev = null, tEnd = null;
  for (let k = 1; k < n && !tOut; k++) tOut = dirAt(loop[0], loop[k]);
  for (let k = n - 2; k >= 0 && !tPrev; k--) tPrev = dirAt(loop[k], loop[n - 1]);
  tIn = tOut; tEnd = tPrev;
  if (!tOut || !tPrev) return null;
  // a corner at the loop start: the arc would not be tangent to both neighbours
  if (tOut[0] * tPrev[0] + tOut[1] * tPrev[1] < Math.cos(30 * Math.PI / 180)) return null;
  const res = cl ? cl.res : 0.2, tol = 0.02;
  const build = (P, t, s, forward) => {
    const nx = -t[1] * s, ny = t[0] * s;                 // unit vector from the wall toward the open side
    const cx = P[0] + nx * rl, cy = P[1] + ny * rl;
    const a0 = Math.atan2(-ny, -nx);
    const steps = 9, pts = [];
    for (let k = 0; k <= steps; k++) {
      const u = k / steps;
      const a = forward ? a0 + s * (Math.PI / 2) * u : a0 - s * (Math.PI / 2) * (1 - u);
      pts.push([cx + rl * Math.cos(a), cy + rl * Math.sin(a), z]);
    }
    if (trk && !forward && trk.under(pts[0][0], pts[0][1]) > z + 0.1) return null; // the tool goes straight down here
    // clear check: cl <= z + tol, ignoring the part of the arc hugging the wall (the surface jumps there)
    for (const q of pts) {
      const dw = Math.abs((q[0] - P[0]) * nx + (q[1] - P[1]) * ny);        // distance from the wall tangent
      if (dw < 1.25 * res) continue;
      if (cl && sample(cl, q[0], q[1]) > z + tol) return null;
      if (trk && trk.top(q[0], q[1]) > z + 0.3) return null;
    }
    return pts;
  };
  const sides = pass.openSide === 'left' ? [1] : pass.openSide === 'right' ? [-1]
    : pass.material === 'right' || pass.climb === true ? [1] : pass.material === 'left' || pass.climb === false ? [-1] : cl ? [1, -1] : [];
  for (const s of sides) {
    const inn = needIn ? build(loop[0], tIn, s, false) : [];
    const out = needOut ? build(loop[n - 1], tEnd, s, true) : [];
    if (needIn && !inn || needOut && !out) continue;
    return { inn, out };
  }
  return null;
}

/**
 * passes: [{ pts:[[x,y,z]..], closed, entry:'ramp'|'helix'|'plunge'|'none', zTop, helix:{cx,cy,r} }]
 * opts: { safeZ, retractZ, cl, stayDown, rampAngle, feedClear, start, tool, track }
 *   track: heightfield of the material still standing (mutated: gets stamped by the emitted cuts); needs tool.
 */
export function link(passes, opts) {
  // round holes: the ramp angle, but in a hole hardly wider than the cutter at least 0.1 x diameter per turn (Bore takes 0.25),
  // or it would take hundreds of turns
  const ringAngle = r => Math.max(opts.rampAngle ?? 3, Math.atan(0.1 * (opts.tool?.diameter || 0) / (2 * Math.PI * Math.max(r, 0.05))) * 180 / Math.PI);
  const moves = [];
  const { safeZ, retractZ, cl } = opts;
  const stayDown = opts.stayDown ?? 0;
  const clear = opts.feedClear ?? 1;
  const trk = opts.track && opts.tool ? makeTracker(opts.track, opts.tool) : null;
  let last = null;
  const push = (t, p) => {
    if (trk && t !== RAPID && last) trk.seg(last, p);
    moves.push({ t, x: p[0], y: p[1], z: p[2] });
    last = p;
  };
  let cur = null;
  for (let pi = 0; pi < passes.length; pi++) {
    const pass = passes[pi];
    if (!pass.pts?.length) continue;
    let pts = pass.closed ? [...pass.pts, pass.pts[0]] : pass.pts;
    let entry = pass.entry || 'plunge';
    let leadOut = null;
    if ((pass.wall === true || pass.finish === true) && pass.closed && opts.tool && pass.pts.length >= 3) {
      // a spring pass bound to the previous pass (same start) continues without a lead-in; the pass before a
      // spring pass gets no lead-out (the springs repeat the loop in place, the last one leaves)
      const nx = passes[pi + 1];
      const bound = (q) => q?.spring && q.pts?.length && d2(q.pts[0], pts[0]) < SAME_XY;
      const needIn = !(pass.spring && cur && d2(cur, pts[0]) < SAME_XY), needOut = !bound(nx);
      const ld = leadArcs(pts, opts.tool.diameter, cl, trk, pass, needIn, needOut);
      if (ld) {
        if (needIn && ld.inn.length) { pts = [...ld.inn.slice(0, -1), ...pts]; entry = 'plunge'; }
        if (needOut) leadOut = ld.out.slice(1);
      }
    }
    let linked = false;
    const maxStep = opts.maxStep || 5;
    // the next level of a wall that was just cut: ramp down along it, without lifting or stopping
    if (cur && pass.closed && pts[0] === pass.pts[0] && (entry === 'ramp' || pass.wall)) {
      const unit = pass.loopN ? pass.pts.slice(0, pass.loopN) : pass.pts, laps = Math.round(pass.pts.length / unit.length);
      const on = nearestOnLoop(unit, cur), drop = cur[2] - on.p[2];
      if (drop > 0.05 && drop < 2 * maxStep && (on.d < SAME_XY || (cl && on.d <= stayDown && pathClear(cl, cur, [on.p[0], on.p[1], cur[2]], 0.002)))) {
        const r = rampOnto(unit, on, cur[2], opts.rampAngle ?? 3);
        if (r) {
          if (on.d > 1e-3) push(CUT, [on.p[0], on.p[1], cur[2]]);
          for (const q of r.ramp) push(RAMP, q);
          pts = [r.ramp[r.ramp.length - 1]];
          for (let k = 0; k < laps; k++) pts.push(...r.loop.slice(k ? 0 : 1), r.loop[0]);
          linked = true;
        }
      }
    }
    // the next level of a round hole: spiral straight on down from the ring that was just cut, without lifting
    const hx = pass.helix;
    if (!linked && cur && hx?.ring && entry === 'helix' && passes[pi - 1]?.helix && d2([passes[pi - 1].helix.cx, passes[pi - 1].helix.cy], [hx.cx, hx.cy]) < 1e-6 && cur[2] - pts[0][2] > 0.05) {
      const at = Math.atan2(cur[1] - hx.cy, cur[0] - hx.cx), b = pass.pts[1], a = pass.pts[0];
      const ccw = (a[0] - hx.cx) * (b[1] - hx.cy) - (a[1] - hx.cy) * (b[0] - hx.cx) > 0; // the same way round as the ring (climb / conventional)
      const h = helix(hx.cx, hx.cy, hx.r, cur[2], pts[0][2], ringAngle(hx.r), { a0: at, ccw, level: false });
      push(CUT, h[0]);
      for (let k = 1; k < h.length; k++) push(RAMP, h[k]);
      const on = nearestOnLoop(pass.pts, last), n = pass.pts.length;
      pts = [on.p]; for (let k = 1; k <= n; k++) pts.push(pass.pts[(on.i + k) % n]); pts.push(on.p);
      linked = true;
    }
    const p0 = pts[0];
    if (!linked && cur && d2(cur, p0) < SAME_XY) {
      // same spot (spring passes, level steps): straight up / down, never lift
      const dz = p0[2] - cur[2];
      if (Math.abs(dz) < 2 * maxStep && (dz > -0.05 || entry === 'plunge' || entry === 'none')) {
        if (Math.hypot(d2(cur, p0), dz) > 1e-6) push(dz < -0.05 ? PLUNGE : CUT, p0);
        linked = true;
      }
    }
    if (!linked && cur && stayDown > 0 && d2(cur, p0) <= stayDown && Math.abs(cur[2] - p0[2]) < 2 * maxStep) {
      if (pathClear(cl, cur, p0, 0.002)) { push(CUT, p0); linked = true; }
    }
    if (!linked) {
      const entryTop = Math.max(pass.zTop ?? p0[2], p0[2]);
      // travel to the point where the tool goes down
      const travel = to => {
        if (cur) {
          // minimal lift: clear the part along the way (or, without a part surface, whatever is still standing), but never above retract height
          const hi = cl || !trk ? maxAlong(cl, cur, to) : trk.along(cur, to);
          const lift = Math.min(retractZ, Math.max(hi, cur[2], entryTop) + clear);
          if (lift > cur[2]) push(RAPID, [cur[0], cur[1], lift]);
          push(RAPID, [to[0], to[1], lift]);
        } else {
          push(RAPID, [to[0], to[1], safeZ]);
          push(RAPID, [to[0], to[1], retractZ]);
        }
      };
      // entry start height: just above the material still standing there (never above zTop + clear)
      const capTop = entryTop + clear;
      const above = (x, y, zFloor) => trk ? Math.min(capTop, Math.max(trk.top(x, y) + 1, zFloor)) : capTop;
      // first path point that is within 0.5 of the material: the entry may start there instead of at the top
      const firstLow = (path) => {
        let s = 0;
        for (let k = 1; k < path.length; k++) { if (path[k][2] >= trk.top(path[k][0], path[k][1]) + 0.5) s = k; else break; }
        return s;
      };
      if (entry === 'helix' && pass.helix) {
        const { cx, cy, r } = pass.helix;
        const b = pass.pts[1], ccw = !pass.helix.ring || (p0[0] - cx) * (b[1] - cy) - (p0[1] - cy) * (b[0] - cx) > 0; // a ring is entered the way round it is cut
        const h = helix(cx, cy, r, entryTop, p0[2], pass.helix.ring ? ringAngle(r) : opts.rampAngle ?? 3, { ccw });
        const sIdx = trk ? firstLow(h) : 0;
        const hs = h[sIdx], ab = sIdx ? Math.min(capTop, hs[2] + clear) : capTop;
        travel(hs);
        push(RAPID, [hs[0], hs[1], Math.min(moves[moves.length - 1].z, ab)]);
        for (let k = sIdx; k < h.length; k++) push(RAMP, h[k]);
        push(RAMP, p0);
      } else if (entry === 'ramp' && pass.closed && entryTop - p0[2] > 0.01) {
        const r = rampAlong(pass.pts, entryTop, p0[2], opts.rampAngle ?? 3);
        if (r.length) {
          const sIdx = trk ? firstLow(r) : 0;
          const rs = r[sIdx], ab = sIdx ? Math.min(capTop, rs[2] + clear) : above(rs[0], rs[1], rs[2] + 0.5);
          travel(rs);
          push(RAPID, [rs[0], rs[1], Math.min(moves[moves.length - 1].z, ab)]);
          push(PLUNGE, rs);
          for (let k = sIdx + 1; k < r.length; k++) push(RAMP, r[k]);
        } else {
          travel(p0);
          push(RAPID, [p0[0], p0[1], Math.min(moves[moves.length - 1].z, capTop)]);
          push(PLUNGE, p0);
        }
      } else {
        travel(p0);
        const ab = trk ? above(p0[0], p0[1], p0[2] + 0.5) : Math.max(capTop, p0[2] + clear);
        push(RAPID, [p0[0], p0[1], Math.min(moves[moves.length - 1].z, ab)]);
        push(PLUNGE, p0);
      }
    }
    for (let k = 1; k < pts.length; k++) push(CUT, pts[k]);
    if (leadOut) for (const q of leadOut) push(CUT, q);
    cur = leadOut?.length ? leadOut[leadOut.length - 1] : pts[pts.length - 1];
  }
  if (cur) push(RAPID, [cur[0], cur[1], safeZ]);
  return moves;
}

export function packMoves(moves) {
  const a = new Float32Array(moves.length * 4);
  moves.forEach((m, i) => { a[i * 4] = m.t; a[i * 4 + 1] = m.x; a[i * 4 + 2] = m.y; a[i * 4 + 3] = m.z; });
  return a;
}
