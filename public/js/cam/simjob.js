// One simulated job: cuts the stock along the toolpaths, notes every conflict on the way, and keeps checkpoints so that
// any moment of the job can be shown quickly afterwards. Runs in the simulation worker; no DOM, so Node can test it.
import { StockCore, Timeline, checkpointBytes } from './stockcore.js';
import { buildHeightmap, sample, NEG } from './field.js';
import { leftoverReport, leftoverSpots } from './leftover.js';
import { sweptBox } from '../checks.js';
import { carryStart, cutMoves } from './carryover.js';
import { holderGeom } from '../tools.js';
import { Holding, holdIssue } from './holding.js';

const LIGHT = new Set(['chamfer2d', 'engrave', 'trace', 'vcarve']); // these hardly push the part
const INTENDED_CUT = new Set(['chamfer2d', 'engrave', 'vcarve', 'trace', 'slot', 'project', 'thread', 'drill', 'spot', 'bore', 'circular']);

export class SimJob {
  // job: { stock, entries: [{ op: { id, type, name }, tool, moves, feeds, seconds }], before: [{ tool, moves }], rapid, fixtures, spindle,
  //        maxCells, memory (bytes for checkpoints, 0 = none), spots (true: also say where leftover stock is),
  //        hold: { loops, thin }: also find out when nothing holds the part any more (see holding.js),
  //        carry: earlier setups' cuts (see carryover.js) }; tris: the part's triangles in setup coordinates
  // start: the carried-over stock, when it was already worked out for the same job
  constructor(job, tris, start) {
    this.job = job;
    this.tl = new Timeline(job.entries, job.rapid);
    const core = this.core = new StockCore(job.stock, job.maxCells);
    this.start = start !== undefined ? start : job.carry?.length ? carryStart(core, job.carry, job.maxCells) : null;
    if (this.start) core.start(this.start.top, this.start.floor, this.start.walls);
    this.types = job.entries.map(e => INTENDED_CUT.has(e.op.type));
    // (what an earlier setup cut into the part, a chamfer say, is not this job's gouge)
    this.intended = k => { const e = core.owner[k]; return e >= 0 ? this.types[e] : !!this.start && this.partZ[k] - core.h[k] > 0.05; };
    this.idx = 0; this.ei = -1; this.t = 0;
    this.clamps = []; this.holder = []; this.shank = []; this.seen = new Set();
    this.points = []; this.quantum = 4e7; this.nextPoint = 0;
    this.holding = null; this.steps = [];
    this.partZ = this.partRaw = null; // (nothing to compare when nothing is cut: only the starting stock is shown)
    if (job.entries.length) this.partHeights(tris);
  }

