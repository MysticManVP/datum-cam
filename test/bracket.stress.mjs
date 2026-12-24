// Stress test on the harder test part (scripts/make-test-part.mjs): every strategy with default settings,
// run through the real worker code, then checked for bad numbers, gouges into the finished part,
// rapids through the part and run time.
// Run: node scripts/make-test-part.mjs && node test/bracket.stress.mjs  (add --verbose for every warning)
import fs from 'node:fs';
import { buildHeightmap, sample, NEG } from '../public/js/cam/field.js';
import { OPS, opDefaults } from '../public/js/ops.js';
import { DEFAULT_TOOLS } from '../public/js/tools.js';

const verbose = process.argv.includes('--verbose');
// --only=type[,type]  --set key=value (repeatable)  --tool=T3   to look at one case closely
const arg = k => process.argv.filter(a => a.startsWith(`--${k}=`)).map(a => a.slice(k.length + 3));
const only = arg('only').flatMap(a => a.split(',')), sets = Object.fromEntries(arg('set').map(a => a.split('=')).map(([k, v]) => [k, isNaN(+v) ? v : +v])), toolArg = arg('tool')[0];
if (!fs.existsSync('samples/test-bracket.stl')) { console.error('Run node scripts/make-test-part.mjs first'); process.exit(1); }
const buf = fs.readFileSync('samples/test-bracket.stl'), n = buf.readUInt32LE(80);
const tris = new Float32Array(n * 9);
for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) tris[i * 9 + k] = buf.readFloatLE(84 + i * 50 + 12 + k * 4);
const bounds = { xmin: 0, ymin: 0, zmin: 0, xmax: 120, ymax: 80, zmax: 36 };
const stock = { xmin: -2, ymin: -2, zmin: 0, xmax: 122, ymax: 82, zmax: 37 };
const machine = { maxFeedXY: 5000, maxFeedZ: 1500, rapid: 5000, minRPM: 8000, maxRPM: 24000, maxDOC: 3, maxDOCxD: 1, maxWOC: 6, maxSlotDepth: 1.5, maxSlotDepthxD: 0.5, maxToolDiameter: 12.7, rigidity: 'hobby', fixtureClearance: 3 };

// the worker, driven in-process
let reply;
globalThis.self = { postMessage: m => { reply = m; } };
await import('../public/js/cam/worker.js');
const call = msg => { reply = null; self.onmessage({ data: { id: 1, ...msg } }); if (!reply.ok) throw new Error(reply.error.split('\n')[0]); return reply; };
call({ cmd: 'setModel', tris: new Float32Array(tris), bounds });
const { summary } = call({ cmd: 'analyze', stock });
console.log(`part: ${summary.holes.length} holes (${[...new Set(summary.holes.map(h => h.diameter))].join(', ')} mm), ${summary.enclosedPockets.length} pockets, flats at ${summary.flatLevels.map(f => f.z).join(', ')}`);

// finished-part heights for the gouge check
const Hp = buildHeightmap(tris, { xmin: -15, ymin: -15, xmax: 135, ymax: 95 }, 0.1);
const partAt = (x, y) => { const v = sample(Hp, x, y); return v <= NEG ? -Infinity : v; };
const INTENDED = new Set(['chamfer2d', 'engrave', 'vcarve', 'trace', 'slot', 'project', 'thread', 'drill', 'bore', 'circular', 'tap']);
function toolSurface(tool, d) { // height of the cutter's surface above its tip, d mm from its axis (null outside)
  const R = tool.diameter / 2; if (d > R) return null;
  if (tool.type === 'ball') return R - Math.sqrt(Math.max(0, R * R - d * d));
  if (tool.type === 'bull') { const rc = tool.cornerRadius || 0, ds = Math.max(0, d - (R - rc)); return rc - Math.sqrt(Math.max(0, rc * rc - ds * ds)); }
  if (['vbit', 'chamfer', 'spot', 'drill'].includes(tool.type)) return Math.max(0, d - (tool.tipDiameter || 0) / 2) / Math.tan((tool.angle || 90) * Math.PI / 360);
  return 0;
}
const ring = [0, 0.35, 0.7, 0.9].flatMap(f => f === 0 ? [[0, 0]] : Array.from({ length: 16 }, (_, k) => [f * Math.cos(k * Math.PI / 8), f * Math.sin(k * Math.PI / 8)]));
// intended: the operation cuts into the part on purpose (holes, chamfers, engraving), so only sideways rapids count
function checkMoves(m, tool, intended) {
  let nan = 0, gouge = 0, rapidHit = 0, outside = 0, cutLen = 0, prev = null, gougeAt = null, rapidAt = null;
  const R = tool.diameter / 2;
  for (let i = 0; i < m.length; i += 4) {
    const t = m[i]; if (t === 4) continue;
    const p = [m[i + 1], m[i + 2], m[i + 3]];
    if (!p.every(Number.isFinite)) { nan++; continue; }
    if (p[0] < stock.xmin - 40 || p[0] > stock.xmax + 40 || p[1] < stock.ymin - 40 || p[1] > stock.ymax + 40) outside++;
    if (prev) {
      const L = Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]);
      if (t !== 0) cutLen += L;
      const steps = Math.max(1, Math.ceil(L / 0.25));
      for (let s = 1; s <= steps; s++) {
        const f = s / steps, cx = prev[0] + (p[0] - prev[0]) * f, cy = prev[1] + (p[1] - prev[1]) * f, cz = prev[2] + (p[2] - prev[2]) * f;
        for (const [ux, uy] of ring) {
          const top = partAt(cx + ux * R, cy + uy * R); if (top === -Infinity) continue;
          const over = top - (cz + toolSurface(tool, Math.hypot(ux, uy) * R));
          if (t === 0 && intended && p[0] === prev[0] && p[1] === prev[1]) continue; // retract out of its own cut
          if (t === 0) { if (over > rapidHit) { rapidHit = over; rapidAt = [cx, cy, cz, p[0] === prev[0] && p[1] === prev[1] ? 'vertical' : 'sideways']; } }
          else if (over > gouge) { gouge = over; gougeAt = [cx, cy, cz, top, t, prev.map(v => +v.toFixed(2)), p.map(v => +v.toFixed(2))]; }
        }
      }
    }
    prev = p;
  }
  return { nan, gouge, rapidHit, outside, cutLen, gougeAt, rapidAt };
}

