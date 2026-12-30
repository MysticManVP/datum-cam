// Several sides: simulating a later setup starts from what the earlier ones left.
// Run: node test/carryover.test.mjs
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { prepareGeometry } from '../public/js/loaders.js';
import { between, carryKey } from '../public/js/cam/carryover.js';
import { SimJob } from '../public/js/cam/simjob.js';

const ok = m => console.log('ok   ' + m);
const near = (a, b, m, tol = 0.2) => assert.ok(Math.abs(a - b) <= tol, `${m}: ${a}, expected ${b}`);

// ---- the transform, checked against how the app really places the part: every vertex must map onto itself
{
  const raw = new THREE.BufferGeometry();
  raw.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 37, 2, 1, 5, 23, 3, 11, 7, 13, -4, 1, 9, 2, -6, 4], 3));
  const placed = rotation => prepareGeometry(raw, { rotation });
  const size = g => g.boundingBox.getSize(new THREE.Vector3()).toArray();
  // the second turn is on top of the first, as turnedUp and the flip do it
  const euler = r => new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...r.map(v => v * Math.PI / 180), 'ZYX'));
  const on = (extra, base) => { const e = new THREE.Euler().setFromRotationMatrix(euler(extra).multiply(euler(base)), 'ZYX'); return [e.x, e.y, e.z].map(v => Math.round(v * 180 / Math.PI * 1000) / 1000); };
  let n = 0;
  for (const base of [[0, 0, 0], [90, 0, 270], [0, 0, 30]]) for (let a = 0; a < 64; a++) {
    const rb = on([a % 4 * 90, (a >> 2) % 4 * 90, (a >> 4) * 90], base), A = placed(base), B = placed(rb);
    for (const [from, to, F, T] of [[base, rb, A, B], [rb, base, B, A]]) {
      const rel = between(from, to, size(T));
      assert.ok(rel, `quarter turn ${from} -> ${to}`);
      size(F).forEach((v, i) => near(rel.partSize[i], v, 'size', 0.01));
      for (let k = 0; k < 6; k++) {
        const p = [0, 1, 2].map(i => F.attributes.position.array[3 * k + i]);
        rel.M.forEach((row, i) => near(row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + rel.t[i], T.attributes.position.array[3 * k + i], `vertex ${k} ${from} -> ${to}`, 0.01));
        n++;
      }
    }
  }
  assert.equal(between([0, 0, 0], [0, 45, 0], [1, 1, 1]), null);
  assert.ok(between([0, 0, 30], [0, 0, 120], [1, 1, 1])); // only the difference matters
  ok(`every vertex maps onto itself between quarter-turned setups (${n} checks); other angles are refused`);
}

// ---- carried stock. The part is 40 x 30 x 10; unless said otherwise the stock is exactly that.
const flat = { type: 'flat', diameter: 6, number: 1 };
const box = (x, y, z) => ({ xmin: 0, ymin: 0, zmin: 0, xmax: x, ymax: y, zmax: z });
// clear a rectangle down to z (the cutter's edge reaches the rectangle's sides)
function clear(x0, x1, y0, y1, z, top = 40) {
  const m = [], a = x0 + 3, b = x1 - 3;
  for (let y = y0 + 3; ; y = Math.min(y1 - 3, y + 2)) {
    m.push(0, a, y, top, 2, a, y, z, 1, b, y, z, 0, b, y, top);
    if (y >= y1 - 3 - 1e-9) break;
  }
  return new Float32Array(m);
}
const SIZE = { top: [40, 30, 10] };
// an earlier setup turned `from`, seen from one turned `to` whose part size is `size`
function setup(from, to, size, ...cuts) {
  const rel = between(from, to, size);
  return { stock: box(...rel.partSize), M: rel.M, t: rel.t, ops: cuts.map(moves => ({ tool: flat, moves })) };
}
const entry = (moves, id = 'a', type = 'pocket') => ({ op: { id, type, name: id }, tool: flat, moves, feeds: { feed: 1000, plunge: 300 } });
function job(stock, carry, entries = [], extra = {}, tris = new Float32Array(0)) {
  const j = new SimJob({ stock, carry, entries, maxCells: 120000, ...extra }, tris);
  while (!j.run(1000));
  return j;
}
const at = (j, x, y) => j.core.heightAt(x, y);
const under = (j, x, y) => { const c = j.core; return c.floor ? c.floor[Math.round((y - c.stock.ymin) / c.ry) * c.nx + Math.round((x - c.stock.xmin) / c.rx)] : c.stock.zmin; };