  // Part height under each cell, exact (partRaw) and as the minimum within ~0.4 mm (partZ): small sideways differences at
  // vertical walls (mesh facets, grid steps) are not reported as gouges.
  partHeights(tris) {
    const { core: { nx, ny, rx, ry, stock: s } } = this;
    const H = buildHeightmap(tris, { xmin: s.xmin - 1, ymin: s.ymin - 1, xmax: s.xmax + 1, ymax: s.ymax + 1 }, Math.max(0.1, rx));
    const raw = new Float32Array(nx * ny), tmp = new Float32Array(nx * ny), out = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const v = sample(H, s.xmin + i * rx, s.ymin + j * ry); raw[j * nx + i] = v <= NEG ? -Infinity : v; }
    const rad = Math.max(2, Math.ceil(0.4 / Math.min(rx, ry)));
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { let m = Infinity; for (let e = Math.min(nx - 1, i + rad), q = Math.max(0, i - rad); q <= e; q++) { const v = raw[j * nx + q]; if (v < m) m = v; } tmp[j * nx + i] = m; }
    out.fill(Infinity);
    for (let j = 0; j < ny; j++) for (let e = Math.min(ny - 1, j + rad), q = Math.max(0, j - rad); q <= e; q++) for (let i = 0, a = j * nx, b = q * nx; i < nx; i++, a++, b++) if (tmp[b] < out[a]) out[a] = tmp[b];
    this.partRaw = raw; this.partZ = out; this.partRes = H.res;
  }

  // Cut the stock left by operations before the simulated ones.
  runBefore() {
    cutMoves(this.core, this.job.before);
  }

  _tool(ei) { this.ei = ei; this.core.cur = ei; this.core.setTool(this.job.entries[ei].tool); }

  // ---- the full run. Call until it returns true; each call works for about `ms`.
  run(ms = 30) {
    const { tl, core } = this, end = performance.now() + ms;
    if (!this.holding && this.job.hold?.loops.length) { this.holding = new Holding(core, this.job.hold, this.job.fixtures); this.held0 = this.holding.state(); }
    while (this.idx < tl.length) {
      if (this.job.memory && core.work >= this.nextPoint) this._point();
      const s = tl.seg(this.idx);
      if (s.ei !== this.ei) { this._held(); this._tool(s.ei); }
      if (!s.dwell) {
        if (s.cut) core.segment(s.a, s.b); else core.last = null;
        this._check(s, this.job.entries[s.ei]); // rapids too: a rapid through a clamp is the worst crash
      }
      this.idx++;
      if ((this.idx & 15) === 0 && performance.now() > end) return false;
    }
    this.t = tl.total; this._held();
    if (this.job.memory) this._point();
    return true;
  }
  // An operation is done: is the part still held?
  _held() {
    if (!this.holding || this.ei < 0 || this.held0 === 'none') return;
    const { op } = this.job.entries[this.ei];
    this.steps.push({ state: this.holding.state(), own: !!op.tabs, light: LIGHT.has(op.type), opId: op.id, t: this.idx ? this.tl.t1[this.idx - 1] : 0 });
  }
  _point() {
    this.points.push({ idx: this.idx, tiles: this.core.checkpoint() });
    // over the memory limit: keep every other checkpoint and take them half as often
    while (this.points.length > 3 && checkpointBytes(this.points) > this.job.memory) {
      this.points = this.points.filter((_, i, a) => i % 2 === 0 || i === a.length - 1);
      this.quantum *= 2;
    }
    this.nextPoint = this.core.work + this.quantum;
  }

  // ---- show the stock as it is at time t. Works for up to `ms` and returns the time reached.
  seek(t, ms = Infinity) {
    const { tl, core, points } = this, last = tl.length - 1, end = t >= tl.total ? tl.length : tl.indexAt(t), stop = performance.now() + ms;
    // jump to the nearest checkpoint when going back, or when it saves work going forward
    let p = null;
    for (const c of points) if (c.idx <= end) p = c; else break;
    if (p && (t < this.t || p.idx > this.idx)) { core.restore(p.tiles); this.idx = p.idx; this.ei = -1; }
    while (this.idx < end) {
      const s = tl.seg(this.idx);
      if (s.ei !== this.ei) this._tool(s.ei);
      if (s.cut) core.segment(s.a, s.b); else core.last = null;
      this.idx++;
      if ((this.idx & 15) === 0 && this.idx < end && performance.now() > stop) return this.t = tl.t0[Math.min(last, this.idx)];
    }
    if (end < tl.length) { // part way along this move
      const s = tl.seg(end);
      if (s.ei !== this.ei) this._tool(s.ei);
      if (s.cut) {
        const f = Math.max(0, Math.min(1, (t - s.t0) / Math.max(1e-9, s.t1 - s.t0)));
        core.segment(s.a, [0, 1, 2].map(q => s.a[q] + (s.b[q] - s.a[q]) * f));
        core.last = null; // the move starts over from s.a next time
      }
    }
    return this.t = Math.min(t, tl.total);
  }

  // Collision checks: clamps / keep-out zones, and the holder / shank against the live stock and clamps.
  _check(s, e) {
    const { tool } = e, { core, seen, job } = this;
    if (!tool) return;
    const R = tool.diameter / 2, [x, y, z] = s.b, fixtures = job.fixtures || [];
    for (const f of fixtures) {
      const at = sweptBox(s.a, s.b, f, R); // anywhere along the move, not just where it ends
      if (at === null) continue;
      const key = `c${e.op.id}${f.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const [hx, hy, hz] = [0, 1, 2].map(i => s.a[i] + at * (s.b[i] - s.a[i]));
      this.clamps.push({ opId: e.op.id, name: f.name, t: s.t0 + at * (s.t1 - s.t0), x: hx, y: hy, z: hz });
    }
    const g = e.geom || (e.geom = holderGeom(tool, job.spindle));
    const ring = r => {
      let m = core.heightAt(x, y);
      const n = Math.max(8, Math.ceil(r)); // samples at most ~6 mm apart around a wide spindle
      for (let k = 0; k < n; k++) { const a = k * 2 * Math.PI / n; m = Math.max(m, core.heightAt(x + r * Math.cos(a), y + r * Math.sin(a))); }
      return m;
    };
    let hit = null;
    for (const p of g.steps) { // the collet nut or holder first, then the wider spindle above it
      const face = g.stickout + p.z, top = g.stickout + p.top;
      if (z + face - 0.5 < core.stock.zmax) { const m = ring(p.r); if (m > z + face - 0.5) hit = { max: m - p.z }; }
      // against clamps, along the whole move: this step spans tip Z + face (less 0.5) up to its top
      if (!hit) for (const f of fixtures) if (sweptBox(s.a, s.b, f, p.r, f.zbot - top, f.ztop - face + 0.5) !== null) { hit = { max: f.ztop - p.z, clamp: f.name }; break; }
      if (hit) break;
    }
    if (hit) {
      const key = `h${e.op.id}`;
      if (!seen.has(key)) { seen.add(key); this.holder.push({ opId: e.op.id, t: s.t1, x, y, needed: Math.ceil(hit.max - z + 2), clamp: hit.clamp, tool }); }
      return;
    }
    // shank band (above the flutes, below the holder): only matters when the shank is fatter than the cutter
    if (g.shankD > tool.diameter + 0.01 && g.shankLength > 0.5) {
      const m = ring(g.shankD / 2);
      if (m > z + g.fluteLength + 0.5 && m - z > g.fluteLength + 0.5) {
        const key = `s${e.op.id}`;
        if (!seen.has(key)) { seen.add(key); this.shank.push({ opId: e.op.id, t: s.t1, depth: m - z, flute: g.fluteLength }); }
      }
    }
  }

  // Findings of the finished job (call after run() is done).
  report() {
    if (!this.job.entries.length) return { gouges: new Map(), clamps: [], holder: [], shank: [], leftover: { walls: { maxMm: 0, cells: 0 }, floors: { maxMm: 0, cells: 0 } }, spots: null, timing: { cut: 0, rapid: 0, dwell: 0 }, resolution: this.core.res };
    const { core, partZ, tl, job } = this, { nx, ny, rx, ry, stock } = core, gouges = new Map();
    for (let k = 0; k < core.h.length; k++) {
      const d = partZ[k] - (core.floor ? Math.max(core.h[k], core.floor[k]) : core.h[k]); // nothing was below the floor to cut
      if (!(d > 0.08)) continue;
      const ei = core.owner[k];
      if (ei < 0 || this.types[ei]) continue; // chamfers, engraving, V-carving, threads cut into the part on purpose
      const { id } = job.entries[ei].op;
      const g = gouges.get(id) || { cells: 0, depth: 0, x: 0, y: 0, t: tl.t0[tl.ei.indexOf(ei)] ?? 0 };
      g.cells++;
      if (d > g.depth) { g.depth = d; g.x = stock.xmin + (k % nx) * rx; g.y = stock.ymin + Math.floor(k / nx) * ry; }
      gouges.set(id, g);
    }
    // ignore single-cell specks (grid noise along sharp edges)
    for (const [id, g] of gouges) if (g.cells < 3 && g.depth < 0.3) gouges.delete(id);
    // material still standing above the finished part (walls / floors), measured against the exact part heights
    // (partZ is shrunk 0.4 mm for gouge tolerance and would read wall tops as leftover)
    const { walls, floors, excess, mask } = leftoverReport({ h: core.h, partZ: this.partRaw, nx, ny, res: core.res, edge: Math.max(rx, this.partRes || 0), intended: this.intended });
    this.excess = excess;
    const spots = job.spots ? leftoverSpots({ mask, excess, h: core.h, partZ: this.partRaw, nx, ny, rx, ry, xmin: stock.xmin, ymin: stock.ymin }) : null;
    const timing = { cut: 0, rapid: 0, dwell: 0 };
    for (let k = 0; k < tl.length; k++) timing[tl.pi[k] < 0 ? 'dwell' : job.entries[tl.ei[k]].moves[tl.mi[k]] !== 0 ? 'cut' : 'rapid'] += tl.t1[k] - tl.t0[k];
    const loose = holdIssue(this.held0 || 'none', this.steps), step = loose && this.steps[Math.max(0, loose.at)], hold = loose && { state: loose.state, later: loose.later, start: loose.at < 0, opId: step.opId, t: loose.at < 0 ? 0 : step.t };
    return { gouges, hold, clamps: this.clamps, holder: this.holder, shank: this.shank, leftover: { walls, floors }, spots, timing, resolution: core.res };
  }
}