const pickTool = type => {
  const ok = OPS[type].tools;
  if (type === 'tap') return { id: 'tap5', number: 20, type: 'tap', diameter: 5, pitch: 0.8, flutes: 3, fluteLength: 12.5, shankDiameter: 5, material: 'HSS', name: 'M5×0.8 tap' }; // M5: tap drill 4.2
  if (type === 'face') return DEFAULT_TOOLS.find(t => t.id === 'T1');
  if (type === 'thread') return DEFAULT_TOOLS.find(t => t.id === 'T16'); // fits the Ø4.2 (M5) holes
  return DEFAULT_TOOLS.find(t => ok.includes(t.type));
};
const rows = [];
let problems = 0;
for (const type of Object.keys(OPS)) {
  if (!OPS[type].tools.length || (only.length && !only.includes(type))) continue;
  const tool = toolArg ? DEFAULT_TOOLS.find(t => t.id === toolArg) : pickTool(type);
  const params = { ...opDefaults(type), ...sets };
  if (type === 'project' || type === 'trace' || type === 'slot') params.path = [[20, 5], [60, 5], [60, 15]]; // needs picked points
  const t0 = performance.now();
  let r;
  try { r = call({ cmd: 'generate', op: { type, params }, tool, machine, stock, fixtures: [] }); }
  catch (e) {
    const expected = type === 'tap' && /can’t tap/.test(e.message); // an 8000 rpm minimum spindle can't tap safely
    rows.push({ type, tool: tool.name, error: (expected ? '(expected) ' : '') + e.message.slice(0, 60) });
    if (!expected) problems++;
    continue;
  }
  const ms = performance.now() - t0;
  const intended = INTENDED.has(type);
  const c = checkMoves(r.moves, tool, intended);
  const bad = c.nan || c.outside || c.rapidHit > 0.05 || (!intended && c.gouge > 0.1) || !r.moves.length;
  if (bad) problems++;
  rows.push({ type, tool: tool.name, ms: Math.round(ms), moves: r.moves.length / 4, cutM: (c.cutLen / 1000).toFixed(2),
    gouge: intended ? '(intended)' : c.gouge.toFixed(3), rapid: c.rapidHit > 0 ? c.rapidHit.toFixed(3) : '0', nan: c.nan, warn: r.warnings?.length || 0, flag: bad ? '✗' : '' });
  if (verbose && r.warnings?.length) console.log(`  ${type}: ${r.warnings.join(' | ')}`);
  if (bad && c.gougeAt) console.log(`  ${type}: worst gouge ${c.gouge.toFixed(3)} at X${c.gougeAt[0].toFixed(2)} Y${c.gougeAt[1].toFixed(2)} tip Z${c.gougeAt[2].toFixed(2)} (part top ${c.gougeAt[3].toFixed(2)}) on move type ${c.gougeAt[4]} ${JSON.stringify(c.gougeAt[5])} -> ${JSON.stringify(c.gougeAt[6])}`);
  if (bad && c.rapidAt) console.log(`  ${type}: worst rapid ${c.rapidHit.toFixed(3)} at X${c.rapidAt[0].toFixed(2)} Y${c.rapidAt[1].toFixed(2)} Z${c.rapidAt[2].toFixed(2)} (${c.rapidAt[3]})`);
}
console.table(rows);
console.log(problems ? `${problems} operation(s) need a look` : 'all strategies clean on the test bracket');
process.exit(problems ? 1 : 0);
