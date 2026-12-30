// Runs programs on a pretend grblHAL machine with real tool lengths, a tool length sensor, stock and clamps, and fails on
// any unsafe move. The tool-change rules follow grblHAL's own tool_change.c ($341=3) and ncSender's tool changer plugin.
// Run: node test/safemotion.test.mjs
import assert from 'node:assert/strict';
import { postProcess, postSetups, sensorProblem } from '../public/js/post.js';
import { restartEntries } from '../public/js/restart.js';
import { inspectMotion } from '../public/js/checks.js';

const PULLOFF = 1, LEN = { 1: 40, 2: 62, 3: 25 }, SENSOR = { x: 5, y: 5, z: -110 };
// part coordinates -> machine coordinates of the tool TIP; the stock top is Z0 in the part
const ORIGIN = { G54: [100, 100, -100], G55: [300, 100, -95] };
const STOCK = { xmin: -5, ymin: -5, xmax: 125, ymax: 65, ztop: 0 }, CLAMP = { xmin: 60, ymin: -5, xmax: 70, ymax: 15, ztop: 18 }, SAFE = 28;
const P = { G54: 0, G55: 1 };

class Machine {
  constructor(o = {}) {
    Object.assign(this, { by: 'grblhal', restore: false, loaded: 1, ctrl: 0, tlo: 0, ref: null, wait: 5, pullback: true }, o);
    this.home(); this.off = { G54: [0, 0, 0], G55: [0, 0, 0] }; this.cuts = []; this.log = [];
  }
  home() { this.m = [-PULLOFF + 0, 0, 0]; this.m = [1, 1, -PULLOFF]; this.ref = null; } // homing forgets the reference, not the length
  zero(wo = 'G54') { const O = ORIGIN[wo]; this.off[wo] = [O[0], O[1], O[2] + LEN[this.loaded] - this.tlo]; } // touch off with the loaded tool
  tip(m = this.m) { return [m[0], m[1], m[2] - LEN[this.loaded]]; }
  fail(why) { throw new Error(`UNSAFE: ${why}\n${this.log.slice(-12).join('\n')}`); }
  go(to, rapid, feed) {
    if (to[2] > -PULLOFF + 1e-6) this.fail(`Z ${to[2]} is above the travel (soft limit)`);
    const a = this.tip(), b = this.tip(to), O = ORIGIN[this.real || this.wo], n = 60;
    for (let i = 0; i <= n; i++) {
      const p = a.map((v, k) => v + (b[k] - v) * i / n - O[k]);
      for (const [name, bx] of [['stock', STOCK], ['clamp', CLAMP]]) {
        const inside = p[0] > bx.xmin - 3 && p[0] < bx.xmax + 3 && p[1] > bx.ymin - 3 && p[1] < bx.ymax + 3 && p[2] < bx.ztop - 1e-3;
        if (!inside || (i === 0 && b[2] >= a[2])) continue;
        const straightUp = Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6 && b[2] > a[2];
        if (straightUp) continue;
        if (rapid) this.fail(`rapid into the ${name} at ${p.map(v => v.toFixed(2))}`);
        if (name === 'clamp') this.fail('cut into the clamp');
        if (!this.rpm) this.fail('in the material with the spindle off');
        if (!this.upToSpeed) this.fail('in the material before the spindle is up to speed');
      }
    }
    this.m = to;
    if (!rapid) this.cuts.push(this.tip().map((v, k) => v - O[k]));
  }
  probe() { this.go([this.m[0], this.m[1], -PULLOFF], true); this.go([SENSOR.x, SENSOR.y, -PULLOFF], true); this.m = [SENSOR.x, SENSOR.y, SENSOR.z + LEN[this.loaded]]; const z = this.m[2]; this.m = [SENSOR.x, SENSOR.y, -PULLOFF]; return z; }
  m6(n) {
    if (this.rpm) this.fail('tool change with the spindle on');
    if (this.ctrl === n) return; // both skip a tool they think is loaded
    if (this.by === 'ncsender') { // plugin: absolute lengths, keeps a zero that was set before the first measurement
      let keep = 0;
      if (!this.tlo && this.ctrl > 0) { keep = this.probe(); for (const w in this.off) this.off[w][2] -= keep; }
      this.loaded = this.ctrl = n; this.tlo = this.probe(); return;
    }
    const at = [...this.m], old = this.tlo;
    this.go([at[0], at[1], -PULLOFF], true);
    this.loaded = n; // swapped by hand, then cycle start
    const z = this.lastProbe = this.probe();
    if (this.ref === null) this.ref = z; else this.tlo = z - this.ref;
    this.go([at[0], at[1], -PULLOFF], true);
    if (this.restore) this.go([at[0], at[1], at[2] - old + this.tlo], true);
    this.ctrl = n;
  }
  run(code, { onPause } = {}) {
    let abs = true, g = null, k = 1; this.wo = 'G54'; this.rpm = 0; this.upToSpeed = false; this.stopped = false;
    for (const raw of code.split('\n')) {
      this.log.push(raw);
      const line = raw.replace(/\([^)]*\)/g, '').trim(); if (!line) continue;
      if (line === '$TLR') { assert.ok(this.lastProbe !== undefined); this.ref = this.lastProbe; continue; }
      const w = [...line.matchAll(/([A-Z])(-?[\d.]+)/g)].map(m => [m[1], +m[2]]), val = l => w.find(x => x[0] === l)?.[1], has = (l, n) => w.some(x => x[0] === l && x[1] === n);
      if (has('G', 20)) k = 25.4; if (has('G', 21)) k = 1; if (has('G', 90)) abs = true; if (has('G', 91)) abs = false;
      for (const wo in P) if (has('G', +wo.slice(1))) this.wo = wo;
      if (has('G', 49)) { this.tlo = 0; continue; }
      if (has('G', 10)) { const wo = Object.keys(P)[val('P') - 1]; this.off[wo][2] = this.m[2] - this.tlo - val('Z') * k; continue; }
      if (has('G', 4)) { if (this.rpm && val('P') >= this.wait) this.upToSpeed = true; continue; }
      if (has('M', 61)) { this.ctrl = val('Q'); continue; }
      if (has('M', 6)) { this.m6(val('T')); continue; }
      if (has('M', 3)) { if (this.rpm !== val('S')) this.upToSpeed = false; this.rpm = val('S'); continue; }
      if (has('M', 5)) { if (this.rpm && this.tip()[2] - ORIGIN[this.wo][2] < -1e-3 && this.cuts.length) this.fail('spindle stopped inside the material'); this.rpm = 0; this.upToSpeed = false; continue; }
      if (has('M', 0)) { if (this.rpm) this.fail('pause with the spindle on'); if (onPause?.(this) === 'stop') { this.stopped = true; return this; } continue; }
      if (has('M', 30)) return this;
      const z53 = has('G', 53);
      for (const n of [0, 1]) if (has('G', n)) g = n;
      const O = this.off[this.wo], to = [...this.m];
      ['X', 'Y', 'Z'].forEach((l, i) => { const v = val(l); if (v === undefined) return; assert.ok(abs, 'G91 move'); to[i] = v * k + (z53 ? 0 : O[i] + (i === 2 ? this.tlo : 0)); });
      if (!['X', 'Y', 'Z'].some(l => val(l) !== undefined)) continue;
      this.go(to, g === 0);
    }
    this.fail('no M30');
  }
}

