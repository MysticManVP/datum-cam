// Alignment pins: reading the user's pins, and which of them fit a block that is turned over. Run: node test/pins.test.mjs
import assert from 'node:assert/strict';
import { cleanPins, parsePins, pinsText, checkPins } from '../public/js/pins.js';

// --- the list of pins
assert.deepEqual(parsePins('8x30, 6, 1/4 in x 25; Ø6; junk, 0.2, 900, 6 x 9999'), [{ dia: 6, length: 0 }, { dia: 6.35, length: 25 }, { dia: 8, length: 30 }]);
assert.deepEqual(parsePins('1/4 x 1', 'inch'), [{ dia: 6.35, length: 25.4 }]);
assert.deepEqual(cleanPins(null), []); assert.deepEqual(cleanPins([null, {}, { dia: 'x' }, { dia: 6, length: -3 }]), [{ dia: 6, length: 0 }]);
assert.equal(cleanPins(Array.from({ length: 60 }, (_, i) => ({ dia: 2 + i / 5 }))).length, 20);
assert.equal(pinsText(parsePins('8x30,6')), '6, 8 x 30'); assert.deepEqual(parsePins(pinsText(parsePins('1/4 in x 25'))), [{ dia: 6.35, length: 25 }]);

// --- helpers
const drill = (d, reach = 60) => ({ id: 'D' + d, type: 'drill', diameter: d, fluteLength: reach, stickout: reach }), mill = (d, stickout = 40, shankDiameter = d) => ({ id: 'M' + d, type: 'flat', diameter: d, fluteLength: 22, stickout, shankDiameter });
const block = (w, l, h) => ({ xmin: 0, ymin: 0, zmin: 0, xmax: w, ymax: l, zmax: h }), at = (x, y, w, l, z = 0, h = 10) => ({ xmin: x, ymin: y, zmin: z, xmax: x + w, ymax: y + l, zmax: z + h });
const away = (b, [x, y]) => Math.hypot(Math.max(b.xmin - x, 0, x - b.xmax), Math.max(b.ymin - y, 0, y - b.ymax));
const TOOLS = [drill(3), drill(4), drill(6), drill(8), mill(5)];
// everything that must hold for any answer
function check(o) {
  const a = { axis: 'y', tools: TOOLS, depth: 6, cutter: 0, gap: 1.5, ...o, pins: typeof o.pins === 'string' ? parsePins(o.pins) : o.pins }, r = checkPins(a), s = a.stock, k = a.axis === 'y' ? 0 : 1, mid = k ? (s.ymin + s.ymax) / 2 : (s.xmin + s.xmax) / 2;
  assert.equal(r.fits.length + r.no.length, a.pins.length); assert.equal(r.best >= 0, r.fits.length > 0);
  for (const n of r.no) assert.match(n.why, /^[A-Z0-9].*\.$/);
  for (const f of r.fits) {
    assert.ok(f.tool && f.note); const turned = f.spots.map(p => { const q = [...p]; q[k] = 2 * mid - p[k]; return q; });
    for (const q of turned) assert.ok(f.spots.some(p => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.06), 'lands on a hole again: ' + JSON.stringify(f.spots));
    assert.ok(Math.hypot(f.spots[0][0] - f.spots[1][0], f.spots[0][1] - f.spots[1][1]) >= 3 * f.dia - 1e-6);
    if (f.where === 'stock') for (const p of f.spots) {
      assert.ok(away(a.part, p) >= f.dia / 2 + a.gap + a.cutter - 0.005, 'clear of the part and its slot'); assert.ok(Math.min(p[0] - s.xmin, s.xmax - p[0], p[1] - s.ymin, s.ymax - p[1]) >= f.dia / 2 + a.gap - 0.005, 'clear of the edge');
      for (const c of a.fixtures || []) assert.ok(away(c, p) >= f.dia / 2 + a.gap - 0.005, 'clear of clamps');
    }
  }
  return r;
}
const shift = (r, i, mid) => Math.abs(r.fits[0].spots[0][i] + r.fits[0].spots[1][i] - 2 * mid);

