// The quick way of lowering the stock under a cutter (field.js, stamper) must give exactly what looking at every cell gives.
import assert from 'node:assert/strict';
import { stamper, toolProfile, NEG } from '../public/js/cam/field.js';

let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const grid = () => ({ nx: 90, ny: 70, x0: -3, y0: 2, res: 0.31, data: new Float32Array(90 * 70).fill(10) });
const foot = (tool, res) => { const R = tool.diameter / 2, p = toolProfile(tool), n = Math.ceil(R / res), o = []; for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) { const r = Math.hypot(i, j) * res; if (r <= R) o.push(i, j, p(r)); } return o; };
const every = (g, fp, under) => (x, y, z) => {
  const ci = Math.round((x - g.x0) / g.res), cj = Math.round((y - g.y0) / g.res);
  for (let k = 0; k < fp.length; k += 3) {
    const i = ci + fp[k], j = cj + fp[k + 1]; if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) continue;
    const q = j * g.nx + i, h = z + fp[k + 2]; if (h < g.data[q]) g.data[q] = under && h <= under[q] + 1e-3 ? NEG : h;
  }
};
let stamps = 0;
for (const tool of [{ type: 'flat', diameter: 6 }, { type: 'ball', diameter: 6 }, { type: 'bull', diameter: 8, cornerRadius: 1 }, { type: 'spot', diameter: 6, angle: 90 }, { type: 'flat', diameter: 0.4 }]) for (const below of [false, true]) {
  const a = grid(), b = grid(), under = below ? Float32Array.from(a.data, () => rnd() * 6) : null, fp = foot(tool, a.res), quick = stamper(a, fp, under), slow = every(b, fp, under);
  let x = 5, y = 8, z = 9;
  for (let k = 0; k < 4000; k++) { // short steps like a toolpath, up and down, over the edge now and then, and jumps
    if (rnd() < 0.03) { x = -6 + rnd() * 34; y = rnd() * 26; } else { x += (rnd() - 0.5) * 0.5; y += (rnd() - 0.5) * 0.5; }
    if (rnd() < 0.3) z = Math.min(12, Math.max(0, z + (rnd() - 0.55)));
    quick(x, y, z); slow(x, y, z); stamps++;
  }
  assert.deepEqual(a.data, b.data, `${tool.type} Ø${tool.diameter}${below ? ' with stock open below' : ''}`);
}
console.log(`stamper tests passed (${stamps} stamps, all the same as checking every cell)`);
