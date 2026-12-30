// Toolpath worker: keeps the part mesh, builds heightmaps, runs strategies off the UI thread.
// Several of these run in parallel (a pool). One of them also tracks the "remaining stock"
// so later operations can skip air cuts and rest-machine only what is left.
import { buildHeightmap, cloneGrid, sample, NEG, toolProfile } from './field.js';
import { runStrategy, resolveParams, wideStock } from './strategies.js';
import { link, rampDescents, orderPasses, orderLevels, orderGroups, packMoves } from './link.js';
import { partSummary, refineHoles, detectHoles, flatLevels } from './features.js';
import { threadForHole } from './threads.js';
import { exactShapes, uprightHoles, withExactHoles, insideCorners } from './cadfeatures.js';
import { sideCover, pickSides } from './sides.js';
import { reachable, endMillChain } from './makeable.js';
import { sliceAbove, outersOnly, diskPath, boolOp, offsetRaw, areaMM2 } from './slice.js';
import { cutterLoad } from './load.js';
import { holderGeom } from '../tools.js';
import { StockCore } from './stockcore.js';
import { carryStart, pieceBox } from './carryover.js';
import { leftToCut } from './lefttocut.js';

let model = null;          // { tris: Float32Array, bounds, shapes: exact CAD shapes or null }
const hmCache = new Map(); // key -> heightmap
let remain = null;         // remaining-stock heightfield { grid, stock, under, wide }, see stockReset

function gridBounds(stock, margin) {
  return { xmin: stock.xmin - margin, ymin: stock.ymin - margin, xmax: stock.xmax + margin, ymax: stock.ymax + margin };
}

function heightmap(stock, margin, res) {
  const key = `${res.toFixed(4)}|${margin.toFixed(2)}|${stock.xmin},${stock.ymin},${stock.xmax},${stock.ymax}`;
  if (!hmCache.has(key)) {
    if (hmCache.size > 6) hmCache.delete(hmCache.keys().next().value);
    hmCache.set(key, buildHeightmap(model.tris, gridBounds(stock, margin), res));
  }
  return hmCache.get(key);
}

// Round holes from above: read from the heights, measured on the mesh, and exact where the part came from a CAD file.
function recognisedHoles(H) {
  const holes = refineHoles(detectHoles(H, model.bounds), model.tris);
  return model.shapes ? withExactHoles(holes, uprightHoles(model.shapes, model.bounds, (x, y) => sample(H, x, y))) : holes;
}

// Clamps / keep-out boxes become obstacles: the heightmap is raised over them (plus clearance).
function withFixtures(H, fixtures, clearance = 3) {
  if (!fixtures?.length) return H;
  const g = cloneGrid(H);
  for (const f of fixtures) {
    const x0 = f.xmin - clearance, x1 = f.xmax + clearance, y0 = f.ymin - clearance, y1 = f.ymax + clearance;
    const i0 = Math.max(0, Math.floor((x0 - g.x0) / g.res)), i1 = Math.min(g.nx - 1, Math.ceil((x1 - g.x0) / g.res));
    const j0 = Math.max(0, Math.floor((y0 - g.y0) / g.res)), j1 = Math.min(g.ny - 1, Math.ceil((y1 - g.y0) / g.res));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = j * g.nx + i; if (g.data[k] < f.ztop) g.data[k] = f.ztop; }
  }
  return g;
}

// In a much bigger piece of stock only the part and a little beside it matter: a smaller map is faster, and finer
const LOCAL = new Set(['adaptive', 'adaptive2d', 'pocket', 'contour', 'ramp', 'steepShallow', 'flat', 'drill', 'bore', 'circular', 'tap']);
function mapArea(type, q, tool, stock, part) {
  if (!LOCAL.has(type) || (['adaptive', 'adaptive2d', 'pocket', 'contour', 'ramp', 'steepShallow'].includes(type) && !/^around/i.test(q.area || ''))) return stock;
  const m = 2 * tool.diameter + 5; if (!wideStock(stock, part, m)) return stock;
  return { ...stock, xmin: Math.max(stock.xmin, part.xmin - m), xmax: Math.min(stock.xmax, part.xmax + m), ymin: Math.max(stock.ymin, part.ymin - m), ymax: Math.min(stock.ymax, part.ymax + m) };
}

function autoRes(type, tool, q, stock, margin) {
  const D = tool.diameter;
  const finishing = !['face', 'adaptive', 'adaptive2d', 'pocket', 'pocket2d', 'drill', 'bore', 'thread', 'circular'].includes(type);
  let r = Number(q.resolution) > 0 ? Number(q.resolution) : (finishing ? Math.min(D / 24, Math.max(q.stepover / 3, 0.05)) : Math.min(D / 12, Math.max(q.stepover / 2, 0.1)));
  if (type === 'vcarve') r = Math.min(r, Math.max(0.05, q.stepover / 2));
  if (!(Number(q.resolution) > 0)) {
    // the grid pads every wall by ~0.7 x resolution, so the passes that cut the final wall need a fine grid
    // (flat tools only: they cut the sharp vertical walls; ball/bull/V finishing keeps its stepover-based grid)
    const flatTool = !['ball', 'bull', 'vbit', 'chamfer', 'spot', 'drill'].includes(tool.type);
    if (finishing && flatTool) r = Math.min(r, D / 30, 0.1);
    else r = Math.min(r, D / 16, 0.25);
  }
  r = Math.max(0.04, Math.min(r, 1));
  const area = (stock.xmax - stock.xmin + 2 * margin) * (stock.ymax - stock.ymin + 2 * margin);
  const flat = !['ball', 'bull', 'vbit', 'chamfer', 'spot', 'drill'].includes(tool.type);
  // keep the work bounded: cells <= 1.6M and (for non-flat tools) cells * footprint <= 6e8
  for (let i = 0; i < 40; i++) {
    const cells = area / (r * r);
    const foot = flat ? 1 : Math.PI * Math.pow(D / 2 / r, 2);
    if (cells <= 1.6e6 && cells * foot <= 6e8) break;
    r *= 1.15;
  }
  return r;
}

