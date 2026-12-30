import assert from 'node:assert/strict';
import { missingTools, bestBuy, missingText } from '../public/js/toolhelp.js';
import { holeTool } from '../public/js/partcheck.js';
import { cleanTool } from '../public/js/sanitize.js';
import { TOOL_TYPES } from '../public/js/tools.js';

const owned = [
  { id: 'a', number: 1, type: 'flat', diameter: 8, flutes: 2, fluteLength: 25, stickout: 35, shankDiameter: 8 },
  { id: 'b', number: 2, type: 'spot', diameter: 6, angle: 90, fluteLength: 10 },
  { id: 'c', number: 3, type: 'drill', diameter: 6, angle: 118, fluteLength: 40, shankDiameter: 6 },
];
const holes = (n, diameter, depth, extra = {}) => Array.from({ length: n }, (_, i) => ({ x: i * 10, y: 0, diameter, depth, through: true, ...extra }));
const changed = (tools, o) => o.kind === 'stickout' ? tools.map(t => t.id === o.toolId ? { ...t, stickout: o.stickout } : t) : [...tools, o.tool];

// every option must really solve its hole and be a tool the library accepts
function check(list, tools, limits = {}) {
  for (const g of list) {
    const max = limits.maxToolDiameter || Infinity, mine = tools.filter(t => t.diameter <= max);
    assert.equal(holeTool(g, mine), null);
    if (g.options.length) assert.ok(g.options[g.recommended]);
    else assert.equal(g.recommended, -1);
    for (const o of g.options) {
      assert.ok(o.label && o.detail);
      assert.ok(holeTool(g, changed(mine, o)), `${g.diameter}: ${o.label}`);
      if (o.tool) {
        assert.ok(o.tool.diameter <= max && !('id' in o.tool) && !('number' in o.tool));
        assert.deepEqual(cleanTool(o.tool, Object.keys(TOOL_TYPES), () => 'n'), { ...o.tool, id: 'n' });
      }
    }
  }
  return list;
}
const run = (h, tools = owned, limits = {}) => check(missingTools({ holes: h, tools, limits }), tools, limits);
const kinds = g => g.options.map(o => o.kind);

// the plate
const plate = run([...holes(4, 6.2, 15.88), ...holes(16, 6.5, 15.88)]);
assert.deepEqual(plate.map(g => [g.diameter, g.count]), [[6.5, 16], [6.2, 4]]);
assert.equal(plate[0].why, 'You have no drill of this size and no end mill thin enough to bore it.');
assert.deepEqual(kinds(plate[0]), ['drill', 'mill']);
assert.equal(plate[0].options[0].label, 'Add a 6.5 mm drill');
assert.equal(plate[0].options[plate[0].recommended].kind, 'drill');
const buy = bestBuy(plate, owned, {});
assert.equal(buy.holes, 20);
assert.deepEqual(buy.sizes, [6.5, 6.2]);
for (const d of buy.sizes) assert.ok(holeTool({ diameter: d, depth: 15.88 }, [...owned, buy.tool]));
assert.ok(buy.tool.fluteLength >= 15.88);
assert.match(missingText(plate), /^20 holes of 6\.5 mm and 6\.2 mm are left out/);
assert.equal(bestBuy([plate[0]], owned, {}), null);

// too deep for the owned drill
const [deep] = run(holes(1, 6, 70));
assert.equal(deep.why, 'Your 6 mm drill has 40 mm of cutting edge, this hole is 70 mm deep.');
assert.match(deep.options.find(o => o.kind === 'drill').detail, /long series/);

// flutes are long enough, it only has to stick out further
const [far] = run(holes(2, 10, 20, { needs: 39 }));
assert.equal(far.why, 'Your 8 mm flat reaches 35 mm, this hole needs 39 mm.');
assert.deepEqual([far.options[0].kind, far.options[0].toolId, far.options[0].stickout, far.recommended], ['stickout', 'a', 40, 0]);
// but not further than the holder can grip
assert.ok(!kinds(run(holes(1, 10, 20, { needs: 60 }))[0]).includes('stickout'));

// nothing missing
assert.deepEqual(missingTools({ holes: holes(3, 6, 15), tools: owned, limits: {} }), []);
assert.deepEqual(missingTools({ holes: [], tools: owned }), []);
assert.equal(missingText([]), '');

// widest tool the machine takes
for (const g of run(holes(2, 12, 10), owned, { maxToolDiameter: 6 })) assert.ok(g.options.every(o => !o.tool || o.tool.diameter <= 6));
assert.match(run(holes(1, 6, 10), owned, { maxToolDiameter: 4 })[0].why, /wider than the 4 mm/);

// odd sizes
const [quarter] = run(holes(1, 6.35, 12));
assert.match(quarter.options[0].detail, /6\.35 mm \(1\/4 in\)/);
assert.deepEqual(kinds(run(holes(1, 6.45, 12))[0]), ['mill']);
assert.ok(kinds(run(holes(1, 5.11, 12))[0]).includes('drill'));
run([...holes(1, 1.3, 5), ...holes(1, 3.5, 8), ...holes(1, 22, 20), ...holes(1, 6.45, 200), ...holes(1, 0.4, 2)]);
for (let d = 1; d <= 30; d += 0.37) for (const depth of [4, 18, 45]) run(holes(1, +d.toFixed(2), depth), [], {});

console.log('toolhelp tests passed');
