// Turns the simulated stock (stockcore.js) into display triangles, one chunk of cells at a time. No Three.js: this runs
// in the simulation worker and the arrays are handed to the page ready to draw.
//
// Every grid cell is kept where the surface has detail (walls, scallops, colour changes). Where it is flat, or curves so
// gently that nobody could tell, cells are merged into bigger faces. Faces share all the points on their common edges,
// so there are no cracks, and the picture is the same as drawing every cell.
import { CHUNK, EDGE } from './stockcore.js';

// Vertex colours are linear; the design colours are sRGB (same formula as THREE.Color).
const lin = c => c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4);
const rgb = (r, g, b) => [lin(r) * 255, lin(g) * 255, lin(b) * 255];
const STOCK = rgb(0.78, 0.80, 0.83);       // untouched stock: light neutral satin, close to the part colour (#c5cad1)
const GOUGE = rgb(1, 0.15, 0.15);
const CUT_TOP = rgb(0.76, 0.78, 0.81);     // machined surface: the same stock colour, a hair darker
const CUT_DEEP = rgb(0.70, 0.72, 0.76);    // and very subtly darker with depth
const CMP_OVER = rgb(0.878, 0.255, 0.227); // #e0413a over-cut
const CMP_OK = rgb(0.247, 0.710, 0.420);   // #3fb56b on size
const CMP_Y = rgb(0.910, 0.824, 0.231);    // #e8d23b
const CMP_O = rgb(0.937, 0.561, 0.184);    // #ef8f2f
const CMP_P = rgb(0.608, 0.349, 0.816);    // #9b59d0
const CMP_NEUTRAL = rgb(0.541, 0.565, 0.600); // #8a9099

const S = CHUNK + 1, LEVELS = Math.log2(CHUNK), ELEVEL = Math.log2(EDGE); // points per chunk side; merge sizes 2, 4 … CHUNK
const X = new Float32Array(S * S), Y = new Float32Array(S * S), Z = new Float32Array(S * S);
const NX = new Float32Array(S * S), NY = new Float32Array(S * S), NZ = new Float32Array(S * S);
const COL = new Uint32Array(S * S), HOLE = new Uint8Array(S * S), PLAIN = new Uint8Array(S * S), USED = new Uint8Array(S * S), MAP = new Int32Array(S * S);
const MERGED = Array.from({ length: LEVELS + 1 }, (_, L) => new Uint8Array((CHUNK >> L) ** 2)); // 0 no, 1 gently curved, 2 exactly flat
const outV = new Int32Array(S * S), outI = new Uint16Array(CHUNK * CHUNK * 6), ringBuf = new Int32Array(4 * CHUNK);

// Colour of a cell (linear, 0..255). Options as for buildChunk.
const mix = [0, 0, 0];
function cellColour(core, k, { partZ = null, intended = null, compare = false, excess = null }) {
  const { zmax: top, zmin } = core.stock, hk = core.h[k];
  if (partZ) {
    const ph = intended && intended(k) ? -Infinity : partZ[k];
    if (compare) {
      if (ph > -Infinity) {
        if (ph - hk > 0.05) return CMP_OVER;
        const e = excess ? excess[k] : Math.max(0, hk - ph);
        return e <= 0.05 ? CMP_OK : e <= 0.3 ? CMP_Y : e <= 1 ? CMP_O : CMP_P;
      }
      return hk < top - 1e-4 ? CMP_NEUTRAL : STOCK;
    }
    if (ph - hk > 0.05) return GOUGE;
  }
  if (hk >= top - 1e-4) return STOCK;
  const f = Math.min(1, (top - hk) / Math.max(1, top - zmin));
  for (let q = 0; q < 3; q++) mix[q] = CUT_TOP[q] + (CUT_DEEP[q] - CUT_TOP[q]) * f;
  return mix;
}

