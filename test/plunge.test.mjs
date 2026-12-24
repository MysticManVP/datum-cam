// No straight-down cutting: replays every strategy on the test bracket and measures how much material each steep
// downward move bites into, and whether any rapid runs into material. End mills can't cut straight down (the centre of the tip barely moves), so they have to ramp.
// Run: node scripts/make-test-part.mjs && node test/plunge.test.mjs  (--list prints every case)
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { OPS, opDefaults } from '../public/js/ops.js';
import { DEFAULT_TOOLS } from '../public/js/tools.js';

if (!process.argv.some(a => a.startsWith('--part='))) { // the whole test: split over a few processes
  const N = Math.max(1, Math.min(5, os.cpus().length - 1));
  // a toolpath that never finishes must fail the test, not sit there filling the memory
  const codes = await Promise.all(Array.from({ length: N }, (_, i) => new Promise(r => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2), `--part=${i + 1}/${N}`], { stdio: 'inherit' });
    const t = setTimeout(() => { console.log(`FAIL part ${i + 1}/${N} did not finish in 4 minutes`); p.kill('SIGKILL'); }, 240000);
    p.on('exit', c => { clearTimeout(t); r(c); });
  })));
  console.log(codes.every(c => c === 0) ? `all ${N} parts passed` : `${codes.filter(c => c !== 0).length} of ${N} parts FAILED`);
  process.exit(codes.some(c => c !== 0) ? 1 : 0);
}
const list = process.argv.includes('--list');
const buf = fs.readFileSync('samples/test-bracket.stl'), n = buf.readUInt32LE(80), tris = new Float32Array(n * 9);
for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) tris[i * 9 + k] = buf.readFloatLE(84 + i * 50 + 12 + k * 4);
const bounds = { xmin: 0, ymin: 0, zmin: 0, xmax: 120, ymax: 80, zmax: 36 };
const machine = { maxFeedXY: 5000, maxFeedZ: 1500, rapid: 5000, minRPM: 8000, maxRPM: 24000, maxDOC: 3, maxDOCxD: 1, maxWOC: 6, maxSlotDepth: 1.5, maxSlotDepthxD: 0.5, maxToolDiameter: 12.7, rigidity: 'hobby', fixtureClearance: 3 };
let reply;
globalThis.self = { postMessage: m => { reply = m; } };
await import('../public/js/cam/worker.js');
const call = msg => { reply = null; self.onmessage({ data: { id: 1, ...msg } }); if (!reply.ok) throw new Error(reply.error.split('\n')[0]); return reply; };
call({ cmd: 'setModel', tris: new Float32Array(tris), bounds });

// Independent of the engine: its own fine stock grid, cut by a flat disc. Biggest bite = depth of material under the middle of
// the cutter (half its radius) removed by one drop: steep moves in a row that go less than half a radius sideways
// (following a steep surface down is not a drop). crash = depth of material a rapid runs into.
const RES = 0.4;
export function bites(m, tool, stock, before = null) {
  const R = tool.diameter / 2, nx = Math.ceil((stock.xmax - stock.xmin) / RES), ny = Math.ceil((stock.ymax - stock.ymin) / RES);
  const h = before || new Float32Array(nx * ny).fill(stock.zmax), core = R * 0.5;
  const disc = (x, y, r, f) => {
    const i0 = Math.max(0, Math.floor((x - r - stock.xmin) / RES)), i1 = Math.min(nx - 1, Math.ceil((x + r - stock.xmin) / RES));
    const j0 = Math.max(0, Math.floor((y - r - stock.ymin) / RES)), j1 = Math.min(ny - 1, Math.ceil((y + r - stock.ymin) / RES));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (Math.hypot(stock.xmin + (i + 0.5) * RES - x, stock.ymin + (j + 0.5) * RES - y) <= r) f(j * nx + i);
  };
  const out = { crash: 0, crashAt: null, max: 0, count: 0, at: null, h, minZ: Infinity };
  let p = null, run = 0, side = 0, at = null;
  const end = () => { if (run > 0.15 && side < R * 0.5) { out.count++; if (run > out.max) { out.max = run; out.at = at; } } run = side = 0; };
  for (let k = 0; k < m.length; k += 4) {
    if (m[k] === 4) continue;
    const t = m[k], q = [m[k + 1], m[k + 2], m[k + 3]];
    if (p) {
      const dxy = Math.hypot(q[0] - p[0], q[1] - p[1]), dz = p[2] - q[2];
      if (t !== 0) out.minZ = Math.min(out.minZ, q[2]);
      if (t === 0) { const s = Math.max(1, Math.ceil(dxy / 1)); for (let i = 0; i <= s; i++) { const f = i / s, z = p[2] + (q[2] - p[2]) * f; if (z < stock.zmax) disc(p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f, Math.max(0.2, R - 0.8), c => { if (h[c] - z > out.crash) { out.crash = h[c] - z; out.crashAt = q.map(v => +v.toFixed(2)); } }); } }
      if (dz > 0.02 && dz > dxy * Math.tan(20 * Math.PI / 180)) {
        side += dxy;
        let top = -Infinity; disc(q[0], q[1], core, c => { if (h[c] > top) top = h[c]; });
        run += Math.max(0, Math.min(top, p[2]) - q[2]);
        at = [t, ...q.map(v => +v.toFixed(2))];
      } else end();
      if (t !== 0) { const L = Math.hypot(dxy, dz), s = Math.max(1, Math.ceil(L / (RES * 0.9))); for (let i = 1; i <= s; i++) { const f = i / s, z = p[2] + (q[2] - p[2]) * f; disc(p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f, R, c => { if (z < h[c]) h[c] = z; }); } }
    }
    p = q;
  }
  end();
  return out;
}