const mv = (...m) => new Float32Array(m.flat());
// clearance differs per operation, so a move between two of them could cut a corner through the clamp
const cut = (name, n, x, y, clear = 10, rpm = 18000) => ({ op: { name, type: 'face', feeds: { rpm, feed: 1000, plunge: 250 } }, tool: { number: n, diameter: 6, type: 'flat', name: 'tool ' + n },
  moves: mv([0, x, y, clear], [2, x, y, -2 - n], [1, x + 20, y, -2 - n], [1, x + 20, y + 10, -2 - n], [0, x + 20, y + 10, clear]) });
const step = (manualKind, manualText = '') => ({ op: { name: 'Step', type: 'manual', params: { manualKind, manualText } }, tool: null, moves: new Float32Array(0) });
const JOB = [cut('A', 1, 10, 5, 30), cut('A2', 1, 85, 5, 10), step('pause', 'look'), cut('B', 2, 10, 30), cut('B2', 2, 85, 30, 10, 12000), step('custom code', 'G91\nG90 G20'), cut('C', 3, 40, 40), cut('A3', 1, 85, 45)];
const base = { post: 'grblHAL', units: 'mm', wcs: [0, 0, 0], safeZ: SAFE, topGap: 3 };
// every cut has to end up exactly where it was planned, whatever the length of the tool
const want = job => job.flatMap(e => { const out = []; for (let i = 0; i < e.moves.length; i += 4) if (e.moves[i]) out.push([...e.moves.slice(i + 1, i + 4)]); return out; });
const same = (mc, job, what, tol = 0.01) => {
  const got = mc.cuts.filter(c => c[2] < -1e-3), exp = want(job).filter(c => c[2] < -1e-3);
  assert.equal(got.length, exp.length, what + ': number of cuts');
  got.forEach((c, i) => c.forEach((v, a) => assert.ok(Math.abs(v - exp[i][a]) < tol, `${what}: cut ${i} at ${c.map(q => q.toFixed(3))}, planned ${exp[i]}`)));
};
const okHeight = mc => { const h = mc.tip()[2] - ORIGIN[mc.wo][2]; return Math.abs(h - SAFE) < 0.05 ? 'go' : 'stop'; }; // the operator at the height check
// only the first M0 is the height check; the others are ordinary pauses
const careful = () => { let n = 0; return mc => (n++ ? 'go' : okHeight(mc)); };

