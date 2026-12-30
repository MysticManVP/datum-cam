// The printable setup sheet. Also writes a sample to the temp folder to look at or print.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupSheetHtml, sheetLength, noSpikes } from '../public/js/setupsheet.js';

const count = (s, what) => s.split(what).length - 1;
const clean = html => assert.doesNotMatch(html, /undefined|\bnull\b|NaN|\[object|<script|\son\w+=|https?:/i);
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAEklEQVR4nGNoaGjAihiGlgQAOUs8AT0uxZ0AAAAASUVORK5CYII=';

const tool = (number, name, type, diameter, ops, seconds) => ({ number, name, type, diameter, stickout: 25, flutes: 3, material: 'carbide', note: '' });
const op = (name, t, seconds, depth) => ({ name, tool: t, rpm: 18000, feed: 1200, seconds, depth });
const setup = {
  name: 'Top side', workOffset: 'G54', image: png,
  stock: { x: 120, y: 80, z: 20 },
  part: { name: 'Bracket', x: 100, y: 60, z: 15, above: 1, below: 4 },
  zero: { label: 'Top, front-left corner', on: 'stock', how: 'Touch the tool to the left face, the front face and the top of the stock.' },
  clamps: [{ name: 'Left clamp', kind: 'clamp', x: -15, y: 20, w: 25, l: 40, h: 18 }, { name: 'Screw', kind: 'keep-out', x: 110, y: 5, w: 10, l: 10, h: 6 }],
  held: '2 clamps', notes: ['Keep the vacuum on'], checks: [{ name: 'Length, along X', size: 100, with: 'Calipers' }, { name: '4 holes, diameter', size: 5, with: 'Pin gauge' }],
  drawing: { part: [10, 10, 110, 70], outline: [[[10, 10], [110, 10], [110, 70], [10, 70]], [[50, 30], [60, 30], [60, 40], [50, 40]]], steps: [[[[10, 10], [80, 10], [80, 70], [10, 70]]]], holes: [{ x: 20, y: 20, d: 5 }, { x: 100, y: 60, d: 5 }], zero: [0, 0], clamps: [{ kind: 'clamp', x: -15, y: 20, w: 25, l: 40 }, { kind: 'keep-out', x: 110, y: 5, w: 10, l: 10 }] },
  tools: [
    tool(1, '6 mm flat', 'flat', 6, ['Face top', 'Rough outside', 'Pocket'], 740),
    tool(2, '3 mm ball', 'ball', 3, ['Round the edge'], 260),
    tool(3, '5 mm drill', 'drill', 5, ['Drill holes'], 45),
    tool(4, '90° V-bit', 'vbit', 8, ['Chamfer'], 80),
    tool(1, '6 mm flat', 'flat', 6, ['Cut out with tabs'], 310),
  ],
  ops: ['Face top', 'Rough outside', 'Pocket', 'Pocket floor', 'Round the edge', 'Drill holes', 'Chamfer', 'Slot', 'Finish walls', 'Cut out with tabs']
    .map((n, i) => op(n, i === 4 ? 2 : i === 5 ? 3 : i === 6 ? 4 : 1, 143.5, -i - 1)),
  toolChange: 'the machine stops; fit the next tool and set Z zero again.', file: 'bracket_S1-Top.nc', seconds: 1435,
  warnings: ['The cut goes 0.3 mm into the spoil board.'],
};
const second = {
  ...setup, name: 'Bottom side', workOffset: 'G55', image: '', drawing: null, notes: ['Turn the block over'], checks: [], clamps: [], warnings: [],
  zero: { label: 'Top, back-left corner', on: 'part', how: 'Touch off on the finished face.' }, tools: setup.tools.slice(0, 1), ops: setup.ops.slice(0, 2), file: 'bracket_S2-Bottom.nc', seconds: 4000,
};
const job = { project: 'Shelf bracket', machine: 'Desktop router', controller: 'grblHAL', material: 'Aluminium 6061', units: 'mm', date: '30 December 2026', setups: [setup, second] };

assert.equal(sheetLength(12, 'mm'), '12 mm');
assert.equal(sheetLength(1.23456, 'mm'), '1.235 mm');
assert.equal(sheetLength(-0.00001, 'mm'), '0 mm');
assert.equal(sheetLength(25.4, 'inch'), '1 in');
assert.equal(sheetLength(6, 'inch'), '0.2362 in');
for (const bad of [undefined, null, '', NaN, Infinity, 'x']) assert.equal(sheetLength(bad, 'mm'), '');

const html = setupSheetHtml(job);
clean(html);
assert.match(html, /^<!doctype html>/);
assert.match(html, /<title>Shelf bracket - setup sheet<\/title>/);
assert.equal(count(html, '<section class="sheet">'), 2);
assert.match(html, /Bracket, Top side, setup 1 of 2/);
assert.match(html, /Bracket, Bottom side, setup 2 of 2/);
assert.equal(count(html, '<img '), 1);
assert.match(html, /23:55/);
assert.match(html, /1:06:40/);
assert.match(html, /Feed mm\/min/);
for (const box of ['Job number', 'Customer', 'Quantity', 'Set up by', 'Checked by', 'Loaded', 'Done', 'Measured']) assert.ok(html.includes(box), box);
// A tool used twice is listed once, by its full name.
assert.equal(count(html.split('setup 2 of 2')[0], '<td>6 mm flat end mill, 3 flutes, carbide</td>'), 1);
assert.match(html, /<td>3 mm ball end mill, /);
assert.match(html, /<td>5 mm drill, 3 flutes/);
assert.match(html, /<td>90° V-bit, 3 flutes/);
assert.match(html, /Top, back-left corner of the part/);
assert.match(html, /Turn the block over\./);
assert.match(html, /At each tool change the machine stops; fit the next tool/);
assert.equal(count(html, 'Measured after cutting'), 1);

const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
assert.deepEqual(noSpikes(square), square);
assert.deepEqual(noSpikes([[0, 0], [10, 0], [40, -30], [10, 0.01], [10, 10], [0, 10]]).length, 4 + 1, 'the far point goes');
assert.ok(noSpikes([[0, 0], [10, 0], [40, -30], [10, 0], [10, 10], [0, 10]]).every(p => p[0] <= 10 && p[1] >= 0));
// The drawing: sizes, both holes, the clamp and the area to keep clear, and it stays on the page wherever the zero is
const svg = /<svg[\s\S]*?<\/svg>/.exec(html)[0];
for (const t of ['>120<', '>80<', '>100<', '>60<', '>10<', 'G54 zero: top, front-left corner of the stock']) assert.ok(svg.includes(t), t);
assert.equal(count(svg, '<circle'), 3);
assert.equal(count(html, '<svg'), 1);
const draw = (stock, d) => setupSheetHtml({ setups: [{ stock, zero: { label: 'Here' }, drawing: { part: [1, 1, 2, 2], ...d } }] });
for (const zero of [[0, 0], [120, 80], [60, 40], [0, 80], null]) { const out = draw({ x: 120, y: 80 }, { zero }); clean(out); assert.match(out, /<svg/); }
for (const [x, y] of [[2000, 20], [20, 2000], [5, 5]]) { const box = /viewBox="([^"]+)"/.exec(draw({ x, y }, {}))[1].split(' ').map(Number); assert.ok(box[2] < 420 && box[3] < 260, `${x} x ${y}: ${box}`); }
for (const bad of [{}, { x: 0, y: 5 }, { x: NaN, y: 5 }]) assert.doesNotMatch(draw(bad, {}), /<svg/);
assert.doesNotMatch(draw({ x: 9, y: 9 }, { part: [1, null, 2, 3] }), /<svg/);

