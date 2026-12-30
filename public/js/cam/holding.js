// What is still holding the part? Looks at the stock as it is at some moment of the job and follows the material from the part
// outwards: to the stock around it, or to a clamp or vise jaw. No DOM.
const EPS = 0.02, CELL = 0.4, NEAR = 1.2; // mm: size of the cells looked at; stock this close to the part is a skin on it, not a hold

// Cells inside closed outlines [[x, y], …], row by row. at(i), y(j): where the cells are.
function inside(loops, nx, ny, x0, y0, rx, ry) {
  const m = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    const y = y0 + j * ry + 1e-5, cuts = [];
    for (const l of loops) for (let i = 0; i < l.length; i++) { const [ax, ay] = l[i], [bx, by] = l[(i + 1) % l.length]; if ((ay > y) !== (by > y)) cuts.push(ax + (bx - ax) * (y - ay) / (by - ay)); }
    cuts.sort((a, b) => a - b);
    for (let c = 0; c + 1 < cuts.length; c += 2) for (let i = Math.max(0, Math.ceil((cuts[c] - x0) / rx)), e = Math.min(nx - 1, Math.floor((cuts[c + 1] - x0) / rx)); i <= e; i++) m[j * nx + i] = 1;
  }
  return m;
}

export class Holding {
  // hold: { loops: the part's outline from above, thin: tabs and skins up to this thick }; fixtures: boxes, see fixtureBoxes() in app.js
  constructor(core, { loops, thin = 1 }, fixtures = []) {
    const { stock: s } = core, step = Math.max(1, Math.floor(CELL / core.res));
    this.core = core; this.step = step; this.thin = thin;
    this.nx = Math.ceil(core.nx / step); this.ny = Math.ceil(core.ny / step); this.rx = core.rx * step; this.ry = core.ry * step;
    this.part = inside(loops, this.nx, this.ny, s.xmin, s.ymin, this.rx, this.ry);
    // the part and a little round it
    const { nx, ny, part } = this, r = Math.ceil(NEAR / Math.min(this.rx, this.ry)), wide = this.near = new Uint8Array(nx * ny), row = new Uint8Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (part[j * nx + i]) row.fill(1, j * nx + Math.max(0, i - r), j * nx + Math.min(nx - 1, i + r) + 1);
    for (let j = 0; j < ny; j++) for (let q = Math.max(0, j - r); q <= Math.min(ny - 1, j + r); q++) for (let i = 0, a = j * nx, b = q * nx; i < nx; i++, a++, b++) if (row[b]) wide[a] = 1;
    this.grips = fixtures.filter(f => f.kind !== 'keep-out').map(f => ({
      i0: Math.floor((f.xmin - s.xmin) / this.rx) - 1, i1: Math.ceil((f.xmax - s.xmin) / this.rx) + 1, j0: Math.floor((f.ymin - s.ymin) / this.ry) - 1, j1: Math.ceil((f.ymax - s.ymin) / this.ry) + 1, lo: f.zbot, hi: f.ztop }));
    this.first = this.reach(false).area;
  }

  // Follows the material from the part. Returns the area of stock beside it that it hangs on to (mm²), and whether it gets to a clamp.
  reach(cutThin) {
    const { core, step, nx, ny, part, near } = this, { h, floor, stock: s } = core, n = nx * ny, seen = new Uint8Array(n), todo = new Int32Array(n);
    const at = k => ((k / nx) | 0) * step * core.nx + (k % nx) * step, top = k => h[at(k)], low = k => floor ? floor[at(k)] : s.zmin;
    let end = 0, cells = 0, gripped = false;
    const take = k => { seen[k] = 1; todo[end++] = k; };
    for (let k = 0; k < n; k++) if (part[k] && top(k) > low(k) + EPS) take(k);
    for (let q = 0; q < end; q++) {
      const k = todo[q], i = k % nx, j = (k / nx) | 0, t = top(k), f = low(k);
      if (!near[k]) cells++;
      if (!gripped) gripped = this.grips.some(g => i >= g.i0 && i <= g.i1 && j >= g.j0 && j <= g.j1 && t > g.lo - 0.1 && f < g.hi + 0.1);
      for (const o of [i ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx]) {
        if (o < 0 || o >= n || seen[o]) continue;
        const a = top(o), b = low(o); if (!(a > b + EPS) || Math.min(t, a) - Math.max(f, b) < 0.05) continue;
        if (cutThin && !part[o] && a - b <= this.thin) continue;
        take(o);
      }
    }
    return { area: cells * this.rx * this.ry, gripped };
  }

  // 'held'; 'thin': only tabs or a thin skin; 'free': nothing; 'none': there was never any stock round it to hold on to
  state() {
    if (this.first < 25) return 'none';
    const enough = r => r.gripped || r.area > Math.max(9, this.first * 0.03); // (a sliver that stays on the part holds nothing)
    if (!enough(this.reach(false))) return 'free';
    return enough(this.reach(true)) ? 'held' : 'thin';
  }
}

// Which moment to warn about, from the state at the start and after each operation.
// steps: [{ state, own }], own: the operation leaves its own tabs or skin on purpose; light: true for the ones that hardly push (chamfer, engraving)
export function holdIssue(start, steps) {
  if (start === 'none') return null;
  const free = steps.findIndex(s => s.state === 'free');
  if (start === 'free') return null; // cut loose before this job started: the user holds the part some other way
  const later = i => steps.slice(i + 1).filter(s => !s.light).length;
  if (free >= 0) return { state: 'free', at: free, later: later(free) };
  if (start === 'thin') return steps.some(s => !s.light) ? { state: 'thin', at: -1, later: later(-1) } : null;
  const thin = steps.findIndex(s => s.state === 'thin');
  return thin >= 0 && (later(thin) || !steps[thin].own) ? { state: 'thin', at: thin, later: later(thin) } : null;
}