// ---- tool length sensor, measured by grblHAL
const sensor = { toolChange: 'sensor', sensor: { by: 'grblhal', check: true } };
for (const units of ['mm', 'inch']) for (const wcs of [[0, 0, 0], [0, 0, -4]]) {
  const code = postProcess(JOB, { ...base, ...sensor, units, wcs });
  assert.deepEqual(inspectMotion(postProcess(JOB.filter(e => e.op.name !== 'Step'), { ...base, ...sensor, units, wcs })), [], 'G-code check');
  const setZero = mc => { mc.zero(); mc.off.G54[2] += wcs[2]; };
  for (const restore of [false, true]) {
    const what = `${units} wcs ${wcs[2]} restore ${restore}`;
    // a normal morning: home, load tool 1, set zero, start
    let mc = new Machine({ restore }); setZero(mc);
    mc.run(code, { onPause: careful() }); assert.ok(!mc.stopped, what); same(mc, JOB, what);
    // the next part without setting zero again: load tool 1 and start
    mc.cuts = []; mc.loaded = 1; mc.run(code, { onPause: careful() }); assert.ok(!mc.stopped); same(mc, JOB, what + ', second part');
    // stopped halfway with tool 2, whose length the controller keeps; then homed, tool 1 in, zero set again
    mc = new Machine({ restore }); setZero(mc); let n = 0;
    mc.run(code, { onPause: () => (++n === 2 ? 'stop' : 'go') }); assert.ok(mc.stopped);
    mc.tlo = 22; mc.ctrl = 2; mc.cuts = []; mc.home(); mc.loaded = 1; setZero(mc);
    mc.run(code, { onPause: careful() }); assert.ok(!mc.stopped, what); same(mc, JOB, what + ', after a stop');
    // the same, but zero is NOT set again: the height check shows it before anything is cut
    mc = new Machine({ restore, tlo: 22, ctrl: 2 }); mc.tlo = 0; setZero(mc); mc.tlo = 22;
    mc.run(code, { onPause: careful() }); assert.ok(mc.stopped, 'the height check catches a wrong zero'); assert.equal(mc.cuts.filter(c => c[2] < 0).length, 0);
    // the controller already thinks tool 1 is loaded: it has to be measured all the same
    mc = new Machine({ restore, ctrl: 1 }); setZero(mc); mc.run(code, { onPause: careful() }); same(mc, JOB, what + ', tool 1 known');
  }
  // an old reference from an earlier job, not homed since (with "restore position" off, as the guide says)
  const mc = new Machine({ tlo: 7, ctrl: 3 }); mc.ref = -200; setZero(mc); mc.run(code, { onPause: careful() }); same(mc, JOB, `${units} old reference`);
}
// ---- one file per operation: the first sets the reference, the others keep it
{
  const mc = new Machine(); mc.zero(); const jobs = JOB.filter(e => e.tool);
  jobs.forEach((e, i) => mc.run(postProcess([e], { ...base, ...sensor, sensorStart: i ? 'keep' : 'zero' }), { onPause: careful() }));
  same(mc, jobs, 'separate files');
}
// ---- measured by ncSender's plugin
{
  const code = postProcess(JOB, { ...base, toolChange: 'sensor', sensor: { by: 'ncsender' } });
  assert.doesNotMatch(code, /M61|TLR|G49|G10/, 'the plugin keeps the lengths itself');
  const mc = new Machine({ by: 'ncsender', ctrl: 1 }); mc.zero(); mc.run(code, { onPause: careful() }); assert.ok(!mc.stopped); same(mc, JOB, 'ncSender');
  // ncSender didn't know the tool when the zero was set, so it doesn't keep it. The operator has the stop button while
  // the tool comes down slowly with the spindle off: nothing rapid may happen before that.
  const lost = new Machine({ by: 'ncsender', ctrl: 0 }); lost.zero(); assert.throws(() => lost.run(code), /spindle off[\s\S]*\(height check\)$/m);
  assert.ok(code.indexOf('Going down slowly') < code.indexOf('(height check)') && /F500 \(height check\)/.test(code));
  assert.match(code, /^\(Set T1 as the current tool in ncSender, THEN .* The other tools are measured on the sensor\.\)$/m, 'server/ncsender.js reads this line');
}
// ---- by hand: Z zero set again at every tool change
{
  const code = postProcess(JOB, { ...base, toolChange: 'pause' }), order = [null, 2, 3, 1]; let i = 0; // the first M0 is the planned pause
  const mc = new Machine(); mc.zero();
  mc.run(code, { onPause: m => { const t = order[i++]; if (t) { m.loaded = t; m.zero(); } return 'go'; } });
  same(mc, JOB, 'by hand');
}
// ---- two setups in one program, each with its own zero
{
  const a = [cut('A', 1, 10, 5), cut('B', 2, 10, 30)], b = [cut('C', 2, 10, 5), cut('D', 3, 10, 30)];
  const code = postSetups([{ name: 'Top', workOffset: 'G54', entries: a }, { name: 'Flip', workOffset: 'G55', entries: b }], { ...base, ...sensor });
  const mc = new Machine(); mc.zero('G54'); let n = 0;
  mc.run(code, { onPause: m => { if (n++) m.zero('G55'); return 'go'; } });
  same(mc, [...a, ...b], 'two setups');
}
// ---- restart files
{
  const e = JOB[3], i = 8, at = [10, 30, -4], left = JOB.slice(3), entries = restartEntries(left, i, at, { safeZ: SAFE, stockTop: 0 });
  const planned = [{ moves: entries[0].moves }, ...left.slice(1)];
  assert.ok(entries.some(x => x.op.type === 'manual'), 'program steps after the restart point stay in');
  // homed after the crash, tool 2 in, zero set again with tool 2
  let mc = new Machine({ tlo: 22, ctrl: 2, loaded: 2 }); mc.zero();
  mc.run(postProcess(entries, { ...base, ...sensor, sensorStart: 'zero' }), { onPause: careful() }); assert.ok(!mc.stopped); same(mc, planned, 'restart, new zero');
  // not homed: the reference still holds
  mc = new Machine(); mc.zero(); const full = postProcess(JOB, { ...base, ...sensor }); let n = 0;
  mc.run(full, { onPause: () => (++n === 2 ? 'stop' : 'go') }); mc.cuts = [];
  mc.run(postProcess(entries, { ...base, ...sensor, sensorStart: 'keep' })); same(mc, planned, 'restart, kept reference');
  // work offset and tool-change mode are the job's own
  const g55 = postProcess(entries, { ...base, workOffset: 'G55', toolChange: 'pause' });
  assert.match(g55, /^G55$/m); assert.doesNotMatch(g55, /^G54$/m); assert.doesNotMatch(g55, /M6/);
  mc = new Machine({ loaded: 2 }); mc.zero('G55'); const order = [3, 1]; mc.run(g55, { onPause: m => { m.loaded = order.shift(); m.zero('G55'); return 'go'; } }); same(mc, planned, 'restart on G55');
  // slowdowns stay with their moves
  const caps = Float32Array.from([0, .1, .2, .3, 0]), withCaps = restartEntries([{ ...e, caps }], 8, at, { safeZ: SAFE, stockTop: 0 })[0];
  assert.deepEqual([...withCaps.caps].map(v => +v.toFixed(2)), [0, 0, 0, .2, .3, 0]);
  // tapping: finished holes are not tapped again
  const holes = [10, 20, 30].map(x => ({ x, y: 5, top: 0, bottom: -8 })), moves = mv(...holes.flatMap(h => [[0, h.x, 5, 10], [1, h.x, 5, -8], [1, h.x, 5, 3]]));
  const tap = { op: { name: 'Tap', type: 'tap', feeds: { rpm: 300, feed: 300, plunge: 300 } }, tool: { number: 3, type: 'tap', diameter: 6, pitch: 1 }, moves, cycle: { holes, pitch: 1, mode: 'floating', retractZ: 3, safeZ: 10 } };
  assert.deepEqual(restartEntries([tap], 12, [20, 5, 10], { safeZ: 28, stockTop: 0 })[0].cycle.holes.map(h => h.x), [20, 30]);
  const g = postProcess([tap], { ...base, toolChange: 'pause' }).split('\n'), across = g.findIndex(l => l === 'G0 X20 Y5');
  assert.equal(g[across - 1], 'G0 Z10', 'up between tapped holes');
}
// ---- details
{
  const two = [cut('A', 1, 10, 5, 30), cut('B', 1, 85, 5, 10)];
  assert.match(postProcess(two, { ...base, toolChange: 'pause' }), /^G53 G0 Z-3$/m); assert.match(postProcess(two, { ...base, units: 'inch', toolChange: 'pause' }), /^G53 G0 Z-0\.1181$/m);
  assert.doesNotMatch(postProcess(two, { ...base, homed: false, toolChange: 'pause' }), /G53/, 'no machine heights on a machine that does not home');
  assert.throws(() => postProcess(two, { ...base, ...sensor, homed: false }), /homes/); assert.throws(() => postProcess(two, { ...base, ...sensor, post: 'marlin' }), /grblHAL/);
  assert.equal(sensorProblem('grbl', { by: 'ncsender' }), ''); assert.match(sensorProblem('grbl', { by: 'grblhal' }), /grblHAL/);
  // the pretend machine really does catch mistakes
  const bad = postProcess(two, { ...base, toolChange: 'pause' });
  for (const [why, from, to] of [['clamp', /G0 X85 Y5\n/, 'G0 X85 Y5 Z10\n'], ['up to speed', /G4 P5\n/, ''], ['spindle off', /S18000 M3\n/, ''], ['soft limit', /G53 G0 Z-3/, 'G53 G0 Z0']]) {
    const broken = why === 'clamp' ? bad.replace('G0 X85 Y5\nZ10', 'G0 X85 Y5 Z10').replace(/G0 X85 Y5\n/, 'G0 X85 Y5 Z10\n').replace(/G0 Z30\nG0 X85/, 'G0 X85') : bad.replace(from, to);
    assert.notEqual(broken, bad, why); const mc = new Machine(); mc.zero(); assert.throws(() => mc.run(broken), new RegExp(why));
  }
}
console.log('safe motion tests passed');