const packed = (c, hole) => (c[0] + 0.5 | 0) | (c[1] + 0.5 | 0) << 8 | (c[2] + 0.5 | 0) << 16 | (hole ? 0 : 255) << 24;

// Wall direction around cell k0, blended along the wall. The cutter gives one direction per straight piece of its path,
// which shades a round wall in faint flat strips. Equal steps both ways (so straight and round walls keep their true
// direction), ending where either side turns sharply: corners stay sharp. Reads at most EDGE cells away (see _touch).
const SPAN = 0.45, TURN = Math.cos(10 * Math.PI / 180); // mm each way
const blend = [0, 0];
// the cell d cells along the wall from (i0, j0), or one beside it, facing nearly the same way as (ux, uy); -1 if none
function along(core, i0, j0, ux, uy, d) {
  const { wnx, wny, nx, ny } = core;
  for (let o = 0; o < 3; o++) {
    const e = o === 2 ? 1 : -o, i = Math.round(i0 - d * uy + e * ux), j = Math.round(j0 + d * ux + e * uy), k = j * nx + i;
    if (i >= 0 && j >= 0 && i < nx && j < ny && wnx[k] * ux + wny[k] * uy > TURN) return k;
  }
  return -1;
}
function wallDir(core, k0) {
  const { wnx, wny, nx, rx, ry } = core, ux = wnx[k0], uy = wny[k0], i0 = k0 % nx, j0 = (k0 - i0) / nx;
  const n = Math.min(EDGE - 2, Math.round(SPAN / Math.min(rx, ry))); // (cells are all but square)
  let sx = ux, sy = uy;
  for (let t = 1; t <= n; t += 2) { // every other cell is plenty, and half the work
    const p = along(core, i0, j0, ux, uy, t), m = p < 0 ? -1 : along(core, i0, j0, ux, uy, -t);
    if (m < 0) break;
    sx += wnx[p] + wnx[m]; sy += wny[p] + wny[m];
  }
  const l = Math.sqrt(sx * sx + sy * sy);
  blend[0] = sx / l; blend[1] = sy / l;
  return blend;
}

// Is the block of EDGE x EDGE cells at (i0, j0) one flat face of one colour? (False if it runs off the stock.)
// Both chunks along a border ask this about both sides, so they always agree on the points they share.
function flatBlock(core, i0, j0, opts) {
  const { h, dx, dy, nx, ny, stock } = core;
  if (i0 < 0 || j0 < 0 || i0 + EDGE > nx - 1 || j0 + EDGE > ny - 1) return false;
  const z = h[j0 * nx + i0], hole = z <= stock.zmin + 1e-3, colour = packed(cellColour(core, j0 * nx + i0, opts), hole);
  for (let j = Math.max(0, j0 - 1), j1 = Math.min(ny - 1, j0 + EDGE + 1); j <= j1; j++) for (let k = j * nx + Math.max(0, i0 - 1), e = j * nx + Math.min(nx - 1, i0 + EDGE + 1); k <= e; k++) if (h[k] !== z) return false;
  for (let j = j0; j <= j0 + EDGE; j++) for (let k = j * nx + i0; k <= j * nx + i0 + EDGE; k++) if (dx[k] !== 0 || dy[k] !== 0 || packed(cellColour(core, k, opts), hole) !== colour) return false;
  return true;
}