// ---------------------------------------------------------------- remaining stock
// What earlier setups left (carryover.js), by key. { core, top, floor }: top and floor are null where nothing was taken off.
// undefined: not worked out yet, and `carry` was not sent along.
const carriedStock = new Map();
function carriedFor({ stock, carryKey, carry }) {
  if (!carryKey) return null;
  let c = carriedStock.get(carryKey);
  if (!c) {
    if (!carry) return undefined;
    const core = new StockCore(stock, 600000), start = carryStart(core, carry, 600000);
    c = { stock, nx: core.nx, ny: core.ny, rx: core.rx, ry: core.ry, top: start?.top || null, floor: start?.floor || null };
  }
  carriedStock.delete(carryKey); carriedStock.set(carryKey, c); // the last few are kept
  if (carriedStock.size > 3) carriedStock.delete(carriedStock.keys().next().value);
  return c;
}

// The stock standing at a spot: { top, floor } from the four cells around it, or null where nothing is left (or never was).
function carriedAt(c, x, y) {
  const s = c.stock, u = (x - s.xmin) / c.rx, v = (y - s.ymin) / c.ry;
  if (u < -1e-3 || v < -1e-3 || u > c.nx - 1 + 1e-3 || v > c.ny - 1 + 1e-3) return null;
  if (!c.top) return { top: s.zmax, floor: s.zmin };
  const i0 = Math.max(0, Math.min(c.nx - 1, Math.floor(u))), j0 = Math.max(0, Math.min(c.ny - 1, Math.floor(v))), i1 = Math.min(c.nx - 1, i0 + 1), j1 = Math.min(c.ny - 1, j0 + 1);
  let top = -Infinity, floor = Infinity;
  for (const k of [j0 * c.nx + i0, j0 * c.nx + i1, j1 * c.nx + i0, j1 * c.nx + i1]) if (c.top[k] > s.zmin + 1e-3) { top = Math.max(top, c.top[k]); floor = Math.min(floor, c.floor[k]); }
  return top > floor + 1e-3 ? { top, floor } : null;
}

// grid: how high the stock stands (NEG: nothing there). After earlier setups also
//   under: how high its underside is, so a cut that comes through leaves nothing
//   wide:  grid and under with every wall 1 mm thicker, for the heights the tool travels and goes down at: a part that was
//          turned over or clamped again never sits in quite the same place. What there is to cut is read from grid.
const SLACK = 1;
function stockReset(stock, carried = null) {
  const margin = 15;
  const res = Math.max(0.2, Math.sqrt((stock.xmax - stock.xmin + 2 * margin) * (stock.ymax - stock.ymin + 2 * margin) / 1.2e6));
  const g = { nx: 0, ny: 0, x0: stock.xmin - margin, y0: stock.ymin - margin, res, data: null };
  g.nx = Math.ceil((stock.xmax - stock.xmin + 2 * margin) / res) + 1;
  g.ny = Math.ceil((stock.ymax - stock.ymin + 2 * margin) / res) + 1;
  g.data = new Float32Array(g.nx * g.ny);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const x = g.x0 + i * res, y = g.y0 + j * res;
    g.data[j * g.nx + i] = (x >= stock.xmin && x <= stock.xmax && y >= stock.ymin && y <= stock.ymax) ? stock.zmax : NEG;
  }
  remain = { grid: g, stock };
  if (!carried?.top) return;
  const under = new Float32Array(g.data.length).fill(stock.zmin), was = g.data.slice();
  for (let k = 0; k < was.length; k++) if (was[k] > NEG) {
    const at = carriedAt(carried, g.x0 + (k % g.nx) * res, g.y0 + Math.floor(k / g.nx) * res);
    if (at) { g.data[k] = at.top; under[k] = at.floor; } else { g.data[k] = NEG; under[k] = Infinity; }
  }
  const wide = { grid: cloneGrid(g), under: under.slice() }, r = Math.ceil(SLACK / res - 1e-6), ring = [];
  for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (Math.hypot(i, j) * res <= SLACK + res / 2) ring.push(i, j);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const k = j * g.nx + i, h = g.data[k]; if (h <= NEG) continue;
    if (i && j && i < g.nx - 1 && j < g.ny - 1 && [k - 1, k + 1, k - g.nx, k + g.nx].every(q => g.data[q] === h && under[q] === under[k])) continue; // only steps reach out
    for (let q = 0; q < ring.length; q += 2) {
      const a = i + ring[q], c = j + ring[q + 1]; if (a < 0 || c < 0 || a >= g.nx || c >= g.ny) continue;
      const o = c * g.nx + a; if (was[o] <= NEG) continue; // beside the block
      if (h > wide.grid.data[o]) wide.grid.data[o] = h; if (under[k] < wide.under[o]) wide.under[o] = under[k];
    }
  }
  Object.assign(remain, { under, wide });
}

