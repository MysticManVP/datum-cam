import assert from 'node:assert/strict';
import { VISES, defaultVise, cleanVise, viseBoxes, viseParts, checkVise, viseText, viseLift } from '../public/js/vise.js';

const box = (w, l, h, z = 0) => ({ xmin: 0, ymin: 0, zmin: z, xmax: w, ymax: l, zmax: z + h });
const stock = box(80, 50, 30), part = { xmin: 3, xmax: 77, ymin: 3, ymax: 47, zmin: 10, zmax: 29 };
const texts = r => r.items.map(i => i.text).join(' | ');
const has = (r, kind, re) => assert.ok(r.items.some(i => i.kind === kind && re.test(i.text)), `${kind} ${re}: ${texts(r)}`);
const base = { size: 'v4', axis: 'y', jawWidth: 102, jawHeight: 35, jawDepth: 22, opening: 100, base: 50, grip: 8, shift: 0, on: true };
const job = { stock, part, lowestSideCut: 11, throughBottom: false, cutter: 8 };

// geometry, both axes and shift
let [f, m] = viseBoxes(base, stock);
assert.deepEqual(f, { name: 'Fixed jaw', kind: 'vise', xmin: -11, ymin: 50, xmax: 91, ymax: 72, zbot: -27, ztop: 8 });
assert.deepEqual([m.name, m.ymin, m.ymax], ['Moving jaw', -22, 0]);
[f, m] = viseBoxes({ ...base, axis: 'x', shift: 5 }, stock);
assert.deepEqual([f.xmin, f.xmax, m.xmin, m.xmax, f.ymin, f.ymax], [-22, 0, 80, 102, -21, 81]);
assert.deepEqual(viseBoxes({ ...base, on: false }, stock), []);
for (const v of [base, { ...base, axis: 'x' }, { ...base, grip: 50 }]) {
  const parts = viseParts(v, stock);
  assert.ok(parts.every(p => p.kind === 'vise-body' && p.ztop <= stock.zmin && p.zbot < p.ztop));
  assert.equal(parts.length, v.grip < v.jawHeight ? 3 : 1);
}
assert.equal(viseParts(base, stock)[1].ztop - viseParts(base, stock)[1].zbot, 27);

// default for a small block: smallest vise, jaws along the long sides, under the part
const d = defaultVise(stock, part);
assert.deepEqual([d.size, d.axis, d.grip], ['v3', 'y', 9.5]);
assert.equal(checkVise(d, { ...job, lowestSideCut: part.zmin }).ok, true);
assert.equal(defaultVise(box(50, 80, 30), box(40, 70, 20, 10)).axis, 'x');
assert.equal(defaultVise(stock, box(80, 50, 30)).grip, 29); // nothing beside the part
assert.equal(defaultVise(stock, { ...part, zmin: 0 }).grip, 3);

// long bar: widest jaws
const bar = box(500, 40, 20), bd = defaultVise(bar, { xmin: 2, xmax: 498, ymin: 2, ymax: 38, zmin: 6, zmax: 20 });
assert.deepEqual([bd.size, bd.axis], ['v6', 'y']);
has(checkVise(bd, { stock: bar, part, lowestSideCut: 6 }), 'warn', /sticks out 174 mm/);

// plate too big for every vise
const plate = box(600, 400, 12), pd = defaultVise(plate, box(580, 380, 6, 6));
assert.ok(VISES[pd.size]);
const pr = checkVise(pd, { stock: plate, part: plate, lowestSideCut: null });
assert.equal(pr.ok, false);
has(pr, 'bad', /240 mm short/);

// each check
let r = checkVise(base, job);
assert.equal(r.ok, true);
assert.deepEqual(r.items, [{ kind: 'ok', text: 'Held 8 mm deep by the 4 in (100 mm) machine vise, 3 mm below the lowest cut.' }]);
has(checkVise({ ...base, opening: 40 }, job), 'bad', /10 mm short/);
has(checkVise({ ...base, grip: 2 }, job), 'bad', /not safe/);
has(checkVise({ ...base, grip: 4 }, job), 'warn', /only 4 mm/);
has(checkVise({ ...base, grip: 6 }, { ...job, stock: box(80, 50, 60) }), 'warn', /60 mm tall/);
has(checkVise({ ...base, grip: 15 }, job), 'bad', /8 mm cutter.*by 4\.5 mm, to 10\.5 mm/);
has(checkVise(base, { ...job, lowestSideCut: 0 }), 'bad', /nothing left to hold/);
has(checkVise(base, { ...job, lowestSideCut: 2 }), 'bad', /Only 1\.5 mm/);
has(checkVise({ ...base, grip: 40 }, { ...job, stock: box(80, 50, 60), lowestSideCut: null }), 'bad', /hang 5 mm/);
has(checkVise(base, { ...job, stock: box(80, 6, 30) }), 'warn', /parallels/);
has(checkVise({ ...base, shift: 40 }, job), 'warn', /sticks out 29 mm/);
has(checkVise({ ...base, jawWidth: 20 }, job), 'warn', /sticks out 30 mm/);
has(checkVise({ ...base, shift: 200 }, job), 'bad', /miss/);
has(checkVise(base, { ...job, throughBottom: true }), 'warn', /gap between the parallels/);
assert.deepEqual(checkVise({ ...base, on: false }, job), { ok: true, items: [] });

// saved or imported data
for (const bad of [null, undefined, 5, 'vise', [], {}, { size: 'nope' }, { size: 'toString' }]) assert.equal(cleanVise(bad), null);
assert.deepEqual(cleanVise(base), base);
assert.deepEqual(cleanVise({ size: 'v4' }), { ...base, grip: 3 });
const c = cleanVise({ size: 'huge', axis: 'q', jawWidth: '90', jawHeight: 1e9, opening: -4, grip: NaN, shift: {}, on: false, extra: 1 });
assert.deepEqual(c, { size: 'custom', axis: 'y', base: 40, jawWidth: 90, jawHeight: 200, jawDepth: 20, opening: 2, grip: 3, shift: 0, on: false });

assert.equal(viseText(base), '4 in (100 mm) machine vise, jaws on the front and back, holding 8 mm on 27 mm parallels');
assert.match(viseText({ ...base, size: 'custom', axis: 'x', shift: -4 }), /custom vise.*left and right.*4 mm forward/);
// the stock sits higher than on the table: bed + jaws, less what they grip
assert.equal(viseLift(base), 50 + 35 - 8); assert.equal(viseLift({ ...base, on: false }), 0); assert.equal(viseLift(null), 0);
assert.equal(viseParts(base, stock)[0].ztop - viseParts(base, stock)[0].zbot, 50, 'the bed reaches down to the table');

console.log('vise tests passed');