// --- plenty of room: thickest pin, far apart, off-centre
let r = check({ stock: block(120, 100, 20), part: at(30, 25, 60, 50), pins: '4, 6, 8x20', cutter: 6 });
assert.equal(r.fits.length, 3); assert.equal(r.fits[r.best].dia, 8); assert.equal(r.fits[r.best].how, 'drill'); assert.match(r.fits[0].note, /off-centre/); assert.ok(shift(r, 1, 50) >= 3);
assert.match(r.fits[0].note, /mm long/); assert.doesNotMatch(r.fits[2].note, /mm long/);
r = check({ axis: 'x', stock: block(120, 100, 20), part: at(30, 25, 60, 50), pins: '6', cutter: 6 }); assert.equal(r.fits.length, 1); assert.ok(shift(r, 0, 60) >= 3);

// --- the real case: a 200 x 148 x 15.875 part near the left edge of a 306 x 153 x 25.4 plate, turned left to right, cut out with an 8 mm cutter
const plate = { xmin: 0, xmax: 306, ymin: 0, ymax: 153, zmin: 0, zmax: 25.4 }, tram = at(15, 2.5, 200, 148, 8.525, 15.875);
r = check({ stock: plate, part: tram, pins: '3, 4, 6x20, 8x30', cutter: 8 });
assert.deepEqual(r.fits.map(f => f.dia), [3, 4]); assert.equal(r.fits[r.best].dia, 4); assert.ok(Math.abs(r.fits[1].spots[1][0] - r.fits[1].spots[0][0]) > 200, 'far apart, either side of the part');
assert.match(r.no[0].why, /Needs 17 mm of free stock beside the part \(8 mm of it for the cutter\); you have 15 mm\. A 4 mm pin fits\./);
r = check({ stock: plate, part: tram, pins: '6x20', cutter: 8 }); assert.equal(r.best, -1); assert.match(r.no[0].why, /Add 2 mm of stock at the left, or/); assert.equal(r.need, 17);
assert.equal(check({ stock: { ...plate, xmin: -2 }, part: tram, pins: '6x20', cutter: 8 }).fits.length, 1, 'the advice works');
r = check({ stock: plate, part: { ...tram, xmin: 20, xmax: 220 }, pins: '6x20', cutter: 8 }); assert.equal(r.fits.length, 1, 'five mm further in and it fits');
r = check({ axis: 'x', stock: plate, part: tram, pins: '6x20', cutter: 8 }); assert.equal(r.fits.length, 1, 'front to back: both pins in the wide strip on the right'); assert.ok(r.fits[0].spots.every(p => p[0] > 223));

// --- one wide strip is enough, on the side the middle line crosses
r = check({ stock: block(100, 80, 20), part: at(0, 0, 100, 60), pins: '6', cutter: 0 }); assert.equal(r.fits.length, 1); assert.ok(r.fits[0].spots.every(p => p[1] > 60));
// --- but beside it both sides need room
r = check({ stock: block(100, 80, 20), part: at(0, 0, 80, 80), pins: '6', cutter: 0 }); assert.equal(r.fits.length, 0); assert.match(r.no[0].why, /you have 0 mm/);