function footprint(tool, res) {
  const R = tool.diameter / 2, prof = toolProfile(tool), n = Math.ceil(R / res), o = [];
  for (let dj = -n; dj <= n; dj++) for (let di = -n; di <= n; di++) {
    const rho = Math.hypot(di, dj) * res;
    if (rho <= R) o.push(di, dj, prof(rho));
  }
  return o;
}

// Lower the remaining stock along a move list (what this operation will actually remove).
function stampMoves(moves, tool) {
  stampGrid(moves, tool, remain.grid, remain.under);
  if (remain.wide) stampGrid(moves, tool, remain.wide.grid, remain.wide.under);
}
function stampGrid(moves, tool, g, under) {
  const fp = footprint(tool, g.res), step = g.res * 0.75;
  const stampAt = (x, y, z) => {
    const ci = Math.round((x - g.x0) / g.res), cj = Math.round((y - g.y0) / g.res);
    for (let k = 0; k < fp.length; k += 3) {
      const i = ci + fp[k], j = cj + fp[k + 1];
      if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) continue;
      const idx = j * g.nx + i, zz = z + fp[k + 2];
      if (zz < g.data[idx]) g.data[idx] = under && zz <= under[idx] + 1e-3 ? NEG : zz;
    }
  };
  let px = null, py, pz;
  for (let i = 0; i < moves.length; i += 4) {
    const t = moves[i];
    if (t === 4) continue;
    const x = moves[i + 1], y = moves[i + 2], z = moves[i + 3];
    if (px !== null && t !== 0 && Math.min(z, pz) < remain.stock.zmax + 0.01) {
      const L = Math.hypot(x - px, y - py, z - pz), n = Math.max(1, Math.ceil(L / step));
      for (let s = 1; s <= n; s++) { const u = s / n; stampAt(px + (x - px) * u, py + (y - py) * u, pz + (z - pz) * u); }
    }
    px = x; py = y; pz = z;
  }
}

// Does the tool at (x,y,z) touch remaining material? Checks every grid cell under the cutter,
// with the cutter grown by one cell and a small margin so that thin finishing skins always count.
let engageFp = null, engageTool = null;
function engages(x, y, z, tool) {
  const g = remain.grid;
  if (engageTool !== tool) {
    const R = tool.diameter / 2 + g.res, prof = toolProfile(tool), n = Math.ceil(R / g.res), o = [];
    for (let dj = -n; dj <= n; dj++) for (let di = -n; di <= n; di++) {
      const rho = Math.hypot(di, dj) * g.res;
      if (rho <= R) o.push(di, dj, prof(Math.max(0, rho - g.res)));
    }
    engageFp = o; engageTool = tool;
  }
  const ci = Math.round((x - g.x0) / g.res), cj = Math.round((y - g.y0) / g.res);
  for (let k = 0; k < engageFp.length; k += 3) {
    const i = ci + engageFp[k], j = cj + engageFp[k + 1];
    if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) continue;
    const v = g.data[j * g.nx + i];
    if (v > NEG && v > z + engageFp[k + 2] - 0.05) return true;
  }
  return false;
}

// Remove cutting runs that never touch remaining material (air cuts) and tidy the rapids around them.
function trimAir(moves, tool) {
  const R = tool.diameter / 2;
  const n = moves.length / 4;
  const keep = new Uint8Array(n).fill(1);
  let saved = 0, removedRuns = 0;
  let i = 0;
  while (i < n) {
    if (moves[i * 4] === 0 || moves[i * 4] === 4) { i++; continue; }
    // a run = consecutive non-rapid moves
    let j = i;
    while (j < n && moves[j * 4] !== 0 && moves[j * 4] !== 4) j++;
    let engaged = false, len = 0;
    for (let k = Math.max(i, 1); k < j && !engaged; k++) {
      const x = moves[k * 4 + 1], y = moves[k * 4 + 2], z = moves[k * 4 + 3];
      const px = moves[(k - 1) * 4 + 1], py = moves[(k - 1) * 4 + 2], pz = moves[(k - 1) * 4 + 3];
      const L = Math.hypot(x - px, y - py, z - pz); len += L;
      const steps = Math.max(1, Math.ceil(L / Math.max(remain.grid.res, R * 0.25)));
      for (let s = 0; s <= steps && !engaged; s++) {
        const u = s / steps;
        engaged = engages(px + (x - px) * u, py + (y - py) * u, pz + (z - pz) * u, tool);
      }
    }
    if (!engaged) { for (let k = i; k < j; k++) keep[k] = 0; saved += len; removedRuns++; }
    i = j;
  }
  if (!removedRuns) return { moves, saved: 0, removedRuns: 0 };
  // rebuild, collapsing each block of consecutive rapids into: up, across, down
  const out = [];
  let rap = [];
  const flush = () => {
    if (!rap.length) return;
    if (rap.length <= 2) { for (const r of rap) out.push(r); rap = []; return; }
    const first = rap[0], last = rap[rap.length - 1];
    const top = Math.max(...rap.map(r => r[3]));
    out.push([0, first[1], first[2], top]);
    if (first[1] !== last[1] || first[2] !== last[2]) out.push([0, last[1], last[2], top]);
    if (last[3] !== top) out.push(last);
    rap = [];
  };
  for (let k = 0; k < n; k++) {
    if (!keep[k]) continue;
    const m = [moves[k * 4], moves[k * 4 + 1], moves[k * 4 + 2], moves[k * 4 + 3]];
    if (m[0] === 0) rap.push(m); else { flush(); out.push(m); }
  }
  flush();
  const a = new Float32Array(out.length * 4);
  out.forEach((m, k) => a.set(m, k * 4));
  return { moves: a, saved, removedRuns };
}