for (const [name, to, map] of [['Y', [0, 180, 0], (x, y) => [40 - x, y]], ['X', [180, 0, 0], (x, y) => [x, 30 - y]]]) {
  // side 1: a 3 deep pocket, and a slot right through
  const s1 = setup([0, 0, 0], to, SIZE.top, clear(4, 16, 4, 16, 7), clear(24, 34, 18, 28, -1));
  const j = job(box(40, 30, 10), [s1]);
  near(at(j, ...map(10, 10)), 10, 'top stays'); near(under(j, ...map(10, 10)), 3, 'cut 3 up from below', 1e-4);
  near(at(j, ...map(29, 23)), 0, 'through', 1e-4);
  near(at(j, ...map(20, 10)), 10, 'untouched'); near(under(j, ...map(20, 10)), 0, 'untouched underside');
  // the mirrored cells are exactly the ones side 1 cut
  const one = job(box(40, 30, 10), [], [entry(clear(4, 16, 4, 16, 7)), entry(clear(24, 34, 18, 28, -1), 'b')]).core;
  for (let jj = 0; jj < one.ny; jj++) for (let i = 0; i < one.nx; i++) {
    const h = one.h[jj * one.nx + i], k = name === 'Y' ? jj * one.nx + one.nx - 1 - i : (one.ny - 1 - jj) * one.nx + i;
    if (h === 7) assert.equal(j.core.floor[k], 3); else if (h === 10) assert.equal(j.core.floor[k], 0); else assert.equal(j.core.h[k], 0);
  }
  ok(`flip about ${name}: a pocket shows as cut from underneath, a through cut as a hole, cell for cell`);
}

{ // a pocket from each side, meeting in the middle
  const s1 = setup([0, 0, 0], [0, 180, 0], SIZE.top, clear(4, 16, 4, 16, 5)); // leaves 0..5 open as seen from below
  const j = job(box(40, 30, 10), [s1], [entry(clear(24, 36, 4, 16, 4.5))]);
  near(at(j, 30, 10), 0, 'open where they meet', 1e-4);
  near(at(j, 10, 10), 10, 'side 2 did not cut here');
  const short = job(box(40, 30, 10), [s1], [entry(clear(24, 36, 4, 16, 6.5))]);
  near(at(short, 30, 10), 6.5, 'a web is left'); near(under(short, 30, 10), 5, 'web underside', 1e-4);
  ok('pockets from both sides meet in the middle: open through, or a web left');
}

{ // quarter turns onto the side: a step along the back edge from the top is, seen with the back up, a notch
  const size = [40, 10, 30], to = [90, 0, 0];
  const back = job(box(...size), [setup([0, 0, 0], to, size, clear(-4, 44, 20, 34, 6))]);
  near(at(back, 20, 2), 20, 'the step, seen from the front face'); near(at(back, 20, 7), 30, 'behind the step');
  near(under(back, 20, 2), 0, 'nothing from below');
  const front = job(box(...size), [setup([0, 0, 0], to, size, clear(-4, 44, -4, 10, 6))]);
  near(at(front, 20, 2), 30, 'top untouched'); near(under(front, 20, 2), 10, 'cut up from below'); near(under(front, 20, 7), 0, 'the rest');
  // turned about Y: the step along the right edge ends up on top or underneath
  const sy = [10, 30, 40], right = job(box(...sy), [setup([0, 0, 0], [0, 90, 0], sy, clear(30, 44, -4, 34, 6))]);
  assert.ok(at(right, 2, 15) === 40 && at(right, 8, 15) === 40 && Math.abs(under(right, 8, 15) - 10) < 0.2 && under(right, 2, 15) === 0, 'turned about Y');
  // a pocket in the middle of the top face is a sideways hole: the top is still solid, so it stays shown
  const hole = job(box(...size), [setup([0, 0, 0], to, size, clear(10, 20, 10, 20, 6))]);
  near(at(hole, 15, 2), 30, 'material above a sideways pocket');
  // a slot right through from the top is a sideways tunnel; one open to the side edge is seen from above
  const slot = job(box(...size), [setup([0, 0, 0], to, size, clear(10, 20, 14, 36, -1))]);
  near(at(slot, 15, 2), 14, 'open to the edge, full depth'); near(at(slot, 15, 9.8), 14, 'all the way through');
  ok('90° turns: cuts from the top show from the side, from above and from underneath');
}

{ // three setups: top, then turned over, then the back up
  const size = [40, 10, 30], third = [90, 0, 0];
  const s1 = setup([0, 0, 0], third, size, clear(-4, 44, 20, 34, 6));           // z 20..30, y 0..4 here
  const s2 = setup([180, 0, 0], third, size, clear(-4, 44, 20, 34, 7));         // turned over: its back is the front of the part
  const j = job(box(...size), [s1, s2]);
  near(at(j, 20, 2), 20, 'from setup 1'); near(under(j, 20, 8), 10, 'from setup 2 (underneath)'); near(at(j, 20, 8), 30, 'setup 2 leaves the top');
  near(under(j, 20, 2), 0, 'setup 1 only from above');
  const again = job(box(...size), [s2, s1]);
  assert.deepEqual(Array.from(again.core.h), Array.from(j.core.h));
  ok('three setups add up');
}

