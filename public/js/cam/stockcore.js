// Stock heightfield for the material-removal simulation: the maths only, no Three.js and no DOM, so it runs in the
// simulation worker (simworker.js) and in Node tests. The 3D side is in sim.js (StockView).
import { toolProfile } from './field.js';

export const CHUNK = 128;  // display mesh: cells per chunk side
export const EDGE = 16;    // display mesh: flat neighbours share a border point every this many cells
const TILE = 64;           // checkpoints: cells per tile side
const TS = 6;              // log2(TILE)

export class StockCore {
  constructor(stock, maxCells = 2000000) {
    this.stock = stock;
    const w = stock.xmax - stock.xmin, h = stock.ymax - stock.ymin;
    this.res = Math.max(0.04, Math.sqrt(w * h / maxCells));
    this.nx = Math.max(2, Math.round(w / this.res) + 1);
    this.ny = Math.max(2, Math.round(h / this.res) + 1);
    this.rx = w / (this.nx - 1); this.ry = h / (this.ny - 1);
    const n = this.nx * this.ny;
    this.h = new Float32Array(n).fill(stock.zmax);
    this.dx = new Float32Array(n); this.dy = new Float32Array(n);   // sub-cell wall offsets (mm)
    this.wnx = new Float32Array(n); this.wny = new Float32Array(n); // exact wall direction (unit XY, into the cut) for shading
    this.deep = new Uint8Array(n);                                  // floor cell already seen well inside a cutter: no wall offset
    this.owner = new Int16Array(n).fill(-1);                        // which timeline entry last cut each cell
    this.cur = -1;
    // display chunks and checkpoint tiles that changed
    this.cx = Math.ceil((this.nx - 1) / CHUNK); this.cy = Math.ceil((this.ny - 1) / CHUNK);
    this.dirty = new Uint8Array(this.cx * this.cy).fill(1);
    this.tx = Math.ceil(this.nx / TILE); this.ty = Math.ceil(this.ny / TILE);
    this.saved = new Array(this.tx * this.ty).fill(null); // stored copy the live tile still equals (null: not cut yet)
    this.changed = new Uint8Array(this.tx * this.ty);     // live tile differs from `saved`
    this.work = 0; // cells visited, a machine-independent measure of effort
    this.base = null;  // starting heights, when the stock is not a full block (see start)
    this.floor = null; // height of the underside, where earlier sides cut up from below
    this.low = null;   // where the walls of those cuts are exactly: { dx, dy, wnx, wny }, like the ones above
    this.under = null; // that underside as a height map of its own, for drawing (stockmesh.js)
  }

  // Start from what earlier setups left (cam/carryover.js), before anything is cut.
  start(top, floor, walls) {
    this.base = top; this.h.set(top);
    this.baseWalls = walls?.top || null;
    if (this.baseWalls) for (const f of ['dx', 'dy', 'wnx', 'wny']) this[f].set(this.baseWalls[f]);
    const { zmin } = this.stock;
    if (!floor.some(f => f > zmin)) return;
    this.floor = floor;
    if (walls?.low) this.low = { ...walls.low, nx: this.nx, ny: this.ny, rx: this.rx, ry: this.ry };
    // a cell cut down to its underside is open right through
    const touch = this._touch;
    this._touch = (c0, c1, j) => {
      const { h } = this;
      for (let k = j * this.nx + c0, e = j * this.nx + c1; k <= e; k++) if (h[k] > zmin && h[k] <= floor[k] + 1e-3) h[k] = zmin;
      touch.call(this, c0, c1, j);
    };
  }