// Record of the material still standing, for entry heights while linking: the rest-stock grid when this op runs
// after the earlier ones, otherwise a coarse full-stock block. link() stamps this op's own cuts into it.
function makeTrack(stock, useRemain) {
  if (useRemain) return cloneGrid((remain.wide || remain).grid);
  const margin = 6;
  const w = stock.xmax - stock.xmin + 2 * margin, h = stock.ymax - stock.ymin + 2 * margin;
  const res = Math.max(0.5, Math.sqrt(w * h / 1e6));
  const g = { nx: Math.ceil(w / res) + 1, ny: Math.ceil(h / res) + 1, x0: stock.xmin - margin, y0: stock.ymin - margin, res, data: null };
  g.data = new Float32Array(g.nx * g.ny);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const x = g.x0 + i * res, y = g.y0 + j * res;
    g.data[j * g.nx + i] = (x >= stock.xmin && x <= stock.xmax && y >= stock.ymin && y <= stock.ymax) ? stock.zmax : NEG;
  }
  return g;
}

// Any cutting point that would pass over a clamp is lifted above it (the tool hops over).
function hopFixtures(passes, fixtures, pad, warn) {
  let hopped = 0;
  const out = passes.map(p => {
    const pts = [];
    const src = p.closed ? [...p.pts, p.pts[0]] : p.pts;
    for (let i = 0; i < src.length; i++) {
      if (i) {
        const a = src[i - 1], b = src[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const n = Math.max(1, Math.ceil(L / 1));
        for (let s = 1; s < n; s++) { const u = s / n; pts.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]); }
      }
      pts.push(src[i].slice());
    }
    let any = false;
    for (const q of pts) { const t = fixtureTopAt(fixtures, q[0], q[1], pad); if (t > q[2]) { q[2] = t + 1; any = true; } }
    if (any) hopped++;
    return any ? { ...p, pts, closed: false } : p;
  });
  if (hopped) warn.push(`${hopped} pass(es) lifted over clamps / keep-out zones`);
  return out;
}
function fixtureTopAt(fixtures, x, y, pad) {
  let t = -Infinity;
  for (const f of fixtures) if (x > f.xmin - pad && x < f.xmax + pad && y > f.ymin - pad && y < f.ymax + pad) t = Math.max(t, f.ztop);
  return t;
}

// total rapid/link travel between consecutive passes, for "travel optimised" stats
function linkTravel(passes) {
  let d = 0;
  for (let i = 1; i < passes.length; i++) {
    const a = passes[i - 1], b = passes[i];
    const e = a.closed ? a.pts[0] : a.pts[a.pts.length - 1];
    d += Math.hypot(b.pts[0][0] - e[0], b.pts[0][1] - e[1]);
  }
  return d;
}

// ---------------------------------------------------------------- pattern / mirror
const pnum = v => (v === '' || v === null || v === undefined || Number.isNaN(Number(v))) ? null : Number(v);
// Returns null (no pattern) or a list of { f, inv, mirror, id } copy transforms (the original is the identity).
function patternSpec(p, stock) {
  const type = p.patternType;
  if (!type || type === 'none') return null;
  const cxD = (stock.xmin + stock.xmax) / 2, cyD = (stock.ymin + stock.ymax) / 2;
  const cx = pnum(p.patternCX) ?? cxD, cy = pnum(p.patternCY) ?? cyD;
  const T = [];
  if (type === 'grid') {
    const nx = Math.max(1, Math.round(pnum(p.patternCountX) ?? 1)), ny = Math.max(1, Math.round(pnum(p.patternCountY) ?? 1));
    const dx = pnum(p.patternDX) ?? 0, dy = pnum(p.patternDY) ?? 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const ox = i * dx, oy = j * dy;
      T.push({ f: (x, y) => [x + ox, y + oy], inv: (x, y) => [x - ox, y - oy], mirror: false, id: !ox && !oy });
    }
  } else if (type === 'circular') {
    const n = Math.max(1, Math.round(pnum(p.patternCount) ?? 1));
    const ang = pnum(p.patternAngle) ?? 360;
    for (let i = 0; i < n; i++) {
      const a = (Math.abs(ang - 360) < 1e-9 ? i * 360 / n : (n > 1 ? i * ang / (n - 1) : 0)) * Math.PI / 180;
      const c = Math.cos(a), s = Math.sin(a);
      T.push({ f: (x, y) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c],
        inv: (x, y) => [cx + (x - cx) * c + (y - cy) * s, cy - (x - cx) * s + (y - cy) * c], mirror: false, id: i === 0 });
    }
  } else if (type === 'mirror') {
    const fx = String(p.mirrorAxis || 'X').toUpperCase() !== 'Y';
    const m = fx ? (x, y) => [2 * cx - x, y] : (x, y) => [x, 2 * cy - y];
    if (p.mirrorKeepOriginal !== false) T.push({ f: (x, y) => [x, y], inv: (x, y) => [x, y], mirror: false, id: true });
    T.push({ f: m, inv: m, mirror: true, turn: fx ? -1 : 1, id: false });
  } else return null;
  return T;
}

