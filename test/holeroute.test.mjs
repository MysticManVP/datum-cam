// Hole route shortening: never longer, same holes, first and last hole kept.
// Run: node test/holeroute.test.mjs
import assert from 'node:assert/strict';
import { shortenHoleRoute } from '../public/js/cam/strategies.js';

const square = [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 }];
assert.deepEqual(shortenHoleRoute(square), [square[0], square[2], square[1], square[3]], 'uncrosses a square');
const length = r => r.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - r[i].x, p.y - r[i].y), 0);
for (let size = 0; size < 60; size++) {
  const input = Array.from({ length: size }, (_, i) => ({ x: Math.sin(17 * i), y: Math.cos(i) }));
  const output = shortenHoleRoute(input);
  assert.ok(length(output) <= length(input) + 1e-8, `never longer (${size} holes)`);
  assert.deepEqual(new Set(output), new Set(input), `same holes (${size})`);
  assert.equal(output[0], input[0]); assert.equal(output.at(-1), input.at(-1));
}
const grid = Array.from({ length: 2000 }, (_, i) => ({ x: (i * 7919) % 97, y: (i * 104729) % 89 }));
const t0 = performance.now(); const g = shortenHoleRoute(grid); const ms = performance.now() - t0;
assert.ok(length(g) <= length(grid) && ms < 2000, `2000 holes in ${ms.toFixed(0)} ms`);
console.log(`hole route tests passed (2000 holes: ${length(grid).toFixed(0)} -> ${length(g).toFixed(0)} mm in ${ms.toFixed(0)} ms)`);