// ---- the underside, where earlier sides cut up from below (core.floor). Seen upside down it is a height map like the
// top, so the same code draws it: heights are -floor, and a cell that is open right through is a hole in both.
function underOf(core) {
  if (core.under) return core.under;
  const { nx, ny, rx, ry, stock: s } = core, n = nx * ny, none = new Float32Array(n);
  return core.under = { nx, ny, rx, ry, stock: { ...s, zmin: -s.zmax, zmax: -s.zmin }, h: new Float32Array(n), dx: new Float32Array(n), dy: new Float32Array(n), wnx: none, wny: none, of: core };
}
// Brings the cells of a chunk, and those around it that it looks at, up to date.
function syncUnder(core, a, b) {
  const u = underOf(core), { nx, ny, h, floor, dx, dy, stock: { zmin, zmax } } = core, m = EDGE + 2;
  const i0 = Math.max(0, a * CHUNK - m), i1 = Math.min(nx - 1, (a + 1) * CHUNK + m), j0 = Math.max(0, b * CHUNK - m), j1 = Math.min(ny - 1, (b + 1) * CHUNK + m);
  for (let j = j0; j <= j1; j++) for (let k = j * nx + i0, e = j * nx + i1; k <= e; k++) {
    if (h[k] <= zmin + 1e-3) { u.h[k] = -zmax; u.dx[k] = dx[k]; u.dy[k] = dy[k]; } // a hole: its rim is where the top has it
    else { u.h[k] = -floor[k]; u.dx[k] = u.dy[k] = 0; }
  }
  return u;
}
// Where the wall of a hole ends: at the underside beside it. Top and underside meet there.
function rimZ(core, k) {
  const { nx, ny, h, floor, stock: { zmin } } = core, i = k % nx, j = (k - i) / nx;
  let z = Infinity;
  for (let v = Math.max(0, j - 1); v <= Math.min(ny - 1, j + 1); v++) for (let u = Math.max(0, i - 1); u <= Math.min(nx - 1, i + 1); u++) { const q = v * nx + u; if (h[q] > zmin + 1e-3 && floor[q] < z) z = floor[q]; }
  return z === Infinity ? zmin : z;
}
// Which way a carried-over wall faces: no cutter told us, so read it from the heights a few cells around.
const WIDE = 4;
function wideDir(core, i, j, lo) {
  const { h, nx, ny } = core;
  let gx = 0, gy = 0;
  for (let v = -WIDE; v <= WIDE; v++) for (let u = -WIDE; u <= WIDE; u++) {
    if (u * u + v * v > WIDE * WIDE + 1) continue;
    const z = Math.max(lo, h[Math.max(0, Math.min(ny - 1, j + v)) * nx + Math.max(0, Math.min(nx - 1, i + u))]);
    gx -= u * z; gy -= v * z;
  }
  const l = Math.sqrt(gx * gx + gy * gy) || 1;
  blend[0] = gx / l; blend[1] = gy / l;
  return blend;
}