  heightAt(x, y) {
    const i = Math.round((x - this.stock.xmin) / this.rx), j = Math.round((y - this.stock.ymin) / this.ry);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.ny) return -Infinity;
    return this.h[j * this.nx + i];
  }

  setTool(tool) {
    this.tool = tool;
    this.R = tool.diameter / 2;
    this.prof = toolProfile(tool);
    this.flat = !['ball', 'bull', 'chamfer', 'vbit', 'spot', 'drill'].includes(tool.type);
    this.last = null; // where the last cut ended (same tool, nothing else since)
    // lowest cutter height for each band of squared distance from the axis: a quick "can't touch this cell" test
    const n = 1024, R2 = this.R * this.R;
    this.profLow = new Float64Array(n + 2);
    if (!this.flat) for (let q = 0; q <= n; q++) this.profLow[q] = this.prof(Math.min(this.R, Math.sqrt(q * R2 / n)));
    this.profLow[n + 1] = this.profLow[n]; this.profScale = n / R2;
  }

  // single point: a zero-length move
  stamp(x, y, z) { this.segment([x, y, z], [x, y, z]); }

  // Cut along one straight move.
  segment(a, b) {
    const zmax = this.stock.zmax;
    if (a[2] >= zmax && b[2] >= zmax) return;
    if (this.flat) { this._sweep(a[0], a[1], a[2], b[0], b[1], b[2], true); return; }
    // straight up or down: only the lowest point matters (one stamp instead of hundreds)
    if (a[0] === b[0] && a[1] === b[1]) { const z = Math.min(a[2], b[2]); this._sweep(a[0], a[1], z, a[0], a[1], z, false); return; }
    const res = Math.min(this.rx, this.ry);
    const n = Math.max(1, Math.ceil(Math.abs(b[2] - a[2]) / (0.25 * res)));
    if (n === 1) { this._sweep(a[0], a[1], a[2], b[0], b[1], b[2], false); return; }
    let px = a[0], py = a[1], pz = a[2];
    for (let k = 1; k <= n; k++) {
      const t = k / n, qx = a[0] + (b[0] - a[0]) * t, qy = a[1] + (b[1] - a[1]) * t, qz = a[2] + (b[2] - a[2]) * t;
      this._sweep(px, py, pz, qx, qy, qz, false);
      px = qx; py = qy; pz = qz;
    }
  }

  // Every cell under the swept capsule is visited once, row by row (only the part of each row the capsule covers).
  _sweep(ax, ay, az, bx, by, bz, flat) {
    const s = this.stock, R = this.R, prof = this.prof;
    const { nx, ny, h, rx, ry, dx, dy, wnx, wny, owner, deep, cur: me } = this;
    // every corner of a wall triangle (diagonal neighbours too: 1.42 cells) must land on the wall, or thin faces twist.
    // Shaped cutters only reach that far out at tall walls, so scallops keep their shape
    const res = Math.min(rx, ry), far = 1.5 * Math.max(rx, ry), maxOff = flat ? far : res, tall = 4 * far, M = R + far, M2 = M * M, R2 = R * R;
    const Rin = Math.max(0, R - far), Rin2 = Rin * Rin, top = s.zmax - 1e-4;
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by) - M - s.ymin) / ry)), j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by) + M - s.ymin) / ry));
    if (j0 > j1) return;
    const ex = bx - ax, ey = by - ay, ez = bz - az, L2 = ex * ex + ey * ey, point = L2 < 1e-12;
    const zlow = Math.min(az, bz), profR = flat ? 0 : prof(R);
    const level = flat && (point || ez === 0), zlev = point ? zlow : az; // flat tool at one height: most cells are settled at a glance
    const { profLow, profScale } = this;
    // Carrying on from the last cut: cells behind the start are done, and so (level cut) is the floor under the start.
    // (A shaped cutter going down is measured at the nearest point of its path, so its last cut must not have gone down.)
    const last = this.last, on = last !== null && last[0] === ax && last[1] === ay && last[2] === az && last[3];
    const behind = on && !point && !(flat && ez < 0), under = on && level && zlev === az; // (not when it goes on straight down)
    this.last = [bx, by, bz, flat || point || ez >= 0];
    const eps = 1e-6;
    // corners of the band between the two end discs
    const L = Math.sqrt(L2), mx = point ? 0 : -ey / L * M, my = point ? 0 : ex / L * M;
    const qxs = [ax + mx, bx + mx, bx - mx, ax - mx], qys = [ay + my, by + my, by - my, ay - my];
    let work = 0;
    for (let j = j0; j <= j1; j++) {
      const y = s.ymin + j * ry, qy = y - ay, row = j * nx;
      // x range of the capsule on this row
      let lo = Infinity, hi = -Infinity;
      let v = M2 - qy * qy;
      if (v >= 0) { v = Math.sqrt(v); lo = ax - v; hi = ax + v; }
      v = M2 - (y - by) * (y - by);
      if (v >= 0) { v = Math.sqrt(v); if (bx - v < lo) lo = bx - v; if (bx + v > hi) hi = bx + v; }
      if (!point) for (let q = 0; q < 4; q++) {
        const p = (q + 1) & 3, y0 = qys[q], y1 = qys[p];
        if ((y0 > y && y1 > y) || (y0 < y && y1 < y) || y0 === y1) continue;
        const x = qxs[q] + (qxs[p] - qxs[q]) * (y - y0) / (y1 - y0);
        if (x < lo) lo = x; if (x > hi) hi = x;
      }
      if (behind) { // cells with (cell - a) . (b - a) <= 0
        if (ex > eps) lo = Math.max(lo, ax - qy * ey / ex - rx); else if (ex < -eps) hi = Math.min(hi, ax - qy * ey / ex + rx);
        else if (qy * ey < -eps) continue;
      }
      if (lo > hi) continue;
      const i0 = Math.max(0, Math.floor((lo - s.xmin) / rx)), i1 = Math.min(nx - 1, Math.ceil((hi - s.xmin) / rx));
      if (i0 > i1) continue;
      let u0 = nx, u1 = -1; // settled floor under the start
      if (under) { const w2 = Rin2 - qy * qy; if (w2 > 0) { const w = Math.sqrt(w2) - eps; u0 = Math.ceil((ax - w - s.xmin) / rx); u1 = Math.floor((ax + w - s.xmin) / rx); } }
      work += i1 - i0 + 1;
      let c0 = nx, c1 = -1;
      for (let i = i0; i <= i1; i++) {
        if (i >= u0 && i <= u1) { i = u1; continue; }
        const idx = row + i, hk = h[idx];
        if (level) { if (!(zlev < hk) && (deep[idx] === 1 || !(zlev <= hk + 1e-4 && zlev < top))) continue; }
        else if (hk < zlow - 1e-4) continue; // already deeper than this move goes
        const qx = s.xmin + i * rx - ax;
        let t = 0;
        if (!point) { t = (qx * ex + qy * ey) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t; }
        const cx = qx - t * ex, cy = qy - t * ey, d2 = cx * cx + cy * cy;
        if (d2 > M2) continue;
        if (d2 <= R2) {
          let zz;
          if (point) zz = zlow + (flat ? 0 : prof(Math.sqrt(d2)));
          else if (level) zz = az;
          else if (!flat) {
            const base = az + ez * t;
            if (base + profLow[(d2 * profScale) | 0] > hk + 2e-4) continue; // the cutter passes above this cell
            zz = base + prof(Math.sqrt(d2));
          } else if (ez < 0 && (qx - ex) * (qx - ex) + (qy - ey) * (qy - ey) <= R2) zz = az + ez; // still under the tool at the low end
          else {
            const B = qx * ex + qy * ey, disc = B * B - L2 * (qx * qx + qy * qy - R2), sq = Math.sqrt(disc > 0 ? disc : 0);
            let t0 = (B - sq) / L2, t1 = (B + sq) / L2;
            t0 = t0 < 0 ? 0 : t0; t1 = t1 > 1 ? 1 : t1;
            if (t0 > t1) t0 = t1 = t;
            zz = az + ez * (ez >= 0 ? t0 : t1);
          }
          let lowered = false;
          if (zz < hk) { h[idx] = zz; owner[idx] = me; lowered = true; deep[idx] = 0; }
          else if (!(zz <= hk + 1e-4 && zz < top) || deep[idx]) continue;
          let edge = d2 > Rin2, ox = 0, oy = 0, nxw = 0, nyw = 0, rho = 0;
          if (edge) {
            rho = Math.sqrt(d2);
            if (!flat && R - rho > res) { // shaped cutter, more than a cell inside: only if a tall wall stands just outside
              const out = (R - rho + res) / rho, u = i + Math.round(cx * out / rx), v = j + Math.round(cy * out / ry);
              edge = u >= 0 && v >= 0 && u < nx && v < ny && h[v * nx + u] - zz > tall;
            }
          }
          if (!edge) deep[idx] = 1;
          else if (rho > 1e-9) { const m = Math.min(R - rho, far) / rho; ox = cx * m; oy = cy * m; nxw = -cx / rho; nyw = -cy / rho; }
          if (!lowered && (edge ? ox * ox + oy * oy <= dx[idx] * dx[idx] + dy[idx] * dy[idx] : dx[idx] === 0 && dy[idx] === 0)) continue;
          if (i === 0 && ox < 0) ox = 0; else if (i === nx - 1 && ox > 0) ox = 0;
          if (j === 0 && oy < 0) oy = 0; else if (j === ny - 1 && oy > 0) oy = 0;
          dx[idx] = ox; dy[idx] = oy; wnx[idx] = nxw; wny[idx] = nyw;
        } else {
          const zEdge = (point ? zlow : az + ez * t) + profR;
          if (!(zEdge < hk - 1e-4)) continue;
          const rho = Math.sqrt(d2);
          if (rho - R > maxOff && !(hk - zEdge > tall)) continue;
          const m = Math.min(rho - R, far), cur = Math.hypot(dx[idx], dy[idx]);
          if (cur !== 0 && m > cur) continue;
          let ox = -cx / rho * m, oy = -cy / rho * m;
          if (i === 0 && ox < 0) ox = 0; else if (i === nx - 1 && ox > 0) ox = 0;
          if (j === 0 && oy < 0) oy = 0; else if (j === ny - 1 && oy > 0) oy = 0;
          if (Math.fround(ox) === dx[idx] && Math.fround(oy) === dy[idx]) continue;
          dx[idx] = ox; dy[idx] = oy; wnx[idx] = -cx / rho; wny[idx] = -cy / rho;
        }
        if (i < c0) c0 = i;
        c1 = i;
      }
      if (c1 >= 0) this._touch(c0, c1, j);
    }
    this.work += work;
  }

  // cells c0..c1 of row j changed: note the checkpoint tiles, and the display chunks it may show in: shading
  // looks one cell around, and a chunk's border depends on the block of EDGE cells on its other side
  _touch(c0, c1, j) {
    const { changed, tx, dirty, cx, cy } = this, tr = (j >> TS) * tx;
    for (let t = c0 >> TS, e = c1 >> TS; t <= e; t++) changed[tr + t] = 1;
    const a0 = Math.max(0, Math.floor((c0 - 2 - EDGE) / CHUNK)), a1 = Math.min(cx - 1, Math.floor((c1 + 1 + EDGE) / CHUNK));
    const b0 = Math.max(0, Math.floor((j - 2 - EDGE) / CHUNK)), b1 = Math.min(cy - 1, Math.floor((j + 1 + EDGE) / CHUNK));
    for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) dirty[b * cx + a] = 1;
  }

  // ---- checkpoints: the whole stock at one moment. Tiles that did not change are shared between checkpoints.
  checkpoint() {
    for (let t = 0; t < this.saved.length; t++) if (this.changed[t]) { this.saved[t] = this._pack(t); this.changed[t] = 0; }
    return this.saved.slice();
  }
  restore(tiles) {
    this.last = null;
    for (let t = 0; t < tiles.length; t++) {
      if (!this.changed[t] && this.saved[t] === tiles[t]) continue;
      this._unpack(t, tiles[t]);
      this.saved[t] = tiles[t]; this.changed[t] = 0;
    }
  }
  _tile(t) {
    const a = t % this.tx, b = (t - a) / this.tx;
    return { i0: a << TS, i1: Math.min(this.nx, (a + 1) << TS), j0: b << TS, j1: Math.min(this.ny, (b + 1) << TS) };
  }
  _pack(t) {
    const { i0, i1, j0, j1 } = this._tile(t), w = i1 - i0, n = w * (j1 - j0), { nx, dx, dy, wnx, wny } = this;
    const h = new Float32Array(n), owner = new Int16Array(n), deep = new Uint8Array(n);
    let walls = 0;
    for (let j = j0, o = 0; j < j1; j++, o += w) {
      const r = j * nx;
      h.set(this.h.subarray(r + i0, r + i1), o); owner.set(this.owner.subarray(r + i0, r + i1), o); deep.set(this.deep.subarray(r + i0, r + i1), o);
      for (let k = r + i0; k < r + i1; k++) if (dx[k] !== 0 || dy[k] !== 0 || wnx[k] !== 0 || wny[k] !== 0) walls++;
    }
    // wall offsets and directions are zero almost everywhere: keep only the cells that have them
    const at = new Uint16Array(walls), wall = new Float32Array(walls * 4);
    for (let j = j0, q = 0, o = 0; j < j1; j++) for (let k = j * nx + i0; k < j * nx + i1; k++, o++) {
      if (dx[k] === 0 && dy[k] === 0 && wnx[k] === 0 && wny[k] === 0) continue;
      at[q] = o; wall[4 * q] = dx[k]; wall[4 * q + 1] = dy[k]; wall[4 * q + 2] = wnx[k]; wall[4 * q + 3] = wny[k]; q++;
    }
    return { h, owner, deep, at, wall, bytes: n * 7 + walls * 18 };
  }
  _unpack(t, s) {
    const { i0, i1, j0, j1 } = this._tile(t), w = i1 - i0, { nx, dx, dy, wnx, wny } = this;
    for (let j = j0, o = 0; j < j1; j++, o += w) {
      const a = j * nx + i0, b = j * nx + i1;
      if (s) { this.h.set(s.h.subarray(o, o + w), a); this.owner.set(s.owner.subarray(o, o + w), a); this.deep.set(s.deep.subarray(o, o + w), a); }
      else { if (this.base) this.h.set(this.base.subarray(a, b), a); else this.h.fill(this.stock.zmax, a, b); this.owner.fill(-1, a, b); this.deep.fill(0, a, b); }
      if (!s && this.baseWalls) for (const f of ['dx', 'dy', 'wnx', 'wny']) this[f].set(this.baseWalls[f].subarray(a, b), a);
      else { dx.fill(0, a, b); dy.fill(0, a, b); wnx.fill(0, a, b); wny.fill(0, a, b); }
      this._touch(i0, i1 - 1, j);
    }
    if (s) for (let q = 0; q < s.at.length; q++) {
      const o = s.at[q], k = (j0 + Math.floor(o / w)) * nx + i0 + o % w;
      dx[k] = s.wall[4 * q]; dy[k] = s.wall[4 * q + 1]; wnx[k] = s.wall[4 * q + 2]; wny[k] = s.wall[4 * q + 3];
    }
  }
}

