// Safety checks shared by the simulation and the post dialog. No DOM or app state, so they can be tested in Node.

// Throws if any operation can't be posted, naming each one, so nothing is silently left out of a program.
export function requireComplete(ops, usable) {
  const missing = ops.filter(o => !o || !usable(o));
  if (missing.length) {
    const names = missing.map(o => o?.name || 'a missing operation').join(', ');
    const it = missing.length > 1 ? 'them' : 'it';
    throw new Error(`Can't post ${names}: no toolpath or no tool. Fix ${it}, or leave ${it} out of the program.`);
  }
  return ops;
}

// Where a straight move from a to b first enters a clamp / keep-out box grown by `radius` in X and Y.
// Returns the fraction along the move (0..1), or null if it never enters. Checks the whole move, not just its end.
// `bottom` / `top` are the Z range to test the tool tip against (defaults: anything below the box top).
export function sweptBox(a, b, box, radius, bottom = -Infinity, top = box.ztop) {
  const min = [box.xmin - radius, box.ymin - radius, bottom];
  const max = [box.xmax + radius, box.ymax + radius, top];
  let enter = 0, exit = 1;
  for (let i = 0; i < 3; i++) {
    const d = b[i] - a[i];
    if (!d) {
      if (a[i] < min[i] || a[i] > max[i]) return null;
      continue;
    }
    const u = (min[i] - a[i]) / d, v = (max[i] - a[i]) / d;
    enter = Math.max(enter, Math.min(u, v));
    exit = Math.min(exit, Math.max(u, v));
    if (exit < enter) return null;
  }
  return enter;
}

// Reads a program the way a controller does (modal motion, units and positioning) and returns problems
// as [['bad', message], ...]. Catches what simple text searches miss, such as "G01X5" or a modal "X2" after M5.
export function inspectMotion(code) {
  let units = null, absolute = false, sawG90 = false, spindle = false, motion = null;
  let badNumber = false, unitsChanged = false, earlyMove = false, cutsWithSpindleOff = 0;
  for (const raw of code.split('\n')) {
    const line = raw.replace(/\([^)]*\)|;.*/g, '').toUpperCase();
    if (!line.trim()) continue;
    if (/[A-Z]\s*(?:[-+]?INFINITY|NAN|UNDEFINED)/.test(line)) badNumber = true;
    const words = [...line.matchAll(/([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g)];
    let special = false; // probing, offsets and homing moves are not cutting moves
    for (const [, letter, num] of words) {
      const n = Number(num);
      if (letter === 'G') {
        if (n === 20 || n === 21) { if (units !== null && units !== n) unitsChanged = true; units = n; }
        if (n === 90) { absolute = true; sawG90 = true; }
        if (n === 91) absolute = false;
        if ([0, 1, 2, 3, 80, 81, 82, 83, 84].includes(n)) motion = n;
        if ((n >= 38 && n < 39) || [10, 28, 30, 31, 53, 92].includes(n)) special = true;
      }
      if (letter === 'M' && (n === 3 || n === 4)) spindle = true;
      if (letter === 'M' && n === 5) spindle = false;
    }
    if (special || !words.some(w => 'XYZ'.includes(w[1]))) continue;
    if (units === null || !absolute) earlyMove = true;
    if (motion !== null && motion !== 0 && motion !== 80 && !spindle) cutsWithSpindleOff++;
  }
  const out = [];
  if (badNumber) out.push(['bad', 'The program contains an invalid number (NaN or Infinity). Regenerate the toolpaths.']);
  if (units === null) out.push(['bad', 'No units command (G20/G21): the machine could read mm as inches.']);
  else if (unitsChanged) out.push(['bad', 'The units change partway through the program.']);
  if (!sawG90) out.push(['bad', 'No G90 (absolute positioning).']);
  if (earlyMove && units !== null && sawG90) out.push(['bad', 'A move comes before the units and G90 are set, or while in G91.']);
  if (cutsWithSpindleOff) out.push(['bad', `${cutsWithSpindleOff} cutting move(s) happen while the spindle is off.`]);
  return out;
}
