// What earlier setups leave of the block, seen from a later one: the height the stock starts at in every cell, and how
// high earlier sides have cut up from underneath. Maths only, no DOM, so Node can test it.
//
// Every setup places the part the same way (turned, then moved until its lowest corner is at 0, see prepareGeometry),
// so between two setups turned by quarter turns:  here = M · there + t, with t = the part's size on the axes M reverses.
import { StockCore } from './stockcore.js';

const EPS = 1e-3;

// Rz·Ry·Rx, the order the part is turned in
function turn([a = 0, b = 0, c = 0]) {
  const r = v => v * Math.PI / 180, ca = Math.cos(r(a)), sa = Math.sin(r(a)), cb = Math.cos(r(b)), sb = Math.sin(r(b)), cc = Math.cos(r(c)), sc = Math.sin(r(c));
  return [[cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa], [sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa], [-sb, cb * sa, cb * ca]];
}

// How coordinates of a setup turned `from` map to one turned `to`; size: the part's size in the `to` setup.
// null when the two are not a whole number of quarter turns apart. partSize: the part's size in the `from` setup.
export function between(from, to, size) {
  const A = turn(to), B = turn(from);
  const M = A.map(row => [0, 1, 2].map(j => row[0] * B[j][0] + row[1] * B[j][1] + row[2] * B[j][2]));
  if (M.some(row => row.some(v => Math.abs(v - Math.round(v)) > 2e-3))) return null;
  for (const row of M) for (let j = 0; j < 3; j++) row[j] = Math.round(row[j]) || 0;
  const t = M.map((row, i) => row.includes(-1) ? size[i] : 0);
  const partSize = [0, 1, 2].map(j => size[M.findIndex(row => row[j])]);
  return { M, t, partSize };
}

// Cut finished toolpaths into a stock.
export function cutMoves(core, list) {
  for (const { tool, moves: m } of list || []) {
    core.setTool(tool);
    for (let i = 0, p = -1; i < m.length; i += 4) {
      if (m[i] === 4) continue;
      if (p >= 0 && m[i] !== 0) core.segment([m[p + 1], m[p + 2], m[p + 3]], [m[i + 1], m[i + 2], m[i + 3]]);
      p = i;
    }
  }
}

