// Cutter load: heavy spots are found and slowed down, and the program and the time estimate follow.
// Run: node test/load.test.mjs
import assert from 'node:assert/strict';
import { cutterLoad, stiffness, loadNote } from '../public/js/cam/load.js';
import { postProcess, estimateTime } from '../public/js/post.js';
import { packMoves } from '../public/js/cam/link.js';

const slab = (f = () => 0) => { const g = { nx: 281, ny: 81, x0: -20, y0: -20, res: 0.5, data: new Float32Array(281 * 81) }; for (let j = 0; j < 81; j++) for (let i = 0; i < 281; i++) g.data[j * 281 + i] = f(-20 + i * 0.5, -20 + j * 0.5); return g; };
const T = (d, o = {}) => ({ type: 'flat', diameter: d, flutes: 2, fluteLength: 18, material: 'carbide', ...o }), P = (t, x, y, z) => ({ t, x, y, z });
const line = z => [P(0, -10, 0, 5), P(2, -10, 0, z), P(1, 100, 0, z), P(0, 100, 0, 5)];
const feeds = { rpm: 18000, feed: 1200, ramp: 600, plunge: 300 }, al = 'Aluminum 6061';

// a longer or thinner tool bends more
assert.ok(stiffness(T(3)).bend > stiffness(T(6)).bend * 8); assert.ok(stiffness(T(6, { stickout: 45 })).bend > stiffness(T(6)).bend * 2); assert.ok(stiffness(T(6, { material: 'HSS' })).bend > stiffness(T(6)).bend * 2.5);
// an easy cut is left alone
const easy = cutterLoad(line(-0.5), { tool: T(6), grid: slab((x) => x > 0 ? 0 : -9), feeds, material: al });
assert.ok(easy.caps.every(c => c === 0) && easy.moves.length === 4 && easy.stats.force > 5, JSON.stringify(easy.stats)); assert.equal(loadNote(easy.stats), '');
// deeper, harder and full width all cost more
const force = (z, m = al, g = slab()) => cutterLoad(line(z), { tool: T(6), grid: g, feeds, material: m }).stats.force;
assert.ok(force(-3) > force(-1) * 2.5); assert.ok(force(-1, 'Mild steel') > force(-1) * 2); assert.ok(force(-1, 'Oak') < force(-1) / 5);
assert.ok(force(-3) > force(-3, al, slab((x, y) => y > 2.4 ? 0 : -9)) * 1.3, 'a thin side cut is lighter than a slot');
assert.equal(force(-3, al, slab(() => -9)), 0, 'air');

// a thin cutter meets a deep block half way: slowed there, and only there
const thin = T(3, { fluteLength: 12 }), step = slab(x => x > 40 && x < 60 ? 0 : -2.6), job = line(-3);
const r = cutterLoad(job, { tool: thin, grid: step, feeds, material: al });
assert.ok(r.moves.length > job.length && r.caps.length === r.moves.length);
const slowX = []; for (let i = 1; i < r.moves.length; i++) if (r.caps[i] > 0) slowX.push(r.moves[i - 1].x, r.moves[i].x);
assert.ok(Math.min(...slowX) > 34 && Math.min(...slowX) < 40 && Math.max(...slowX) < 63, `slow from ${Math.min(...slowX)} to ${Math.max(...slowX)}`);
assert.ok(r.moves.every(m => m.y === 0) && r.moves.at(-2).x === 100, 'the path itself is unchanged');
assert.match(loadNote(r.stats), /Slows down to \d+%|Heavy cut/); assert.match(loadNote({ ...r.stats, over: true }), /smaller stepdown/);
assert.ok(cutterLoad(job, { tool: thin, grid: step, feeds, material: al, slow: false }).caps.every(c => c === 0), 'can be turned off');

// the program: F drops for the heavy part and comes back; raising the feed later doesn't get past the limit
const moves = packMoves(r.moves), caps = Float32Array.from(r.caps), op = { id: 'a', type: 'contour2d', name: 'A', feeds, moves, caps };
const code = o => postProcess([{ op: o, tool: { ...thin, number: 1, name: 't' }, moves: o.moves }], { post: 'grbl', safeZ: 10 }).split('\n');
const F = lines => lines.filter(l => /^G1|^X|^G0/.test(l) && /F/.test(l)).map(l => Number(/F([\d.]+)/.exec(l)[1]));
const f1 = F(code(op)); assert.ok(f1.includes(1200) && Math.min(...f1.filter(v => v !== 300)) < 1000 && f1.at(-1) === 1200, f1.join());
const f2 = F(code({ ...op, feeds: { ...feeds, feed: 2400 } })); assert.ok(Math.abs(Math.min(...f2.filter(v => v !== 300)) - Math.min(...f1.filter(v => v !== 300))) <= 1, f2.join());
assert.deepEqual(F(code({ ...op, caps: caps.slice(1) })), [300, 1200], 'limits that belong to another toolpath are ignored');
assert.ok(estimateTime(moves, feeds, 5000, { caps }).seconds > estimateTime(moves, feeds, 5000).seconds + 0.3);
console.log('cutter load tests passed');