// One chunk as { a, b, rect, pos, nor, col, idx, under, below }, or { a, b, empty } where everything is cut away.
// under: the flat underside with its holes, or null for a plain rectangle. below: the underside as { pos, nor, col, idx }
// where earlier sides cut into it (then under is not used).
// partZ: finished-part height under a cell, or null. compare: colour by distance from the part; excess: leftover mm per cell.
// intended(k): the operation there cuts into the part on purpose.
export function buildChunk(core, a, b, opts = {}) {
  if (core.floor) {
    const top = surface(core, a, b, opts, core); if (top.empty) return top;
    const m = surface(syncUnder(core, a, b), a, b, {}, core), { pos, nor, idx } = m; // turn it back the right way up
    for (let q = 2; q < pos.length; q += 3) pos[q] = -pos[q];
    for (let q = 2; q < nor.length; q += 4) nor[q] = -nor[q];
    for (let q = 0; q < idx.length; q += 3) { const v = idx[q]; idx[q] = idx[q + 1]; idx[q + 1] = v; }
    return { ...top, under: null, below: { pos, nor, col: m.col, idx } };
  }
  return surface(core, a, b, opts, null);
}
// carved: the stock, when its underside is not flat (core is then that stock or its underside)
function surface(core, a, b, opts, carved) {
  const under = carved && carved !== core;
  const { h, dx, dy, wnx, wny, nx, ny, rx, ry, stock } = core;
  const i0 = a * CHUNK, j0 = b * CHUNK, w = Math.min(CHUNK, nx - 1 - i0), d = Math.min(CHUNK, ny - 1 - j0); // cells
  const zmin = stock.zmin, kx = 1 / (8 * rx), ky = 1 / (8 * ry);
  let solid = false, holes = false;
  for (let v = 0; v <= d; v++) {
    const j = j0 + v, jm = j > 0 ? j - 1 : 0, jp = j < ny - 1 ? j + 1 : ny - 1, rm = jm * nx, r0 = j * nx, rp = jp * nx;
    for (let u = 0; u <= w; u++) {
      const i = i0 + u, k = r0 + i, q = v * S + u, hk = h[k], hole = hk <= zmin + 1e-3;
      X[q] = stock.xmin + i * rx + dx[k]; Y[q] = stock.ymin + j * ry + dy[k]; Z[q] = hole ? carved ? under ? -rimZ(carved, k) : rimZ(carved, k) : zmin : hk;
      HOLE[q] = hole ? 1 : 0; if (hole) holes = true; else solid = true;
      const c = cellColour(core, k, opts);
      COL[q] = packed(c, hole);
      // normal: Sobel gradient of the (clamped, border-extended) height grid
      const im = i > 0 ? i - 1 : 0, ip = i < nx - 1 ? i + 1 : nx - 1;
      let a00 = h[rm + im], a10 = h[rm + i], a20 = h[rm + ip], a01 = h[r0 + im], a21 = h[r0 + ip], a02 = h[rp + im], a12 = h[rp + i], a22 = h[rp + ip];
      if (a00 === hk && a10 === hk && a20 === hk && a01 === hk && a21 === hk && a02 === hk && a12 === hk && a22 === hk) {
        NX[q] = 0; NY[q] = 0; NZ[q] = 1; PLAIN[q] = dx[k] === 0 && dy[k] === 0 ? 1 : 0;
        continue;
      }
      PLAIN[q] = 0;
      if (carved) {
        if (hole) { NX[q] = 0; NY[q] = 0; NZ[q] = 1; if (under) continue; }
        else { // beside a hole the wall goes down to the underside here, and belongs to the top
          const to = under ? hk : Math.min(hk, carved.floor[k]), open = zmin + 1e-3;
          if (a00 <= open) a00 = to; if (a10 <= open) a10 = to; if (a20 <= open) a20 = to; if (a01 <= open) a01 = to;
          if (a21 <= open) a21 = to; if (a02 <= open) a02 = to; if (a12 <= open) a12 = to; if (a22 <= open) a22 = to;
        }
      }
      if (a00 < zmin) a00 = zmin; if (a10 < zmin) a10 = zmin; if (a20 < zmin) a20 = zmin; if (a01 < zmin) a01 = zmin;
      if (a21 < zmin) a21 = zmin; if (a02 < zmin) a02 = zmin; if (a12 < zmin) a12 = zmin; if (a22 < zmin) a22 = zmin;
      const gx = ((a20 + 2 * a21 + a22) - (a00 + 2 * a01 + a02)) * kx * (ip > im ? 2 / (ip - im) : 1);
      const gy = ((a02 + 2 * a12 + a22) - (a00 + 2 * a10 + a20)) * ky * (jp > jm ? 2 / (jp - jm) : 1);
      const il = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      // steep: exact wall direction from the cutter (this cell's, else a neighbour's: the rim cell of a wall is often
      // just outside the cutter) with the Sobel slope; avoids grid-staircase stripes on round walls
      let wk = -1;
      if (il < 0.3) {
        if (wnx[k] !== 0 || wny[k] !== 0) wk = k;
        else for (const o of [r0 + im, r0 + ip, rm + i, rp + i, rm + im, rm + ip, rp + im, rp + ip]) if (wnx[o] !== 0 || wny[o] !== 0) { wk = o; break; }
      }
      if (wk >= 0 && wnx[wk] * gx + wny[wk] * gy <= 0) { const m = Math.sqrt(1 - il * il), u = wallDir(core, wk); NX[q] = u[0] * m; NY[q] = u[1] * m; NZ[q] = il; }
      else if (carved && il < 0.3 && wk < 0) { const m = Math.sqrt(1 - il * il), u = wideDir(core, i, j, zmin); NX[q] = u[0] * m; NY[q] = u[1] * m; NZ[q] = il; }
      else { NX[q] = -gx * il; NY[q] = -gy * il; NZ[q] = il; }
    }
  }
  if (!solid) return { a, b, empty: true }; // cut right through

  // merge cells into square blocks, small to large
  const tol = 0.06 * Math.min(rx, ry); // how far a merged face may be from the real surface
  for (let L = 1; L <= LEVELS; L++) {
    const s = 1 << L, n = CHUNK >> L, M = MERGED[L], P = MERGED[L - 1];
    for (let bj = 0; bj < n; bj++) for (let bi = 0; bi < n; bi++) {
      const m = bj * n + bi;
      M[m] = 0;
      if ((bi + 1) * s > w || (bj + 1) * s > d) continue;
      const q = bj * s * S + bi * s, qx = q + s, qy = q + s * S, qd = qy + s;
      if (L === 1) {
        let flat = true;
        for (let y = 0; y <= 2 && flat; y++) for (let x = 0; x <= 2; x++) { const o = q + y * S + x; if (!PLAIN[o] || Z[o] !== Z[q] || COL[o] !== COL[q]) { flat = false; break; } }
        if (flat) { M[m] = 2; continue; }
      } else {
        const p = 2 * bj * 2 * n + 2 * bi, c0 = P[p], c1 = P[p + 1], c2 = P[p + 2 * n], c3 = P[p + 2 * n + 1];
        if (!c0 || !c1 || !c2 || !c3) continue;
        // children share edge points, so four flat ones are at one height
        if (c0 === 2 && c1 === 2 && c2 === 2 && c3 === 2) { M[m] = 2; continue; }
        if (s > 4) continue;
      }
      // nearly flat: every point close to the face through the corners, in height, shading and colour, with no wall in it
      let ok = true;
      for (let y = 0; y <= s && ok; y++) for (let x = 0; x <= s; x++) {
        const o = q + y * S + x, fx = x / s, fy = y / s, e = (1 - fx) * (1 - fy), f = fx * (1 - fy), g = (1 - fx) * fy, t = fx * fy;
        if (HOLE[o] || NZ[o] < 0.3
          || Math.abs(Z[o] - (Z[q] * e + Z[qx] * f + Z[qy] * g + Z[qd] * t)) > tol
          || Math.abs(X[o] - (X[q] + fx * s * rx)) > tol || Math.abs(Y[o] - (Y[q] + fy * s * ry)) > tol
          || Math.abs(NX[o] - (NX[q] * e + NX[qx] * f + NX[qy] * g + NX[qd] * t)) > 0.015
          || Math.abs(NY[o] - (NY[q] * e + NY[qx] * f + NY[qy] * g + NY[qd] * t)) > 0.015
          || Math.abs((COL[o] & 255) - (COL[q] & 255)) > 2 || Math.abs((COL[o] >> 8 & 255) - (COL[q] >> 8 & 255)) > 2 || Math.abs((COL[o] >> 16 & 255) - (COL[q] >> 16 & 255)) > 2) { ok = false; break; }
      }
      if (ok) M[m] = 1;
    }
  }

  // which points the faces need: the chunk border (neighbouring chunks meet there) and every face corner
  USED.fill(0); MAP.fill(-1);
  // Along the border: a point every EDGE cells where both sides are flat (just one side at the stock's own edge, where the
  // outside wall does the same), else every cell.
  const step = (bi, bj, oi, oj, outer) => bi * EDGE + EDGE <= w && bj * EDGE + EDGE <= d && MERGED[ELEVEL][bj * (CHUNK >> ELEVEL) + bi] === 2 && (outer || flatBlock(core, oi, oj, opts)) ? EDGE : 1;
  for (let o = 0; o < w; o += EDGE) {
    for (let u = o, s = step(o / EDGE, 0, i0 + o, j0 - EDGE, j0 === 0); u <= Math.min(w, o + EDGE); u += s) USED[u] = 1;
    const top = j0 + d === ny - 1; // the block next to the border starts on a multiple of EDGE only if the chunk is full
    for (let u = o, s = d % EDGE ? 1 : step(o / EDGE, d / EDGE - 1, i0 + o, j0 + d, top); u <= Math.min(w, o + EDGE); u += s) USED[d * S + u] = 1;
  }
  for (let o = 0; o < d; o += EDGE) {
    for (let v = o, s = step(0, o / EDGE, i0 - EDGE, j0 + o, i0 === 0); v <= Math.min(d, o + EDGE); v += s) USED[v * S] = 1;
    const end = i0 + w === nx - 1;
    for (let v = o, s = w % EDGE ? 1 : step(w / EDGE - 1, o / EDGE, i0 + w, j0 + o, end); v <= Math.min(d, o + EDGE); v += s) USED[v * S + w] = 1;
  }
  USED[w] = USED[d * S] = USED[d * S + w] = 1;
  const leaves = [];
  const visit = (L, bi, bj) => {
    const s = 1 << L, x = bi * s, y = bj * s;
    if (x >= w || y >= d) return;
    if (L === 0 || MERGED[L][bj * (CHUNK >> L) + bi]) {
      const q = y * S + x;
      if (L === 0 && HOLE[q] && HOLE[q + 1] && HOLE[q + S] && HOLE[q + S + 1]) return;
      if (L && HOLE[q]) return; // flat and cut through
      USED[q] = USED[q + s] = USED[q + s * S] = USED[q + s * S + s] = 1;
      leaves.push(q, s);
      return;
    }
    for (let c = 0; c < 4; c++) visit(L - 1, 2 * bi + (c & 1), 2 * bj + (c >> 1));
  };
  visit(LEVELS, 0, 0);

  let nv = 0, ni = 0;
  const vert = q => { let m = MAP[q]; if (m < 0) { m = MAP[q] = nv; outV[nv++] = q; } return m; };
  for (let l = 0; l < leaves.length; l += 2) {
    const q = leaves[l], s = leaves[l + 1];
    let r = 0; // points around the face, anticlockwise seen from above
    for (let o = 0; o < s; o++) if (USED[q + o]) ringBuf[r++] = q + o;
    for (let o = 0; o < s; o++) if (USED[q + s + o * S]) ringBuf[r++] = q + s + o * S;
    for (let o = s; o > 0; o--) if (USED[q + s * S + o]) ringBuf[r++] = q + s * S + o;
    for (let o = s; o > 0; o--) if (USED[q + o * S]) ringBuf[r++] = q + o * S;
    if (r === 4) {
      const v0 = vert(ringBuf[0]), v1 = vert(ringBuf[1]), v2 = vert(ringBuf[2]), v3 = vert(ringBuf[3]);
      outI[ni++] = v3; outI[ni++] = v0; outI[ni++] = v2; outI[ni++] = v0; outI[ni++] = v1; outI[ni++] = v2;
    } else {
      const c = vert(q + (s >> 1) * S + (s >> 1));
      for (let o = 0; o < r; o++) { outI[ni++] = c; outI[ni++] = vert(ringBuf[o]); outI[ni++] = vert(ringBuf[(o + 1) % r]); }
    }
  }
  const pos = new Float32Array(nv * 3), nor = new Int16Array(nv * 4), col = new Uint32Array(nv);
  for (let m = 0; m < nv; m++) {
    const q = outV[m];
    pos[3 * m] = X[q]; pos[3 * m + 1] = Y[q]; pos[3 * m + 2] = Z[q];
    nor[4 * m] = Math.round(NX[q] * 32767); nor[4 * m + 1] = Math.round(NY[q] * 32767); nor[4 * m + 2] = Math.round(NZ[q] * 32767);
    col[m] = COL[q];
  }
  const rect = [stock.xmin + i0 * rx, stock.ymin + j0 * ry, stock.xmin + (i0 + w) * rx, stock.ymin + (j0 + d) * ry];
  return { a, b, rect, pos, nor, col: new Uint8Array(col.buffer), idx: outI.slice(0, ni), under: holes && !carved ? underside(w, d) : null };
}