// Bytes held by a set of checkpoints (shared tiles counted once).
export function checkpointBytes(list) {
  const seen = new Set(); let n = 0;
  for (const c of list) for (const t of c.tiles) if (t && !seen.has(t)) { seen.add(t); n += t.bytes; }
  return n;
}

// Timeline over multiple operations: entries [{ op, tool, moves, feeds, seconds }]. One segment per move or dwell,
// kept in flat arrays (a long 3D finish has hundreds of thousands); seg(k) gives one as an object.
export class Timeline {
  constructor(entries, rapid = 5000) {
    this.entries = entries;
    let cap = 0; for (const e of entries) cap += e.moves.length / 4;
    const EI = new Int32Array(cap), MI = new Int32Array(cap), PI = new Int32Array(cap), T0 = new Float64Array(cap), T1 = new Float64Array(cap);
    let t = 0, n = 0;
    entries.forEach((e, ei) => {
      const m = e.moves, first = n, tStart = t;
      let prev = -1;
      for (let i = 0; i < m.length; i += 4) {
        const ty = m[i];
        if (ty === 4) { EI[n] = ei; MI[n] = i; PI[n] = -1; T0[n] = t; t += m[i + 1]; T1[n++] = t; continue; }
        if (prev >= 0) {
          const L = Math.hypot(m[i + 1] - m[prev + 1], m[i + 2] - m[prev + 2], m[i + 3] - m[prev + 3]);
          const f = ty === 0 ? rapid : ty === 1 ? e.feeds.feed : ty === 2 ? e.feeds.plunge : (e.feeds.ramp || e.feeds.feed);
          EI[n] = ei; MI[n] = i; PI[n] = prev; T0[n] = t; t += L / Math.max(1, f || 1000) * 60; T1[n++] = t;
        }
        prev = i;
      }
      // stretch this operation's timeline to its acceleration-aware estimate
      const nominal = t - tStart;
      if (e.seconds > 0 && nominal > 0) {
        const k = e.seconds / nominal;
        for (let q = first; q < n; q++) { T0[q] = tStart + (T0[q] - tStart) * k; T1[q] = tStart + (T1[q] - tStart) * k; }
        t = tStart + e.seconds;
      }
    });
    Object.assign(this, { length: n, total: t, ei: EI.subarray(0, n), mi: MI.subarray(0, n), pi: PI.subarray(0, n), t0: T0.subarray(0, n), t1: T1.subarray(0, n) });
  }
  // { ei, i, t0, t1, dwell: true } or { ei, i, a, b, t0, t1, cut }; i = index of the move in its operation
  seg(k) {
    const ei = this.ei[k], i = this.mi[k], p = this.pi[k], t0 = this.t0[k], t1 = this.t1[k];
    if (p < 0) return { ei, i, t0, t1, dwell: true };
    const m = this.entries[ei].moves;
    return { ei, i, t0, t1, a: [m[p + 1], m[p + 2], m[p + 3]], b: [m[i + 1], m[i + 2], m[i + 3]], cut: m[i] !== 0 };
  }
  indexAt(t) {
    let lo = 0, hi = this.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.t1[m] < t) lo = m + 1; else hi = m; }
    return lo;
  }
  // where the tool is at time t: { k, p } (null before anything has moved)
  poseAt(t) {
    let k = this.indexAt(t);
    const last = k;
    while (k > 0 && this.pi[k] < 0) k--; // during a dwell the tool stays at the end of the move before it
    if (!this.length || this.pi[k] < 0) return null;
    const s = this.seg(k), f = k < last ? 1 : Math.max(0, Math.min(1, (t - s.t0) / Math.max(1e-9, s.t1 - s.t0)));
    return { k, p: [0, 1, 2].map(q => s.a[q] + (s.b[q] - s.a[q]) * f) };
  }
}
