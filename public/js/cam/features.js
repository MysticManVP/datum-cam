// Automatic feature recognition on the part heightmap: holes, flat levels, pockets.
import { NEG, contours, slopeDeg, label, area } from './field.js';
import { sliceAbove, toMM } from './slice.js';

// Least-squares circle through points (Kasa fit): { cx, cy, r, err } with err the largest distance off the circle.
export function fitCircle(pts) {
  const n = pts.length;
  if (n < 6) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= n; my /= n;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of pts) {
    const u = x - mx, v = y - my;
    suu += u * u; svv += v * v; suv += u * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-12) return null;
  const a = 0.5 * (suuu + suvv), b = 0.5 * (svvv + svuu);
  const uc = (a * svv - b * suv) / det, vc = (b * suu - a * suv) / det;
  const cx = mx + uc, cy = my + vc, r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
  let err = 0;
  for (const [x, y] of pts) err = Math.max(err, Math.abs(Math.hypot(x - cx, y - cy) - r));
  return { cx, cy, r, err };
}

// The heightmap reads holes about one grid cell small (it pads walls so none are missed). When the mesh is
// available, measure each hole on an exact slice just below its rim instead.
export function refineHoles(holes, tris) {
  if (!tris || !holes.length) return holes;
  return holes.map(h => {
    try {
      const z = h.top - Math.min(0.3, Math.max(0.02, (h.top - h.bottom) / 3));
      const r0 = h.diameter / 2;
      // slice points around the detected hole, from whichever loop they are on (meshes with T-junctions
      // can join a hole's outline to a neighbour's through a zero-width spike)
      const near = [];
      for (const loop of sliceAbove(tris, z).map(toMM)) for (const p of loop) {
        const d = Math.hypot(p[0] - h.x, p[1] - h.y);
        if (d > r0 * 0.7 && d < r0 * 1.3 + 0.2) near.push(p);
      }
      let c = fitCircle(near);
      if (c && c.err > Math.max(0.02, c.r * 0.02)) c = fitCircle(near.filter(([x, y]) => Math.abs(Math.hypot(x - c.cx, y - c.cy) - c.r) < Math.max(0.05, c.r * 0.05)));
      if (!c || c.err > Math.max(0.02, c.r * 0.02)) return h;
      if (Math.hypot(c.cx - h.x, c.cy - h.y) > Math.max(0.3, r0 * 0.2) || Math.abs(c.r - r0) > Math.max(0.2, r0 * 0.15)) return h;
      // the points must go all the way round (not one side of a bigger shape)
      const seen = new Set(near.filter(([x, y]) => Math.abs(Math.hypot(x - c.cx, y - c.cy) - c.r) < 0.05)
        .map(([x, y]) => Math.floor((Math.atan2(y - c.cy, x - c.cx) + Math.PI) / (2 * Math.PI) * 24) % 24));
      if (seen.size < 22) return h;
      return { ...h, x: +c.cx.toFixed(4), y: +c.cy.toFixed(4), diameter: +(2 * c.r).toFixed(4) };
    } catch { return h; }
  });
}

export function flatLevels(h, minAreaMM2 = 4) {
  const slope = slopeDeg(h);
  const bins = new Map();
  for (let k = 0; k < h.data.length; k++) {
    const z = h.data[k];
    if (z <= NEG || slope[k] > 0.8) continue;
    const key = Math.round(z * 50) / 50;
    bins.set(key, (bins.get(key) || 0) + 1);
  }
  const cell = h.res * h.res;
  const levels = [...bins.entries()].filter(([, c]) => c * cell >= minAreaMM2).map(([z, c]) => ({ z, area: c * cell }))
    .sort((a, b) => b.z - a.z);
  const merged = [];
  for (const l of levels) {
    const m = merged.find(q => Math.abs(q.z - l.z) <= 0.04);
    if (m) { if (l.area > m.area) m.z = l.z; m.area += l.area; } else merged.push({ ...l });
  }
  return merged.sort((a, b) => b.z - a.z);
}