// The underside of a chunk with holes in it: runs of solid cells merged into strips. Points as [x, y, solid].
// Cells on the edge of a hole keep their corner points, so the hole is as round from below as from above.
function underside(w, d) {
  const out = [];
  const tri = (...qs) => { for (const q of qs) out.push(X[q], Y[q], HOLE[q] ? 0 : 1); };
  for (let v = 0; v < d; v++) {
    let from = -1;
    for (let u = 0; u <= w; u++) {
      const q = v * S + u, n = u < w ? HOLE[q] + HOLE[q + 1] + HOLE[q + S] + HOLE[q + S + 1] : 4;
      if (n === 0) { if (from < 0) from = u; continue; }
      if (from >= 0) { const f = v * S + from; tri(f + S, f, q + S, f, q, q + S); from = -1; }
      if (u < w && n < 4) tri(q + S, q, q + S + 1, q, q + 1, q + S + 1);
    }
  }
  return new Float32Array(out);
}

// The four outside walls, as { pos, nor, col, idx }: each border point joined to the bottom edge below it.
// Same points and colours as the top surface along the border.
export function buildWalls(core, opts = {}) {
  if (core.floor) return carvedWalls(core, opts);
  const { nx, ny, stock, h, dx, dy } = core, { zmin } = stock, pos = [], nor = [], col = [], idx = [];
  // direction, points along it, cell of point m, and the block of EDGE cells behind points m … m + EDGE
  const sides = [
    [0, -1, nx, m => m, m => [m, 0]], [1, 0, ny, m => m * nx + nx - 1, m => (nx - 1) % EDGE ? null : [nx - 1 - EDGE, m]],
    [0, 1, nx, m => (ny - 1) * nx + m, m => (ny - 1) % EDGE ? null : [m, ny - 1 - EDGE]], [-1, 0, ny, m => m * nx, m => [0, m]],
  ];
  for (const [sx, sy, n, at, block] of sides) {
    const add = m => {
      const k = at(m), i = k % nx, j = (k - i) / nx, hole = h[k] <= zmin + 1e-3, c = cellColour(core, k, opts), v = pos.length / 3;
      const x = stock.xmin + i * core.rx, y = stock.ymin + j * core.ry;
      pos.push(x + dx[k], y + dy[k], hole ? zmin : h[k], x, y, zmin);
      for (let q = 0; q < 2; q++) { nor.push(sx * 32767, sy * 32767, 0, 0); col.push(c[0] + 0.5, c[1] + 0.5, c[2] + 0.5, hole ? 0 : 255); }
      if (m) sx - sy > 0 ? idx.push(v - 2, v - 1, v, v, v - 1, v + 1) : idx.push(v - 2, v, v - 1, v, v + 1, v - 1); // facing outwards
    };
    add(0);
    for (let m = 0; m < n - 1;) {
      const b = m % EDGE === 0 && block(m), s = b && flatBlock(core, b[0], b[1], opts) ? EDGE : 1;
      m += s; add(m);
    }
  }
  return { pos: new Float32Array(pos), nor: new Int16Array(nor), col: new Uint8Array(col), idx: new Uint32Array(idx) };
}
// The outside walls when the underside is not flat: from the top surface down to the underside, each with its own points
// (the same ones as the chunks have there). Call after the chunks: they bring the underside up to date.
function carvedWalls(core, opts) {
  const { nx, ny, rx, ry, stock, h, floor, dx, dy } = core, { zmin } = stock, u = underOf(core), pos = [], nor = [], col = [], idx = [];
  const sides = [
    [0, -1, nx, m => m, m => [m, 0]], [1, 0, ny, m => m * nx + nx - 1, m => (nx - 1) % EDGE ? null : [nx - 1 - EDGE, m]],
    [0, 1, nx, m => (ny - 1) * nx + m, m => (ny - 1) % EDGE ? null : [m, ny - 1 - EDGE]], [-1, 0, ny, m => m * nx, m => [0, m]],
  ];
  for (const [sx, sy, n, at, block] of sides) {
    const out = sx - sy > 0, face = (a, b, c) => out ? idx.push(a, b, c) : idx.push(a, c, b); // facing outwards
    const add = (m, low) => {
      const k = at(m), i = k % nx, j = (k - i) / nx, hole = h[k] <= zmin + 1e-3, c = cellColour(core, k, opts), v = pos.length / 3, own = hole || !low;
      pos.push(stock.xmin + i * rx + (own ? dx[k] : 0), stock.ymin + j * ry + (own ? dy[k] : 0), hole ? rimZ(core, k) : low ? floor[k] : h[k]);
      nor.push(sx * 32767, sy * 32767, 0, 0); col.push(c[0] + 0.5, c[1] + 0.5, c[2] + 0.5, hole ? 0 : 255);
      return v;
    };
    let t = add(0, false), l = add(0, true);
    for (let m = 0; m < n - 1;) {
      const b = m % EDGE === 0 && m + EDGE <= n - 1 && block(m), st = b && flatBlock(core, b[0], b[1], opts) ? EDGE : 1, sb = b && flatBlock(u, b[0], b[1], {}) ? EDGE : 1;
      if (st === sb) { m += st; const v = add(m, false), w = add(m, true); face(t, l, v); face(v, l, w); t = v; l = w; continue; }
      // one side is a straight line, the other is not: a level row of points between them keeps the faces from folding over
      const line = st === EDGE, from = pos.length / 3, own = [line ? l : t]; let far = line ? -Infinity : Infinity;
      for (let q = 1; q <= EDGE; q++) own.push(add(m + q, line));
      for (const v of own) far = line ? Math.max(far, pos[3 * v + 2]) : Math.min(far, pos[3 * v + 2]);
      const straight = line ? t : l, next = add(m + EDGE, !line), z = (far + pos[3 * straight + 2]) / 2, row = [];
      for (let q = 1; q < EDGE; q++) { const k = at(m + q), i = k % nx, c = 4 * (from + q - 1); row.push(pos.length / 3); pos.push(stock.xmin + i * rx, stock.ymin + (k - i) / nx * ry, z); nor.push(sx * 32767, sy * 32767, 0, 0); col.push(col[c], col[c + 1], col[c + 2], 255); }
      const strip = (a, b, c) => line ? face(a, b, c) : face(a, c, b); // (upside down when the lower side is the straight one)
      strip(straight, own[0], row[0]); strip(straight, row[EDGE - 2], next); strip(row[EDGE - 2], own[EDGE], next);
      for (let q = 1; q < EDGE - 1; q++) { strip(straight, row[q - 1], row[q]); strip(row[q - 1], own[q], row[q]); }
      for (let q = 0; q < EDGE; q++) strip(row[Math.min(q, EDGE - 2)], own[q], own[q + 1]);
      [t, l] = line ? [next, own[EDGE]] : [own[EDGE], next]; m += EDGE;
    }
  }
  return { pos: new Float32Array(pos), nor: new Int16Array(nor), col: new Uint8Array(col), idx: new Uint32Array(idx) };
}
