// Simulation worker: cuts the stock and builds its display mesh off the page's thread, so the app never freezes.
//  -> { cmd: 'model', tris }                 the part (kept for later runs)
//  -> { cmd: 'run', id, job, view }          simulate a whole job; answers 'progress', then 'result' (with the finished stock if view)
//  -> { cmd: 'seek', id, t, ms, applied, n, edges, compare }  show the stock at time t; answers 'patch' with what changed.
//        ms: stop after about this long (the patch says how far it got); n: echoed back;
//        applied: number of the last patch shown, if later ones were thrown away
//  -> { cmd: 'stop' }                        forget the job and free its memory
import { SimJob } from './simjob.js';
import { buildChunk, buildWalls } from './stockmesh.js';
import { extractSimEdges } from '../display/simedges.js';

let tris = null, job = null, id = 0, runs = 0;
let seq = 0, sent = null;                  // sent[chunk]: number of the last patch that had it
const starts = new Map();                  // carried-over stock by job.carryKey, so an unchanged job does not redo it
let compare = false, wasDone = true, edgesAt = -1e9, edgesCost = 0, edgesStale = true;

const pause = (() => { const c = new MessageChannel(); let go; c.port1.onmessage = () => go(); return () => new Promise(r => { go = r; c.port2.postMessage(0); }); })();
const fail = (what, err) => self.postMessage({ type: 'error', id: what, error: err.message || String(err) });

// Everything that changed since the last patch, as transferable arrays. edges: 'now' or 'soon' (at most a tenth of the time).
function patch(edges, n = 0) {
  const { core, tl } = job, pose = tl.poseAt(job.t), done = job.idx >= tl.length, give = [];
  // tool: where it is and which operation (entry) is cutting
  const out = { type: 'patch', id, n, seq: ++seq, t: job.t, tool: pose && { ei: tl.ei[pose.k], p: pose.p }, chunks: [], walls: null, edges: null };
  if (compare && done !== wasDone) core.dirty.fill(1);
  wasDone = done;
  // leftover colours are measured on the finished stock; anywhere else, use the plain height difference
  const opts = { partZ: job.partZ, intended: job.intended, compare, excess: done ? job.excess : null };
  let border = false;
  for (let b = 0; b < core.cy; b++) for (let a = 0; a < core.cx; a++) {
    const q = b * core.cx + a;
    if (!core.dirty[q]) continue;
    core.dirty[q] = 0; sent[q] = seq;
    const c = buildChunk(core, a, b, opts);
    out.chunks.push(c);
    if (!c.empty) { give.push(c.pos.buffer, c.nor.buffer, c.col.buffer, c.idx.buffer); if (c.under) give.push(c.under.buffer); }
    if (a === 0 || b === 0 || a === core.cx - 1 || b === core.cy - 1) border = true;
  }
  if (border) { const w = out.walls = buildWalls(core, opts); give.push(w.pos.buffer, w.nor.buffer, w.col.buffer, w.idx.buffer); }
  if (out.chunks.length) edgesStale = true;
  const now = performance.now();
  if (edgesStale && (edges === 'now' || now - edgesAt > Math.max(400, 10 * edgesCost))) {
    const { stock: s } = core;
    out.edges = extractSimEdges(core.h, core.nx, core.ny, s.xmin, s.ymin, core.rx, core.ry, { zmin: s.zmin, zmax: s.zmax, offX: core.dx, offY: core.dy });
    give.push(out.edges.buffer);
    edgesAt = performance.now(); edgesCost = edgesAt - now; edgesStale = false;
  }
  self.postMessage(out, give);
}

async function run(m) {
  const mine = ++runs, stale = () => mine !== runs;
  job = null; id = m.id;
  await pause(); if (stale()) return;
  const key = m.job.carryKey, j = new SimJob(m.job, tris, key ? starts.get(key) : undefined);
  if (key) { starts.delete(key); starts.set(key, j.start); if (starts.size > 2) starts.delete(starts.keys().next().value); } // the view and the plan check
  j.runBefore();
  let told = 0;
  while (!j.run(30)) {
    if (performance.now() - told > 100) { told = performance.now(); self.postMessage({ type: 'progress', id: m.id, fraction: j.idx / Math.max(1, j.tl.length) }); }
    await pause(); if (stale()) return;
  }
  const report = j.report();
  self.postMessage({ type: 'result', id: m.id, report, total: j.tl.total, moves: j.tl.length });
  if (!m.view) return;
  job = j; compare = !!m.compare;
  sent = new Int32Array(j.core.cx * j.core.cy); j.core.dirty.fill(1); edgesStale = true;
  patch('now');
}

self.onmessage = e => {
  const m = e.data;
  try {
    if (m.cmd === 'model') tris = m.tris;
    else if (m.cmd === 'run') run(m).catch(err => fail(m.id, err));
    else if (m.cmd === 'stop') { runs++; job = null; }
    else if (job && m.id === id) {
      if (m.cmd === 'seek') {
        // the page dropped patches it had not shown yet: send those chunks again
        if (m.applied != null) { for (let q = 0; q < sent.length; q++) if (sent[q] > m.applied) job.core.dirty[q] = 1; edgesStale = true; }
        if (m.compare != null && m.compare !== compare) { compare = m.compare; job.core.dirty.fill(1); }
        const at = job.seek(m.t, m.ms);
        patch(m.edges === 'now' && at >= Math.min(m.t, job.tl.total) - 1e-9 ? 'now' : 'soon', m.n);
      }
    }
  } catch (err) { fail(m.id, err); }
};