export function detectHoles(h, partBounds) {
  const levels = flatLevels(h).map(l => l.z).filter(z => z > partBounds.zmin + 0.05);
  if (!levels.length) levels.push(partBounds.zmax);
  const field = new Float32Array(h.data.length);
  for (let k = 0; k < field.length; k++) field[k] = h.data[k] <= NEG ? partBounds.zmin - 1000 : h.data[k];
  const holes = [];
  for (const lv of levels) {
    for (const c of contours(field, h, lv - 0.02)) {
      if (!c.closed || c.pts.length < 12) continue;
      let cx = 0, cy = 0;
      for (const p of c.pts) { cx += p[0]; cy += p[1]; }
      cx /= c.pts.length; cy /= c.pts.length;
      const rs = c.pts.map(p => Math.hypot(p[0] - cx, p[1] - cy));
      const r = rs.reduce((a, b) => a + b, 0) / rs.length;
      const sd = Math.sqrt(rs.reduce((a, b) => a + (b - r) * (b - r), 0) / rs.length);
      if (r < 0.4 || r > 60 || sd / r > 0.06 + h.res / r * 0.5) continue;
      // inside must be lower than the rim (a hole, not a boss)
      const i = Math.round((cx - h.x0) / h.res), j = Math.round((cy - h.y0) / h.res);
      if (i < 0 || j < 0 || i >= h.nx || j >= h.ny) continue;
      const zc = h.data[j * h.nx + i];
      if (zc > lv - 0.05) continue;
      // bottom: the floor just inside the rim (an annulus), so a counterbore's step is its
      // floor — not the bottom of the smaller hole below it
      const ring = [];
      let negs = 0;
      const n = Math.ceil(r / h.res);
      for (let dj = -n; dj <= n; dj++) for (let di = -n; di <= n; di++) {
        const d = Math.hypot(di, dj) * h.res;
        if (d < r * 0.72 || d > Math.max(r * 0.92, r - 2 * h.res)) continue;
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= h.nx || jj >= h.ny) continue;
        const z = h.data[jj * h.nx + ii];
        if (z <= NEG) negs++; else ring.push(z);
      }
      let zb, through = false;
      if (!ring.length || negs > ring.length) { zb = partBounds.zmin; through = true; }
      else { ring.sort((a, b) => a - b); zb = ring[Math.floor(ring.length / 2)]; }
      // a rim loop with no floor below it (e.g. a boss edge around a real hole) is not a hole
      if (lv - zb < 0.05) continue;
      const dia = Math.round(r * 2 * 100) / 100;
      const dup = holes.find(o => Math.hypot(o.x - cx, o.y - cy) < 0.3 && Math.abs(o.diameter - dia) < 0.3);
      if (dup) { if (lv > dup.top) dup.top = lv; continue; }
      holes.push({ x: +cx.toFixed(3), y: +cy.toFixed(3), diameter: dia, top: +lv.toFixed(3), bottom: +zb.toFixed(3), depth: +(lv - zb).toFixed(3), through });
    }
  }
  return holes.sort((a, b) => a.diameter - b.diameter || a.x - b.x);
}

// Enclosed pockets at each flat level (regions below a rim, not open to the outside).
export function detectPockets(h, partBounds) {
  const out = [];
  const levels = flatLevels(h).filter(l => l.z < partBounds.zmax - 0.05);
  const { nx, ny } = h;
  for (const l of levels) {
    const free = new Uint8Array(nx * ny);
    for (let k = 0; k < free.length; k++) free[k] = h.data[k] <= l.z + 0.02 ? 1 : 0;
    const { labels, count } = label(free, nx, ny);
    const touches = new Uint8Array(count);
    const sizes = new Int32Array(count);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const lb = labels[j * nx + i];
      if (lb < 0) continue;
      sizes[lb]++;
      if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1 || h.data[j * nx + i] <= NEG) touches[lb] = 1;
    }
    for (let c = 0; c < count; c++) {
      if (touches[c]) continue;
      const a = sizes[c] * h.res * h.res;
      if (a < 2) continue;
      out.push({ floor: l.z, area: +a.toFixed(1), depth: +(partBounds.zmax - l.z).toFixed(3) });
    }
  }
  return out;
}

export function partSummary(h, partBounds, stock) {
  const holes = detectHoles(h, partBounds);
  const flats = flatLevels(h, 9).slice(0, 12).map(f => ({ z: +f.z.toFixed(3), area: +f.area.toFixed(0) }));
  const pockets = detectPockets(h, partBounds).slice(0, 30);
  const slope = slopeDeg(h);
  let steep = 0, valid = 0, partVol = 0;
  const cell = h.res * h.res;
  for (let k = 0; k < h.data.length; k++) {
    const z = h.data[k];
    if (z <= NEG) continue;
    valid++;
    if (slope[k] > 45) steep++;
    partVol += (z - partBounds.zmin) * cell;
  }
  const stockVol = (stock.xmax - stock.xmin) * (stock.ymax - stock.ymin) * (stock.zmax - stock.zmin);
  // curvy-surface hint: share of area that is neither flat nor vertical
  let freeform = 0;
  for (let k = 0; k < h.data.length; k++) if (h.data[k] > NEG && slope[k] > 2 && slope[k] < 70) freeform++;
  return {
    partSize: { x: +(partBounds.xmax - partBounds.xmin).toFixed(2), y: +(partBounds.ymax - partBounds.ymin).toFixed(2), z: +(partBounds.zmax - partBounds.zmin).toFixed(2) },
    stockSize: { x: +(stock.xmax - stock.xmin).toFixed(2), y: +(stock.ymax - stock.ymin).toFixed(2), z: +(stock.zmax - stock.zmin).toFixed(2) },
    partTopZ: +partBounds.zmax.toFixed(3), partBottomZ: +partBounds.zmin.toFixed(3), stockTopZ: +stock.zmax.toFixed(3), stockBottomZ: +stock.zmin.toFixed(3),
    approxRemovalVolume_mm3: Math.round(Math.max(0, stockVol - partVol)),
    steepAreaPercent: valid ? Math.round(100 * steep / valid) : 0,
    freeformAreaPercent: valid ? Math.round(100 * freeform / valid) : 0,
    flatLevels: flats, holes: holes.slice(0, 60), enclosedPockets: pockets,
  };
}

export { area };