{ // a bigger block than before: what is outside the old one stays
  const s1 = setup([0, 0, 0], [0, 0, 0], SIZE.top, clear(-4, 44, -4, 34, 6));
  const j = job({ xmin: -5, ymin: 0, zmin: 0, xmax: 40, ymax: 30, zmax: 10 }, [s1]);
  near(at(j, -3, 10), 10, 'outside the old block'); near(at(j, 10, 10), 6, 'inside');
  const tall = job(box(40, 30, 12), [s1]);
  near(at(tall, 10, 10), 12, 'material above the old top stays');
  ok('outside the old block counts as solid');
}

{ // scrubbing back gives the carried stock again, not a full block
  const s1 = setup([0, 0, 0], [0, 180, 0], SIZE.top, clear(4, 16, 4, 16, 5), clear(24, 34, 18, 28, -1));
  const s0 = setup([0, 0, 0], [0, 0, 0], SIZE.top, clear(0, 40, 0, 8, 8));
  const moves = clear(20, 40, 0, 16, 6), j = job(box(40, 30, 10), [s0, s1], [entry(moves)], { memory: 5e7 });
  const start = job(box(40, 30, 10), [s0, s1]).core.h.slice(), end = j.core.h.slice();
  near(at(j, 2, 2), 8, 'carried step');
  j.seek(0); assert.deepEqual(j.core.h, start);
  j.seek(j.tl.total / 2); j.seek(j.tl.total); assert.deepEqual(j.core.h, end);
  j.points = []; j.seek(j.tl.total); assert.deepEqual(j.core.h, end);
  ok('seeking back and forth keeps the carried start');
}

{ // findings: side 1's cuts are not side 2's gouges, and side 2's own are still found
  const g = new THREE.BoxGeometry(40, 30, 10).translate(20, 15, 5).toNonIndexed(), tris = g.attributes.position.array;
  const s1 = setup([0, 0, 0], [0, 180, 0], SIZE.top, clear(2, 18, 2, 18, 5));
  const air = job(box(40, 30, 10), [s1], [entry(clear(24, 36, 4, 16, 10))], {}, tris).report();
  assert.equal(air.gouges.size, 0);
  const cut = job(box(40, 30, 10), [s1], [entry(clear(24, 36, 4, 16, 2), 'deep')], {}, tris).report();
  near(cut.gouges.get('deep').depth, 5, 'only what was still there counts');
  ok('earlier cuts are never gouges; real ones are still reported');
}

{ // one setup: exactly as before
  const moves = [entry(clear(4, 16, 4, 16, 5))], a = job(box(40, 30, 10), undefined, moves), b = job(box(40, 30, 10), [], moves);
  assert.deepEqual(a.core.h, b.core.h); assert.equal(a.start, null); assert.equal(a.core.base, null); assert.equal(a.core.floor, null);
  assert.ok(!Object.hasOwn(a.core, '_touch'));
  assert.equal(carryKey([]), '');
  const s = [setup([0, 0, 0], [0, 180, 0], SIZE.top, clear(4, 16, 4, 16, 5))], k = carryKey(s);
  assert.equal(carryKey(s), k);
  s[0].ops[0].moves = s[0].ops[0].moves.slice();
  assert.notEqual(carryKey(s), k);
  ok('one setup is unchanged; the key follows the earlier toolpaths');
}
{ // a part cut out of a plate: the frame round it goes, with tabs or without, but not while a web still holds it
  const { keepAttached, pieceBox } = await import('../public/js/cam/carryover.js'), { StockCore } = await import('../public/js/cam/stockcore.js');
  const stock = { xmin: -20, ymin: -20, zmin: 0, xmax: 60, ymax: 50, zmax: 20 }, loops = [[[0, 0], [40, 0], [40, 30], [0, 30]]];
  const go = (web, tab) => {
    const core = new StockCore(stock, 60000), n = core.nx * core.ny, top = new Float32Array(n).fill(20), floor = new Float32Array(n);
    for (let j = 0, k = 0; j < core.ny; j++) for (let i = 0; i < core.nx; i++, k++) {
      const x = stock.xmin + i * core.rx, y = stock.ymin + j * core.ry, ring = x > -6 && x < 46 && y > -6 && y < 36 && !(x >= 0 && x <= 40 && y >= 0 && y <= 30); if (!ring) continue;
      top[k] = tab && x < 0 && Math.abs(y - 15) < 3 ? tab : web; if (!top[k]) floor[k] = 20;
    }
    keepAttached(core, top, floor, { loops, thin: 2.4 }); return pieceBox(core, { top, floor });
  };
  for (const [web, tab, free] of [[0, 0, true], [0, 2, true], [0, 5, false], [8, 0, false]]) {
    const b = go(web, tab), want = free ? [0, 40, 0, 30] : [-20, 60, -20, 50];
    [b.xmin, b.xmax, b.ymin, b.ymax].forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.6, `web ${web}, tab ${tab}: ${JSON.stringify(b)}`)); assert.deepEqual([b.zmin, b.zmax], [0, 20]);
  }
  ok('loose stock is left out: a freed frame and thin tabs go, a frame that still holds the part stays');
}
console.log('All carry-over tests passed.');