const pick = type => type === 'tap' ? { id: 'tap5', number: 20, type: 'tap', diameter: 5, pitch: 0.8, flutes: 3, fluteLength: 12.5, shankDiameter: 5, material: 'HSS', name: 'M5×0.8 tap' } : type === 'thread' ? DEFAULT_TOOLS.find(t => t.id === 'T16') : type === 'face' ? DEFAULT_TOOLS.find(t => t.id === 'T1') : DEFAULT_TOOLS.find(t => OPS[type].tools.includes(t.type));
// drills and taps go straight down by design, bores and threads follow drilled holes, and pointed cutters have a tip that can
const ALLOWED = new Set(['drill', 'tap', 'bore', 'thread', 'chamfer2d', 'engrave', 'vcarve']);
const tight = { xmin: -2, ymin: -2, zmin: 0, xmax: 122, ymax: 82, zmax: 37 }, big = { xmin: -15, ymin: -15, zmin: 0, xmax: 135, ymax: 95, zmax: 38 };
const path = { path: [[20, 5], [60, 5], [60, 15]] };
const clamp = [{ xmin: 50, xmax: 65, ymin: -15, ymax: 3, zbot: 0, ztop: 45, kind: 'clamp', name: 'c' }];
const cases = Object.keys(OPS).filter(t => OPS[t].tools.length && !ALLOWED.has(t)).flatMap(type => [[type, {}, tight], [type, {}, big]]);
cases.push(['contour2d', { tabs: true }, big], ['contour2d', { tabs: true, side: 'all edges' }, tight], ['contour2d', { walls: 'Every level (stepped parts)' }, big], ['contour2d', { onionSkin: 0.5, finalThrough: true }, big],
  ['contour2d', { finishPasses: 2 }, big], ['contour2d', { springPasses: 0, stepdown: 1 }, big], ['contour2d', {}, big, clamp], ['adaptive', {}, big, clamp], ['pocket2d', { cornerRelief: 'dogbone' }, tight], ['contour2d', { rampAngle: 8 }, big], ['slot', { depth: 6 }, tight], ['trace', { depth: 4 }, tight]);

const FINISHING = new Set(['flat', 'horizontal', 'steepShallow', 'parallel', 'contour', 'scallop', 'pencil', 'ramp', 'spiral', 'radial', 'morphedSpiral', 'project']);

const only = process.argv.filter(a => a.startsWith('--only=')).flatMap(a => a.slice(7).split(','));
const [part, parts] = (process.argv.find(a => a.startsWith('--part=')) || '--part=1/1').slice(7).split('/').map(Number); // to run in parallel
let bad = 0, ran = 0;
const apply = (moves, tool, opts) => call({ cmd: 'stockApply', moves: new Float32Array(moves), tool, ...opts });
const cut = new Map(), roughed = new Map(); // stock key -> a roughing toolpath, which finishing operations follow as in a real job
const roughMoves = stock => {
  if (!roughed.has(stock)) { const tool = DEFAULT_TOOLS.find(t => t.id === 'T1'); call({ cmd: 'stockReset', stock }); roughed.set(stock, apply(call({ cmd: 'generate', op: { type: 'adaptive', params: { ...opDefaults('adaptive'), radialLeave: 0.3, axialLeave: 0.2 } }, tool, machine, stock, fixtures: [] }).moves, tool, { trim: true, ramp: 3 }).moves); }
  return roughed.get(stock);
};
for (const [ci, [type, extra, stock, fixtures = []]] of cases.entries()) {
  if ((only.length && !only.includes(type)) || ci % parts !== part - 1) continue;
  ran++;
  const tool = pick(type), params = { ...opDefaults(type), ...(['slot', 'trace', 'project'].includes(type) ? path : {}), ...extra };
  const name = `${type} ${JSON.stringify(extra)}${stock === big ? ' big stock' : ''}${fixtures.length ? ' clamp' : ''}`;
  const t0 = performance.now();
  try {
    const before = FINISHING.has(type) ? roughMoves(stock) : null, T1 = DEFAULT_TOOLS.find(t => t.id === 'T1');
    const raw = call({ cmd: 'generate', op: { type, params }, tool, machine, stock, fixtures }).moves;
    call({ cmd: 'stockReset', stock }); if (before) apply(before, T1, { trim: false });
    const t1 = performance.now(), r = apply(raw, tool, { trim: !FINISHING.has(type), ramp: params.rampAngle || 3 });
    const h = () => { if (!before) return null; if (!cut.has(stock)) cut.set(stock, bites(before, T1, stock).h); return cut.get(stock).slice(); };
    const t2 = performance.now(), b = bites(r.moves, tool, stock, h()), fail = b.max > (tool.type === 'ball' ? 0.4 : 0.2) || b.crash > 0.2;
    if (fail) bad++;
    if (fail || list) console.log(`${fail ? 'FAIL' : 'ok  '} ${name}: straight-down bite ${b.max.toFixed(2)} mm ×${b.count}${b.at ? ' at ' + JSON.stringify(b.at) : ''} ; rapid into material ${b.crash.toFixed(2)}${b.crash > 0.2 ? ' at ' + JSON.stringify(b.crashAt) : ''} (${r.ramped} ramps added, ${r.skipped} skipped; engine ${Math.round(t1 - t0)} + ${Math.round(t2 - t1)} ms)`);
  } catch (e) { bad++; console.log(`FAIL ${name}: ${e.message}`); }
}
console.log(bad ? `${bad} of ${ran} cases cut straight down or hit material at rapid speed` : `plunge tests passed (${ran} cases)`);
process.exit(bad ? 1 : 0);