const inch = setupSheetHtml({ ...job, units: 'inch' });
clean(inch);
assert.match(inch, /Stock, in<\/small>4\.7244 × 3\.1496 × 0\.7874</);
assert.match(inch, /Feed in\/min/);
assert.match(inch, />47\.2</);
assert.doesNotMatch(inch.split('<body>')[1], /Feed mm|\d mm</);

const evil = '<img src=x onerror="a(\'b\')">&';
const names = setupSheetHtml({ project: evil, machine: evil, controller: evil, material: evil, date: evil, setups: [{
  name: evil, side: evil, workOffset: evil, held: evil, notes: [evil], checks: [{ name: evil, with: evil }], drawing: { part: [0, 0, 1, 1], outline: [[[evil, 1]]], zero: [0, 0] }, stock: { x: 5, y: 5 }, file: evil, toolChange: evil, warnings: [evil], part: { name: evil },
  zero: { label: evil, how: evil }, clamps: [{ name: evil, kind: evil }], tools: [{ name: evil, type: evil, note: evil, ops: [evil] }, { name: evil }], ops: [{ name: evil }],
}] });
assert.doesNotMatch(names, /<img|onerror="/);
assert.match(names, /&lt;img src=x onerror=&quot;a\(&#39;b&#39;\)&quot;&gt;&amp;/);

for (const image of ['https://example.com/a.png', 'data:image/svg+xml,<svg/>', 'data:text/html,hi', 'javascript:alert(1)', 'data:image/pngx,a']) {
  assert.doesNotMatch(setupSheetHtml({ setups: [{ image }] }), /<img/);
}
for (const kind of ['jpeg', 'webp']) assert.match(setupSheetHtml({ setups: [{ image: `data:image/${kind};base64,AA==` }] }), /<img/);
assert.doesNotMatch(setupSheetHtml({ setups: [{ image: 'data:image/png,"><b>' }] }), /"><b>/);

// Anything can be missing: no empty headings, no filler words.
for (const thin of [undefined, {}, { setups: [] }, { setups: [null] }, { setups: [{}] }, { setups: [{ stock: {}, part: {}, zero: {}, clamps: [{}], tools: [{}], ops: [{}], warnings: [''] }] },
  { units: 'inch', setups: [{ stock: { x: NaN, y: null }, part: { above: null }, tools: [{ number: null, diameter: NaN }], ops: [{ tool: null, rpm: null, feed: NaN, depth: null, seconds: undefined }], seconds: NaN }] }]) {
  const out = setupSheetHtml(thin);
  clean(out);
  assert.doesNotMatch(out.split('<body>')[1], /<h2>|<table|<svg|<img/);
}
const some = setupSheetHtml({ setups: [{ ops: [{ name: 'Pause', tool: null, seconds: 0 }] }] });
assert.match(some, /<th>Operation<\/th>/);
assert.doesNotMatch(some, /RPM|Feed|<th>Tool<|0:00/);

const sample = join(process.env.TEMP || tmpdir(), 'setupsheet-sample.html');
writeFileSync(sample, html);
console.log('setup sheet tests passed');