// Max of every copy's transformed collision grid (and an optional fixed grid), on a grid covering all copies.
function patternGrid(cl, T, fixed) {
  const xs = [], ys = [];
  for (const t of T) for (const [x, y] of [[cl.x0, cl.y0], [cl.x0 + (cl.nx - 1) * cl.res, cl.y0], [cl.x0, cl.y0 + (cl.ny - 1) * cl.res], [cl.x0 + (cl.nx - 1) * cl.res, cl.y0 + (cl.ny - 1) * cl.res]]) {
    const q = t.f(x, y); xs.push(q[0]); ys.push(q[1]);
  }
  const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
  let res = cl.res;
  while ((w / res + 1) * (h / res + 1) * T.length > 8e6) res *= 1.2;
  const g = { nx: Math.ceil(w / res) + 1, ny: Math.ceil(h / res) + 1, x0, y0, res, data: null };
  g.data = new Float32Array(g.nx * g.ny).fill(NEG);
  const xe = cl.x0 + (cl.nx - 1) * cl.res, ye = cl.y0 + (cl.ny - 1) * cl.res;
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const x = x0 + i * res, y = y0 + j * res;
    let v = NEG;
    for (const t of T) {
      const [u, w2] = t.inv(x, y);
      if (u < cl.x0 || w2 < cl.y0 || u > xe || w2 > ye) continue;
      const s = sample(cl, u, w2); if (s > v) v = s;
    }
    if (fixed) { const s = sample(fixed, x, y); if (s > v) v = s; }
    g.data[j * g.nx + i] = v;
  }
  return g;
}

// A round hole is never flipped in a mirrored copy: a flipped helix turns the other way, which cuts conventional instead
// of climb and gives a thread of the other hand. Its path goes to the mirrored centre instead, turned half way round
// for a left/right mirror (turn = -1) so the way in from outside a boss stays on the mirrored side.
function moveHole(t, [hx, hy], x, y, turn = 1) {
  const [cx, cy] = t.f(hx, hy);
  return [cx + turn * (x - hx), cy + turn * (y - hy)];
}

function applyPattern(out, T, ctx) {
  const { stock, warn, safeZ, fixed } = ctx;
  let outside = false;
  const chk = (x, y) => { if (x < stock.xmin - 0.01 || x > stock.xmax + 0.01 || y < stock.ymin - 0.01 || y > stock.ymax + 0.01) outside = true; };
  let res;
  if (out.moves) {
    const moves = [], holes = [];
    for (const t of T) {
      if (moves.length && moves[moves.length - 1].z < safeZ - 1e-9) { const l = moves[moves.length - 1]; moves.push({ t: 0, x: l.px ?? l.x, y: l.py ?? l.y, z: safeZ }); }
      for (const m of out.moves) {
        const n = { ...m };
        if (m.t !== 4) { [n.x, n.y] = t.mirror && m.hole ? moveHole(t, m.hole, m.x, m.y, t.turn) : t.f(m.x, m.y); if (!t.id && m.t !== 0) chk(n.x, n.y); }
        if (m.px !== undefined) [n.px, n.py] = t.f(m.px, m.py);
        moves.push(n);
      }
      for (const h of out.cycle?.holes || []) { const [x, y] = t.f(h.x, h.y); holes.push({ ...h, x, y }); }
    }
    res = { ...out, moves };
    if (out.cycle) res.cycle = { ...out.cycle, holes };
  } else {
    const passes = [];
    for (const t of T) for (const p of out.passes) {
      if (!p.pts || p.pts.length < 2) continue;
      if (t.id) { passes.push(p); continue; }
      // a mirror flips left/right, reversing the travel flips it back: climb / material / openSide hints stay valid
      const whole = t.mirror && p.hole; // rings of a round hole: moved as they are, so the entry helix still meets them
      let pts = p.pts.map(q => { const [x, y] = whole ? moveHole(t, p.hole, q[0], q[1]) : t.f(q[0], q[1]); chk(x, y); return [x, y, q[2]]; });
      if (t.mirror && !whole) pts.reverse();
      const n = { ...p, pts };
      if (p.helix) { const [cx, cy] = t.f(p.helix.cx, p.helix.cy); n.helix = { ...p.helix, cx, cy }; }
      passes.push(n);
    }
    res = { ...out, passes };
    if (out.cl) res.cl = patternGrid(out.cl, T, fixed);
  }
  if (outside) warn.push('Pattern copies go outside the stock');
  return res;
}