// core: the new setup's untouched stock. setups: [{ stock, M, t, ops: [{ tool, moves }] }], the earlier ones in order.
// Returns { top, floor, walls } per cell of core, or null when nothing was taken off. walls: where exactly the cutter left
// its walls (as StockCore keeps it: dx, dy, wnx, wny), for cuts from above (top) and from below (low), so that round
// walls stay round instead of following the cells. Cuts only ever remove, so each earlier
// setup is worked out from a full block and what they remove is added up. Where unsure, material stays.
export function carryStart(core, setups, maxCells) {
  const { nx, ny, rx, ry, stock: s } = core, n = nx * ny;
  const top = new Float32Array(n).fill(s.zmax), floor = new Float32Array(n).fill(s.zmin);
  const lo = [s.xmin, s.ymin], none = () => ({ dx: new Float32Array(n), dy: new Float32Array(n), wnx: new Float32Array(n), wny: new Float32Array(n) });
  const walls = { top: null, low: null };
  for (const su of setups || []) {
    if (!su.ops.length) continue;
    const old = new StockCore(su.stock, maxCells);
    cutMoves(old, su.ops);
    const { M, t } = su, b = old.stock, min = [b.xmin, b.ymin, b.zmin], max = [b.xmax, b.ymax, b.zmax];
    // each old axis i follows one new axis: old[i] = sign[i] * (new[axis[i]] - t[axis[i]])
    const axis = [0, 1, 2].map(i => M.findIndex(row => row[i])), sign = [0, 1, 2].map(i => M[axis[i]][i]);
    const back = (i, v) => sign[i] * (v - t[axis[i]]), inside = (i, v) => v >= min[i] - EPS && v <= max[i] + EPS;
    const cell = (i, v) => Math.max(0, Math.min((i ? old.ny : old.nx) - 1, Math.round((v - min[i]) / (i ? old.ry : old.rx))));
    // take [a, b] (new heights) off cell k: only what reaches down from the top or up from the underside shows
    const take = (k, a, b) => {
      const down = b >= top[k] - EPS, up = a <= floor[k] + EPS;
      if (down) top[k] = Math.max(s.zmin, Math.min(top[k], a));
      if (up) floor[k] = Math.min(s.zmax, Math.max(floor[k], b));
    };
    if (axis[2] === 2) { // old up is up or down here
      const W = walls[sign[2] > 0 ? 'top' : 'low'] ||= none(), far = 1.5 * Math.max(rx, ry), wall = wallNear(old, Math.max(rx, ry));
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const at = [s.xmin + i * rx, s.ymin + j * ry], x = back(0, at[axis[0]]), y = back(1, at[axis[1]]);
        if (!inside(0, x) || !inside(1, y)) continue;
        const k = j * nx + i, d = wall(x, y, cell(0, x), cell(1, y)), h = wall.h, near = Math.abs(d) <= far, was = sign[2] > 0 ? top[k] : floor[k];
        if (h < b.zmax - EPS) {
          const z = Math.max(h, b.zmin);
          if (sign[2] > 0) take(k, z + t[2], b.zmax + t[2]); else take(k, t[2] - b.zmax, t[2] - z);
        }
        const cut = was !== (sign[2] > 0 ? top[k] : floor[k]);
        if (!cut && (!near || ((W.wnx[k] || W.wny[k]) && Math.hypot(W.dx[k], W.dy[k]) <= Math.abs(d)))) continue;
        // the same direction seen from here, and the way to the wall (never out of the stock)
        const v = [0, 0]; if (near) { v[axis[0]] = sign[0] * wall.x; v[axis[1]] = sign[1] * wall.y; }
        let ox = near ? -d * v[0] : 0, oy = near ? -d * v[1] : 0;
        if ((i === 0 && ox < 0) || (i === nx - 1 && ox > 0)) ox = 0;
        if ((j === 0 && oy < 0) || (j === ny - 1 && oy > 0)) oy = 0;
        W.dx[k] = ox; W.dy[k] = oy; W.wnx[k] = v[0]; W.wny[k] = v[1];
      }
      continue;
    }
    // old up is sideways here: u is the old axis that now stands upright, v the one that stays level
    const u = axis[0] === 2 ? 0 : 1, v = 1 - u, across = axis[2], along = axis[v];
    const len = u ? old.ny : old.nx, step = u ? old.ry : old.rx;
    const zOf = q => t[2] + sign[u] * q; // new height of old coordinate q
    const boxLo = Math.min(zOf(min[u]), zOf(max[u])), boxHi = Math.max(zOf(min[u]), zOf(max[u]));
    // for every line along u: the running highest stock, going down from the new top and up from the new underside
    const run = (z, dir) => {
      if (z < boxLo - EPS || z > boxHi + EPS) return null; // outside the old block: solid
      const q0 = cell(u, back(u, z)), d = dir * sign[u], count = d > 0 ? len - q0 : q0 + 1, lines = u ? old.nx : old.ny;
      const high = new Float32Array(count * lines);
      for (let l = 0; l < lines; l++) for (let c = 0, m = -Infinity; c < count; c++) {
        const q = q0 + d * c, h = old.h[u ? q * old.nx + l : l * old.nx + q];
        m = Math.max(m, h < b.zmax - EPS ? h : Infinity);
        high[l * count + c] = m;
      }
      // how far from z the cut runs at depth w, as a new height (z itself when it does not start there)
      return (l, w) => {
        let a = 0, e = count;
        while (a < e) { const m = (a + e) >> 1; if (high[l * count + m] <= w + EPS) a = m + 1; else e = m; }
        if (!a) return z;
        if (a === count) return dir < 0 ? boxLo : boxHi;
        return zOf(min[u] + (q0 + d * (a - 0.5)) * step);
      };
    };
    const down = run(s.zmax, -1), up = run(s.zmin, 1);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const at = [lo[0] + i * rx, lo[1] + j * ry], w = back(2, at[across]), c = back(v, at[along]);
      if (!inside(2, w) || !inside(v, c)) continue;
      const k = j * nx + i, l = cell(v, c);
      if (down) { const z = down(l, w); if (z < s.zmax) take(k, z, s.zmax); }
      if (up) { const z = up(l, w); if (z > s.zmin) take(k, s.zmin, z); }
    }
  }
  const only = (setups || []).find(su => su.only)?.only;
  if (only) keepAttached(core, top, floor, only);
  let any = false;
  for (let k = 0; k < n; k++) {
    if (top[k] <= floor[k] + EPS) { top[k] = s.zmin; floor[k] = s.zmax; any = true; } // open right through: nothing left here
    else if (top[k] < s.zmax || floor[k] > s.zmin) any = true;
  }
  return any ? { top, floor, walls } : null;
}

