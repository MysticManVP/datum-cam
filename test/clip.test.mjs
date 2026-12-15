// clipPolyline: trimming a closed loop must never join two pieces that aren't next to each other
// (that cut straight across the part: a 0.28 mm gouge on a dome with Steep and Shallow).
// Run: node test/clip.test.mjs
import assert from 'node:assert/strict';
import { clipPolyline } from '../public/js/cam/field.js';

const loop = Array.from({ length: 40 }, (_, i) => { const a = 2 * Math.PI * i / 40; return [10 * Math.cos(a), 10 * Math.sin(a)]; });
const clipWith = idx => { const s = new Set(idx); return clipPolyline(loop, (x, y) => s.has(loop.findIndex(p => p[0] === x && p[1] === y)), true); };
const maxJump = runs => Math.max(0, ...runs.flatMap(r => r.pts.slice(1).map((p, i) => Math.hypot(p[0] - r.pts[i][0], p[1] - r.pts[i][1]))));
const step = Math.hypot(loop[1][0] - loop[0][0], loop[1][1] - loop[0][1]) + 1e-9;
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);

// a lone kept point at the start: dropped, and nothing joined across the gap
let r = clipWith([0, ...range(20, 30)]);
assert.ok(maxJump(r) <= step, 'lone start point'); assert.equal(r.length, 1);
// a lone kept point at the end
r = clipWith([...range(5, 15), 39]);
assert.ok(maxJump(r) <= step, 'lone end point'); assert.equal(r.length, 1);
// a real wrap-around: the end piece continues into the start piece
r = clipWith([...range(0, 5), ...range(15, 20), ...range(34, 39)]);
assert.equal(r.length, 2); assert.ok(maxJump(r) <= step, 'wrap-around join');
assert.equal(r.find(x => x.pts.length === 12).pts[0], loop[34]);
// everything kept: still a closed loop
r = clipWith(range(0, 39)); assert.equal(r.length, 1); assert.equal(r[0].closed, true);
// open polylines never wrap
r = clipPolyline(loop, (x, y) => x > 0, false); assert.ok(r.every(x => !x.closed)); assert.ok(maxJump(r) <= step);
console.log('clip tests passed');