// ---------------------------------------------------------------- minimum stickout
// Longest tool stickout the finished moves need so the holder face clears any material (part or remaining stock).
function stickoutCheck(packed, tool, grids, warn, spindle) {
  const geom = holderGeom(tool, spindle);
  const gs = grids.filter(Boolean);
  const n = packed.length / 4;
  const Rs = geom.shankD / 2, step = 0.5;
  const ringsS = [];
  const mk = (R, arr, rad) => { arr.push([0, 0]); for (const f of rad) for (let k = 0; k < 12; k++) { const a = k / 12 * 2 * Math.PI; arr.push([R * f * Math.cos(a), R * f * Math.sin(a)]); } };
  mk(Rs, ringsS, [0.5, 1]);
  // collet nut, then the wider spindle above it: more rings on wide steps, so nothing slips between the samples
  const steps = geom.steps.map(s => { const ring = [], n = Math.max(3, Math.ceil(s.r / 6)); mk(s.r, ring, Array.from({ length: n }, (_, i) => (i + 1) / n)); return { z: s.z, ring }; });
  let tallest = NEG; for (const g of gs) for (let i = 0; i < g.data.length; i++) if (g.data[i] > tallest) tallest = g.data[i];
  const matMax = (x, y, ring) => {
    let m = NEG;
    for (const g of gs) for (const [dx, dy] of ring) {
      const i = Math.round((x + dx - g.x0) / g.res), j = Math.round((y + dy - g.y0) / g.res);
      if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) continue;
      const v = g.data[j * g.nx + i]; if (v > m) m = v;
    }
    return m;
  };
  let needed = 0, fluteNeeded = 0;
  const checkShank = geom.shankD > tool.diameter + 0.01;
  const seen = new Map();
  const test = (x, y, z) => {
    const key = Math.round(x / step) * 100003 + Math.round(y / step);
    const prev = seen.get(key);
    if (prev !== undefined && z >= prev - 0.01) return;
    seen.set(key, z);
    for (const s of steps) {
      if (s.z && tallest - z + 1 - s.z <= needed) continue; // too high up to matter here
      const h = matMax(x, y, s.ring);
      if (h > NEG) needed = Math.max(needed, h - z + 1 - s.z);
    }
    if (checkShank) { const hs = matMax(x, y, ringsS); if (hs > NEG) fluteNeeded = Math.max(fluteNeeded, hs - z); }
  };
  if (gs.length) {
    const stride = n > 200000 ? Math.ceil(n / 200000) : 1;
    let px = null, py, pz;
    for (let i = 0; i < n; i++) {
      const t = packed[i * 4];
      if (t === 4) continue;
      const x = packed[i * 4 + 1], y = packed[i * 4 + 2], z = packed[i * 4 + 3];
      if (px !== null && t !== 0 && (stride === 1 || i % stride === 0)) {
        const L = Math.hypot(x - px, y - py, z - pz), m = Math.max(1, Math.ceil(L / step));
        for (let s = 0; s <= m; s++) { const u = s / m; test(px + (x - px) * u, py + (y - py) * u, pz + (z - pz) * u); }
      }
      px = x; py = y; pz = z;
    }
  }
  needed = Math.round(needed * 100) / 100;
  if (needed > geom.stickout + 0.01) warn.push(`Holder would hit the part or stock — needs at least ${needed.toFixed(1)} mm stickout (tool has ${geom.stickout.toFixed(1)} mm)`);
  if (checkShank && fluteNeeded > geom.fluteLength + 0.01) warn.push(`Tool shank would rub the part above the flutes — needs at least ${fluteNeeded.toFixed(1)} mm flute length (tool has ${geom.fluteLength.toFixed(1)} mm)`);
  return needed;
}

// mm² below the top of the part and inside its outline, not counting round holes: is there anything to clear besides the outside?
function insideArea(holes) {
  const b = model.bounds, shadow = outersOnly(sliceAbove(model.tris, b.zmin + 1e-3)); if (!shadow.length) return 0;
  const top = sliceAbove(model.tris, b.zmax - 0.05), disks = holes.map(h => diskPath(h.x, h.y, h.diameter / 2 + 0.15, 0.02));
  const low = boolOp('diff', shadow, [...top, ...disks]); return low.length ? Math.round(areaMM2(offsetRaw(low, -0.3, 0.02))) : 0;
}

