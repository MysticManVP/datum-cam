// What is left to cut from this side, when earlier setups already took material off: their stock (carryover.js) next to the
// part seen from above. Maths only, no DOM.
import { NEG, label } from './field.js';

const SKIN = 0.1;      // mm: less than this over a surface is not worth a cut (grid noise, a finishing pass)
const WALL = 0.5;      // mm beside a wall that say nothing: both grids are a little off there
const SPOT = 2;        // mm²: smaller patches are noise
const FREE = 0.75;     // share of the way round that must be open; the rest can be tabs

/**
 * H: heights of the part from above; b: its bounds; holes: recognised holes; at(x, y): { top, floor } of the stock there, null = no stock.
 * Returns { top, outside, floor, holes, nothing }:
 *  top      mm of stock over the highest point of the part (0: faced already)
 *  outside  the outside is already cut free from top to bottom, tabs and the skin over the part aside
 *  floor    lowest surface that still has stock on it below the part's top (null: none), round holes aside
 *  holes    [{ x, y, diameter, done }]
 *  nothing  true: nothing is left for this side
 */
export function leftToCut({ H, b, holes = [], at }) {
  const { nx, ny, res } = H, n = nx * ny, over = new Float32Array(n), part = new Uint8Array(n), air = new Uint8Array(n);
  for (let k = 0; k < n; k++) if (H.data[k] > NEG) part[k] = 1; else air[k] = 1;
  // outside = everything beside the part that can be walked to from the edge; the rest are openings through it
  const { labels } = label(air, nx, ny), beside = new Set();
  for (let i = 0; i < nx; i++) beside.add(labels[i]).add(labels[(ny - 1) * nx + i]);
  for (let j = 0; j < ny; j++) beside.add(labels[j * nx]).add(labels[j * nx + nx - 1]);
  beside.delete(-1);
  const X = k => H.x0 + (k % nx) * res, Y = k => H.y0 + Math.floor(k / nx) * res;
  // stock between two heights at a spot
  const solid = (x, y, lo, hi) => { const s = at(x, y); return s ? Math.max(0, Math.min(s.top, hi) - Math.max(s.floor, lo)) : 0; };

  // over the part: the height that all but a sliver of the area stays under
  const tops = [];
  for (let k = 0; k < n; k++) if (part[k]) { const s = at(X(k), Y(k)); if (s && s.top > s.floor) tops.push(s.top); }
  tops.sort((a, c) => a - c);
  let top = tops.length ? tops[Math.min(tops.length - 1, Math.floor(tops.length * 0.98))] - b.zmax : 0;
  top = top > 0.05 ? Math.round(top * 1000) / 1000 : 0;

  // the way round: a band 1 to 2 mm beside the outline
  const near = distanceTo(k => part[k], nx, ny, res, 2);
  let round = 0, open = 0;
  for (let k = 0; k < n; k++) if (near[k] >= 1 && near[k] <= 2 && beside.has(labels[k])) { round++; if (solid(X(k), Y(k), b.zmin, b.zmax) < 0.3) open++; }
  const outside = !round || open / round >= FREE;

  // stock on surfaces below the top, clear of walls and round holes
  const inHole = (x, y) => holes.some(h => Math.hypot(x - h.x, y - h.y) < h.diameter / 2 + WALL);
  for (let k = 0; k < n; k++) {
    if (!part[k] && beside.has(labels[k])) continue;
    const x = X(k), y = Y(k), z = part[k] ? H.data[k] : b.zmin;
    if (z < b.zmax - SKIN && !inHole(x, y)) over[k] = solid(x, y, z, b.zmax);
  }
  const clear = distanceTo(k => !(over[k] > SKIN), nx, ny, res, WALL), mask = new Uint8Array(n);
  for (let k = 0; k < n; k++) if (over[k] > SKIN && clear[k] >= WALL) mask[k] = 1;
  const patches = label(mask, nx, ny), size = new Int32Array(patches.count), low = new Float32Array(patches.count).fill(Infinity);
  for (let k = 0; k < n; k++) if (mask[k]) { const p = patches.labels[k]; size[p]++; low[p] = Math.min(low[p], part[k] ? H.data[k] : b.zmin); }
  let floor = Infinity;
  size.forEach((s, p) => { if (s * res * res >= SPOT) floor = Math.min(floor, low[p]); });
  floor = floor === Infinity ? null : Math.round(floor * 1000) / 1000;

  // a hole is done when its middle is open between its own top and bottom
  const list = holes.map(h => {
    const r = h.diameter * 0.2, spots = [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]].map(([u, v]) => solid(h.x + u, h.y + v, h.bottom, h.top)).sort((a, c) => a - c);
    return { x: h.x, y: h.y, diameter: h.diameter, done: spots[2] <= Math.max(0.3, (h.top - h.bottom) * 0.05) };
  });
  return { top, outside, floor, holes: list, nothing: !top && outside && floor === null && list.every(h => h.done) };
}

// Distance (mm) of every cell to the nearest one where is(k), as far as max; beyond that Infinity.
function distanceTo(is, nx, ny, res, max) {
  const n = nx * ny, out = new Float32Array(n).fill(Infinity), r = Math.ceil(max / res), ring = [];
  for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) { const d = Math.hypot(i, j) * res; if (d <= max + res) ring.push([i, j, d]); }
  for (let k = 0; k < n; k++) if (is(k)) out[k] = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i; if (out[k] !== 0) continue;
    // only cells on the border can be the nearest to anything
    if ((i === 0 || out[k - 1] === 0) && (i === nx - 1 || out[k + 1] === 0) && (j === 0 || out[k - nx] === 0) && (j === ny - 1 || out[k + nx] === 0)) continue;
    for (const [u, v, d] of ring) { const a = i + u, c = j + v; if (a < 0 || c < 0 || a >= nx || c >= ny) continue; const q = c * nx + a; if (d < out[q]) out[q] = d; }
  }
  return out;
}