// --- the part's own holes
const hole = (x, y, diameter, through = true) => ({ x, y, diameter, top: 10, bottom: 0, through }), full = block(100, 80, 10), whole = at(0, 0, 100, 80);
r = check({ stock: full, part: whole, pins: '6x12', holes: [hole(10, 20, 6.02), hole(90, 20, 6), hole(70, 60, 6)] });
assert.equal(r.fits[0].where, 'holes'); assert.deepEqual(r.fits[0].spots, [[10, 20], [90, 20]]); assert.match(r.fits[0].note, /before turning it over/);
for (const holes of [[hole(10, 20, 6), hole(85, 20, 6)], [hole(10, 20, 6, false), hole(90, 20, 6, false)], [hole(10, 20, 6.2), hole(90, 20, 6.2)], [hole(10, 20, 6), hole(90, 21, 6)]]) assert.equal(check({ stock: full, part: whole, pins: '6', holes }).fits.length, 0);
r = check({ stock: full, part: whole, pins: '6', holes: [hole(50, 10, 6), hole(50, 70, 6)] }); assert.match(r.fits[0].note, /mark one edge/, 'centred holes fit both ways round');
// thicker, but in the part's holes: the pin in the stock is preferred
r = check({ stock: block(100, 80, 10), part: at(10, 0, 80, 80), pins: '4, 8', holes: [hole(30, 20, 8), hole(70, 20, 8)] }); assert.deepEqual(r.fits.map(f => f.where), ['stock', 'holes']); assert.equal(r.fits[r.best].dia, 4);

// --- length
const roomy = { stock: block(120, 100, 20), part: at(30, 25, 60, 50, 5, 10), cutter: 6 };
r = check({ ...roomy, pins: '6x8, 6x20, 6x21, 6x40' }); assert.deepEqual(r.fits.map(f => f.length), [20]);
assert.match(r.no[0].why, /too short.*at least 10 mm/); assert.match(r.no[1].why, /too long.*20 mm or shorter.*1 mm deeper/); assert.equal(check({ ...roomy, pins: '6x21', depth: 7 }).fits.length, 1, 'the advice works');

// --- tools
r = check({ ...roomy, pins: '6', tools: [mill(5)] }); assert.equal(r.fits[0].how, 'bore');
assert.match(check({ ...roomy, pins: '6', tools: [mill(2)] }).no[0].why, /nothing to make a Ø6 hole/, 'too thin: leaves a core');
assert.match(check({ ...roomy, pins: '6', tools: [drill(6, 20)] }).no[0].why, /26 mm deep.*only reaches 20 mm/);
assert.match(check({ ...roomy, pins: '6', tools: [mill(5, 40, 6)] }).no[0].why, /only reaches 22 mm/, 'the shank would rub');
assert.equal(check({ ...roomy, pins: '6', limits: { maxToolDiameter: 5 } }).fits[0].how, 'bore'); assert.equal(check({ ...roomy, pins: '6', tools: [] }).best, -1);

// --- clamps, small blocks, nothing to check
const strip = (y) => ({ xmin: -5, xmax: 125, ymin: y, ymax: y + 25 });
r = check({ ...roomy, pins: '6', fixtures: [at(40, 0, 40, 12)] }); assert.equal(r.fits.length, 1);
r = check({ ...roomy, part: at(0, 25, 120, 50, 5, 10), pins: '6', fixtures: [strip(-5), strip(80)] }); assert.match(r.no[0].why, /clamps are in the way/i);
r = check({ stock: block(16, 14, 10), part: at(0, 0, 1, 1), pins: '8' }); assert.equal(r.fits.length, 0); assert.match(r.no[0].why, /apart|free stock/);
assert.deepEqual(checkPins({ stock: full, part: whole, pins: [] }), { fits: [], no: [], best: -1, need: 0 });

// --- many random jobs: check() holds for every answer
let seed = 7, n = 0; const rnd = (a, b) => a + (b - a) * ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let i = 0; i < 150; i++) {
  const w = rnd(40, 400), l = rnd(40, 300), x = rnd(0, w * 0.4), y = rnd(0, l * 0.4), ox = rnd(-50, 50), stock = { xmin: ox, xmax: ox + w, ymin: 3, ymax: 3 + l, zmin: -4, zmax: 16 };
  const res = check({ axis: i % 2 ? 'x' : 'y', stock, part: at(ox + x, 3 + y, rnd(10, w - x), rnd(10, l - y), 0, 14), pins: '3, 6, 8', cutter: rnd(0, 10), fixtures: i % 3 ? [] : [at(ox, 3, 30, 20)] }); n += res.fits.length;
}
assert.ok(n > 60, 'most have an answer: ' + n);
console.log('pins tests passed');