function generate(msg) {
  if (!model) throw new Error('No part loaded');
  const t0 = performance.now();
  const { op, tool, machine, stock, fixtures } = msg;
  const { q, warn } = resolveParams(op.type, op.params || {}, tool, machine || {});
  const margin = tool.diameter / 2 + 3;
  const mapped = op.params?.patternType && op.params.patternType !== 'none' ? stock : mapArea(op.type, q, tool, stock, model.bounds);
  const res = autoRes(op.type, tool, q, mapped, margin);
  const H = heightmap(mapped, margin, res);
  const clear = Number(machine?.fixtureClearance) || 3;
  const Hfix = withFixtures(H, fixtures, clear);
  const topRef = Math.max(stock.zmax, ...(fixtures || []).map(f => f.ztop));
  // rapids stay inside the machine's Z travel: clearance and retract heights are measured from the top of the stock and
  // clamps, so a large one (often meant as an absolute Z) would lift the tool out of reach
  const room = Number.isFinite(machine?.travelTop) ? Math.max(1, machine.travelTop - topRef) : Infinity;
  if (q.clearance > room) { warn.push(`Clearance height ${+q.clearance} → ${+room.toFixed(1)} mm above the stock and clamps (top of the machine’s Z travel)`); q.clearance = room; }
  if (q.retract > q.clearance) q.retract = q.clearance;
  const useRemain = msg.useRemain && remain;
  const ctx = { H, Hfix: fixtures?.length ? Hfix : null, tool, q, stock, part: model.bounds, tris: model.tris, warn, holes: null, findHoles: () => recognisedHoles(H), fixtures: fixtures || [], fixtureGap: clear, walls: model.shapes ? model.shapes.walls : null, remain: useRemain ? remain.grid : null, left: msg.seeStock && remain ? remain.grid : null };
  if (q.restOnly && !useRemain) warn.push('Rest machining needs the operations before this one — generate all to apply it');
  let out = runStrategy(op.type, ctx);
  const pat = patternSpec(op.params || {}, stock);
  if (pat) out = applyPattern(out, pat, { stock, warn, safeZ: topRef + q.clearance, fixed: fixtures?.length ? Hfix : null });
  let moves, travelSaved = 0;
  if (out.moves) moves = out.moves;
  else {
    let passes = out.passes.filter(p => p.pts && p.pts.length >= 2);
    if (fixtures?.length) passes = hopFixtures(passes, fixtures, tool.diameter / 2 + clear, warn);
    const before = linkTravel(passes);
    if (out.ordered === 'nn') passes = orderPasses(passes, [stock.xmin, stock.ymin]);
    else if (out.ordered === 'level') passes = orderLevels(passes, [stock.xmin, stock.ymin]);
    else if (out.ordered === 'group') passes = orderGroups(passes, [stock.xmin, stock.ymin], { stock, R: tool.diameter / 2 });
    else if (out.ordered === 'ring') {
      const key = p => `${p.pts[0][2].toFixed(4)}|${p.ring}`;
      const groups = [];
      const map = new Map();
      let lastK = null;
      for (const p of passes) { const k = p.spring && lastK !== null ? lastK : key(p); lastK = k; if (!map.has(k)) { map.set(k, []); groups.push(k); } map.get(k).push(p); }
      let cur = [stock.xmin, stock.ymin]; passes = [];
      for (const k of groups) {
        const o = orderPasses(map.get(k), cur);
        passes.push(...o);
        const last = o[o.length - 1]; cur = last.closed ? last.pts[0] : last.pts[last.pts.length - 1];
      }
    }
    travelSaved = Math.max(0, before - linkTravel(passes));
    moves = link(passes, {
      safeZ: topRef + q.clearance, retractZ: topRef + q.retract, cl: out.cl || (fixtures?.length ? H : null),
      stayDown: out.stayDown || 0, rampAngle: q.rampAngle, feedClear: 1, maxStep: q.stepdown,
      tool, track: makeTrack(stock, useRemain),
    });
    if (fixtures?.length) for (const m of moves) if (m.t === 0) m.z = Math.max(m.z, fixtureTopAt(fixtures, m.x, m.y, tool.diameter / 2 + clear));
  }
  // drilling-type cycles must also clear clamps
  if (out.moves && fixtures?.length) for (const m of moves) if (m.t === 0 && m.z >= stock.zmax + q.retract - 1e-6) m.z = Math.max(m.z, topRef + q.retract);
  const packed = packMoves(moves);
  const stickoutNeeded = stickoutCheck(packed, tool, [H, useRemain ? (remain.wide || remain).grid : null], warn, machine?.spindle);
  return {
    moves: packed, warnings: warn, travelSaved, stickoutNeeded, ...(out.cycle ? { cycle: out.cycle } : {}),
    resolved: { stepover: q.stepover, stepdown: q.stepdown, resolution: res, ...(ctx.tabs ? { tabs: ctx.tabs.length, tabAt: ctx.tabs, tabTop: (q.bottom ?? model.bounds.zmin) + (Number(q.tabHeight) || 0) } : {}), clearanceZ: topRef + q.clearance, retractZ: topRef + q.retract },
    ms: Math.round(performance.now() - t0),
  };
}