// The wall a cutter left near a point of a cut stock. wall(x, y, i, j), with (i, j) the cell the point is in, returns how far
// the point is on the cut side of it (negative: in the material; Infinity: no wall near), and sets wall.x, wall.y (its
// direction, into the cut) and wall.h, the height at the point itself: the cells may lie differently, or be bigger, here.
function wallNear(old, res) {
  const { h, dx, dy, wnx, wny, nx, ny, rx, ry, stock: s } = old, big = Math.max(rx, ry), m = Math.max(1, Math.round(res / big));
  const at = (x, y) => Math.max(0, Math.min(ny - 1, Math.round((y - s.ymin) / ry))) * nx + Math.max(0, Math.min(nx - 1, Math.round((x - s.xmin) / rx)));
  function wall(x, y, i, j) {
    const q = j * nx + i;
    let best = Infinity, w = -1;
    wall.h = h[q];
    const look = (u, v) => {
      if (u < 0 || v < 0 || u >= nx || v >= ny) return;
      const c = v * nx + u, a = wnx[c], b = wny[c];
      if (a === 0 && b === 0) return;
      const ex = x - s.xmin - u * rx - dx[c], ey = y - s.ymin - v * ry - dy[c], d = ex * a + ey * b;
      if (Math.abs(ex * b - ey * a) > 1.1 * big * m || Math.abs(d) >= Math.abs(best)) return; // (too far along the wall to tell)
      best = d; w = c;
    };
    look(i, j);
    if (w < 0) for (let v = -m; v <= m; v += m) for (let u = -m; u <= m; u += m) if (u || v) look(i + u, j + v);
    if (w < 0) return Infinity;
    const a = wall.x = wnx[w], b = wall.y = wny[w], own = best + (s.xmin + i * rx - x) * a + (s.ymin + j * ry - y) * b;
    if (Math.abs(best) > 1e-5 && own * best < 0) { // the middle of the cell is on the other side of the wall
      const side = Math.sign(best);
      for (const f of [1, 1.5]) { const z = h[at(x + side * f * big * a, y + side * f * big * b)]; if (side > 0 ? z < h[q] - EPS : z > h[q] + EPS) { wall.h = z; break; } }
    }
    return best;
  }
  return wall;
}

// Leaves only the piece the part is in: what is not attached to it any more is taken away, as the user does by hand.
// loops: the part's outline from above [[x, y], …]; thin: tabs up to this thick beside the part count as cut.
export function keepAttached(core, top, floor, { loops, thin = 0 }) {
  const { nx, ny, rx, ry, stock: s } = core, n = nx * ny, part = new Uint8Array(n), seen = new Uint8Array(n), todo = [];
  for (let j = 0; j < ny; j++) { // the cells inside the outline, row by row
    const y = s.ymin + j * ry + 1e-5, cuts = [];
    for (const l of loops) for (let i = 0; i < l.length; i++) {
      const [ax, ay] = l[i], [bx, by] = l[(i + 1) % l.length];
      if ((ay > y) !== (by > y)) cuts.push(ax + (bx - ax) * (y - ay) / (by - ay));
    }
    cuts.sort((a, b) => a - b);
    for (let c = 0; c + 1 < cuts.length; c += 2) for (let i = Math.max(0, Math.ceil((cuts[c] - s.xmin) / rx)), e = Math.min(nx - 1, Math.floor((cuts[c + 1] - s.xmin) / rx)); i <= e; i++) part[j * nx + i] = 1;
  }
  const solid = k => top[k] > floor[k] + EPS, tab = k => !part[k] && top[k] - floor[k] <= thin && (top[k] < s.zmax - EPS || floor[k] > s.zmin + EPS);
  for (let k = 0; k < n; k++) if (part[k] && solid(k)) { seen[k] = 1; todo.push(k); }
  if (!todo.length) return;
  while (todo.length) {
    const k = todo.pop(), i = k % nx;
    for (const q of [i ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx]) {
      if (q < 0 || q >= n || seen[q] || !solid(q) || tab(q) || Math.min(top[k], top[q]) - Math.max(floor[k], floor[q]) < 0.05) continue;
      seen[q] = 1; todo.push(q);
    }
  }
  for (let k = 0; k < n; k++) if (!seen[k]) { top[k] = s.zmin; floor[k] = s.zmax; }
}

// The box around what is left of the block, or null when nothing was taken off.
export function pieceBox(core, start) {
  if (!start) return null;
  const { nx, ny, rx, ry, stock: s } = core, b = { xmin: Infinity, ymin: Infinity, zmin: Infinity, xmax: -Infinity, ymax: -Infinity, zmax: -Infinity };
  for (let j = 0, k = 0; j < ny; j++) for (let i = 0; i < nx; i++, k++) {
    if (!(start.top[k] > start.floor[k] + EPS)) continue;
    const x = s.xmin + i * rx, y = s.ymin + j * ry;
    b.xmin = Math.min(b.xmin, x); b.xmax = Math.max(b.xmax, x); b.ymin = Math.min(b.ymin, y); b.ymax = Math.max(b.ymax, y); b.zmin = Math.min(b.zmin, start.floor[k]); b.zmax = Math.max(b.zmax, start.top[k]);
  }
  return b.xmax > b.xmin ? b : null;
}

// A number for each toolpath array, so a key changes when an operation is generated again.
const ids = new WeakMap();
let last = 0;
const identity = o => { if (!ids.has(o)) ids.set(o, ++last); return ids.get(o); };
// Everything the carried stock is made from.
export const carryKey = setups => setups.length ? JSON.stringify(setups.map(su => [su.stock, su.M, su.t, su.ops.map(o => [o.tool, identity(o.moves)]), su.only])) : '';