self.onmessage = (e) => {
  const msg = e.data;
  try {
    if (msg.cmd === 'setModel') {
      model = { tris: msg.tris, bounds: msg.bounds, shapes: msg.faceId ? exactShapes(msg.tris, msg.faceId) : null };
      if (model.shapes) model.shapes.walls = model.shapes.cylinders.filter(c => c.wall);
      hmCache.clear();
      self.postMessage({ id: msg.id, ok: true });
    } else if (msg.cmd === 'analyze') {
      if (!model) throw new Error('No part loaded');
      const res = Math.max(0.1, Math.sqrt((msg.stock.xmax - msg.stock.xmin) * (msg.stock.ymax - msg.stock.ymin) / 400000));
      const h = heightmap(msg.stock, 2, res);
      const summary = partSummary(h, model.bounds, msg.stock);
      // exact sizes from the mesh; holes drilled to a tap-drill size are marked with their thread
      summary.holes = recognisedHoles(h).slice(0, 60).map(h => { const t = threadForHole(h.diameter); return t ? { ...h, tapDrillFor: `${t.name}×${t.pitch}` } : h; });
      summary.insideArea = insideArea(summary.holes);
      if (model.shapes) {
        summary.exactFromCAD = true;
        const r = [...new Set(insideCorners(model.shapes).map(c => c.r))].sort((a, b) => a - b); if (r.length) summary.insideCornerRadii = r.slice(0, 8);
        const across = model.shapes.cylinders.filter(c => c.hollow && c.sweep > 300 && Math.abs(c.axis[2]) < 0.01); if (across.length) summary.holesFromTheSide = across.slice(0, 20).map(c => ({ diameter: Math.round(c.r * 2000) / 1000, axis: Math.abs(c.axis[0]) > 0.99 ? 'X' : Math.abs(c.axis[1]) > 0.99 ? 'Y' : 'angled' }));
      }
      self.postMessage({ id: msg.id, ok: true, summary });
    } else if (msg.cmd === 'check') { // can it be made with these tools, and from which sides
      const { stock, tools, limits, spindle } = msg, b = model.bounds;
      const h = heightmap(stock, 6, Math.max(0.12, Math.sqrt((b.xmax - b.xmin + 12) * (b.ymax - b.ymin + 12) / 250000)));
      const holes = recognisedHoles(h).map(x => { const t = threadForHole(x.diameter); return t ? { ...x, tapDrillFor: `${t.name}×${t.pitch}` } : x; });
      // how far a tool must stick out for each hole: from its bottom to the highest thing the holder passes on the way down
      for (const x of holes) { let top = x.top; for (let a = 0; a < 48; a++) for (const r of [6, 12, 18]) top = Math.max(top, sample(h, x.x + r * Math.cos(a * Math.PI / 24), x.y + r * Math.sin(a * Math.PI / 24))); x.needs = Math.round((top - x.bottom) * 10) / 10; }
      const opts = { holes, spindle, maxDiameter: limits?.maxToolDiameter || Infinity };
      const reach = reachable(h, tools, b, opts);
      const floors = flatLevels(h).filter(f => f.z > b.zmin + 0.01 && f.z < b.zmin + 3 && f.z < b.zmax - 0.5).map(f => ({ z: f.z, thickness: f.z - b.zmin }));
      self.postMessage({ id: msg.id, ok: true, holes, reach, floors, chain: endMillChain(reach, tools), corners: model.shapes ? insideCorners(model.shapes) : [],
        sides: pickSides(sideCover(model.tris, b, { stockBottom: b.zmin - stock.zmin }), 0), exact: !!model.shapes });
    } else if (msg.cmd === 'generate') {
      const r = generate(msg);
      self.postMessage({ id: msg.id, ok: true, ...r }, [r.moves.buffer]);
    } else if (msg.cmd === 'stockHeights') { // how high the stock still stands at these points
      const g = remain?.grid; self.postMessage({ id: msg.id, ok: true, z: msg.points.map(([x, y]) => { const i = g ? Math.round((x - g.x0) / g.res) : -1, j = g ? Math.round((y - g.y0) / g.res) : -1; return !g || i < 0 || j < 0 || i >= g.nx || j >= g.ny ? null : g.data[j * g.nx + i]; }) });
    } else if (msg.cmd === 'stockReset') {
      // { stock, carryKey, carry }: carry (see carried() in app.js) is only needed when the answer says need
      const c = carriedFor(msg); remain = null;
      if (c === undefined) return self.postMessage({ id: msg.id, ok: true, need: true });
      stockReset(msg.stock, c);
      self.postMessage({ id: msg.id, ok: true });
    } else if (msg.cmd === 'pieceBox') { // the box around what earlier setups left
      const core = new StockCore(msg.stock, 900000);
      self.postMessage({ id: msg.id, ok: true, box: pieceBox(core, carryStart(core, msg.carry, 900000)) });
    } else if (msg.cmd === 'leftToCut') { // what earlier setups left for this side
      if (!model) throw new Error('No part loaded');
      const c = carriedFor(msg), b = model.bounds, s = msg.stock;
      if (c === undefined) return self.postMessage({ id: msg.id, ok: true, need: true });
      const H = heightmap(b, 6, Math.max(0.12, Math.sqrt((b.xmax - b.xmin + 12) * (b.ymax - b.ymin + 12) / 250000)));
      const at = c ? (x, y) => carriedAt(c, x, y) : (x, y) => x < s.xmin || x > s.xmax || y < s.ymin || y > s.ymax ? null : { top: s.zmax, floor: s.zmin };
      self.postMessage({ id: msg.id, ok: true, left: leftToCut({ H, b, holes: recognisedHoles(H), at }) });
    } else if (msg.cmd === 'stockApply') {
      // optionally trim air cuts against the remaining stock, then remove this op's material
      let moves = msg.moves, saved = 0, removedRuns = 0;
      if (msg.trim && remain) ({ moves, saved, removedRuns } = trimAir(moves, msg.tool));
      // ramp instead of dropping straight down into what is really still there (after trimming: that makes new entries)
      let ramped = 0, skipped = 0;
      if (msg.ramp > 0 && remain) {
        const list = [];
        for (let i = 0; i < moves.length; i += 4) list.push({ t: moves[i], x: moves[i + 1], y: moves[i + 2], z: moves[i + 3] });
        const r = rampDescents(list, { tool: msg.tool, grid: cloneGrid((remain.wide || remain).grid), angle: msg.ramp });
        ramped = r.added; skipped = r.skipped;
        if (ramped || skipped) moves = packMoves(r.moves);
      }
      // how hard the cutter works, and a lower feed where that is too much
      let caps = null, load = null, trace = null;
      if (msg.load && remain && moves.length) {
        const list = [];
        for (let i = 0; i < moves.length; i += 4) list.push({ t: moves[i], x: moves[i + 1], y: moves[i + 2], z: moves[i + 3] });
        const r = cutterLoad(list, { tool: msg.tool, grid: cloneGrid(remain.grid), ...msg.load });
        load = r.stats; trace = Float32Array.from(r.trace);
        if (r.caps.some(c => c > 0)) { moves = packMoves(r.moves); caps = Float32Array.from(r.caps); }
      }
      // dry: only try it out (which way of cutting this area is faster?). The stock stays, and the answer says how much would come off over the part (what goes beside it does not matter)
      let removed = 0;
      if (remain && msg.dry) { const was = remain.grid.data; remain.grid.data = was.slice(); stampGrid(moves, msg.tool, remain.grid, remain.under); const now = remain.grid.data; const g = remain.grid, b = model.bounds; for (let j = 0; j < g.ny; j++) { const y = g.y0 + j * g.res; if (y < b.ymin || y > b.ymax) continue; for (let i = 0; i < g.nx; i++) { const x = g.x0 + i * g.res, k = j * g.nx + i; if (x >= b.xmin && x <= b.xmax && was[k] > NEG) removed += was[k] - Math.max(now[k], remain.stock.zmin); } } removed *= remain.grid.res ** 2; remain.grid.data = was; }
      else if (remain) stampMoves(moves, msg.tool);
      const copy = new Float32Array(moves);
      self.postMessage({ id: msg.id, ok: true, moves: copy, saved, removedRuns, ramped, skipped, caps, load, trace, removed }, [copy.buffer]);
    }
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: String(err && err.stack || err) });
  }
};
