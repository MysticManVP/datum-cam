// A complete plan from fixed rules, without AI: face, rough, rough what the big cutter left, finish walls, floors and curves,
// then holes and threads. Same format as the AI's plan, so everything after it (limits, order, checks) is shared. It works
// offline, and the AI gets it as a draft to improve. No DOM or app state.
import { holeTool, reachOf as reach } from './partcheck.js';

const mm = v => String(+Number(v).toFixed(3));

/**
 * s: { summary (partSummary), chain: [tool ids, biggest first: the fewest end mills that reach what can be reached], tools, limits, quality, deburr,
 *      habits(type, tool) -> params the user always sets, side: { levels, order } when this is one side of several }
 */
export function autoPlan(s) {
  const { summary: p, tools, limits = {}, quality = '', deburr = false } = s, warnings = [], operations = [];
  const byId = id => tools.find(t => t.id === id), fits = t => !limits.maxToolDiameter || t.diameter <= limits.maxToolDiameter;
  const rough = /roughing only/i.test(quality), fine = /fine/i.test(quality);
  const add = (type, name, tool, params, reason) => operations.push({ type, name, toolId: tool.id, params: { ...params, ...(s.habits?.(type, tool) || {}) }, reason });
  const mills = tools.filter(t => ['flat', 'bull'].includes(t.type) && fits(t)).sort((a, b) => b.diameter - a.diameter);
  if (!mills.length) return { operations: [], summary: '', setupNotes: '', warnings: ['Your tool library has no end mill to cut with. Add one first.'] };
  const smallSide = Math.min(p.partSize.x, p.partSize.y), chain = (s.chain || []).map(byId).filter(t => t && fits(t));
  // roughing: the biggest end mill that isn't clumsy for this part and has some length
  const big = chain[0] || mills.find(t => t.diameter <= Math.max(3, smallSide / 3) && Number(t.fluteLength) >= t.diameter) || mills[mills.length - 1], rest = chain.slice(1);
  const topGap = p.stockTopZ - p.partTopZ, flatTop = p.flatLevels.some(f => Math.abs(f.z - p.partTopZ) < 0.05), depth = p.stockTopZ - p.partBottomZ;
  const below = p.flatLevels.some(f => f.z < p.partTopZ - 0.05), margin = p.stockSize.x - p.partSize.x > 0.1 || p.stockSize.y - p.partSize.y > 0.1, curved = p.freeformAreaPercent >= 3;
  if (topGap > 0.05 && flatTop) {
    const wide = tools.filter(t => ['face', 'flat'].includes(t.type) && fits(t)).sort((a, b) => b.diameter - a.diameter)[0] || big;
    add('face', 'Face the top', wide, {}, `Takes the ${mm(topGap)} mm above the part off in one flat pass`);
  }
  // how deep the roughing cutter gets before its holder is in the way
  const deepest = reach(big) - 1, floor = Math.max(p.partBottomZ, p.stockTopZ - deepest), short = depth > deepest + 0.05;
  if (below || margin || curved) {
    add('adaptive', `Rough out, Ø${mm(big.diameter)}`, big, { radialLeave: rough ? 0.2 : 0.3, axialLeave: 0.2, ...(short ? { bottom: +mm(floor) } : {}) }, 'Clears most of the material with an even load on the cutter');
    if (short) warnings.push(`Ø${mm(big.diameter)} only reaches ${mm(deepest)} mm down, so it stops at Z${mm(floor)}. The part goes to Z${mm(p.partBottomZ)}: set a longer stickout if the tool allows it.`);
    for (const t of rest) add('adaptive', `Rough the corners, Ø${mm(t.diameter)}`, t, { restOnly: true, radialLeave: rough ? 0.2 : 0.3, axialLeave: 0.2, ...(p.stockTopZ - reach(t) + 1 > p.partBottomZ ? { bottom: +mm(p.stockTopZ - reach(t) + 1) } : {}) }, 'Only what the bigger cutter could not get into');
    if (!rough) {
      const wall = rest[rest.length - 1] || big, wallFloor = Math.max(p.partBottomZ, p.stockTopZ - reach(wall) + 1);
      // walls to full depth with the big cutter too, when the small one is too short for them
      if (wall !== big && wallFloor > p.partBottomZ + 0.05) add('contour', `Finish walls, Ø${mm(big.diameter)}`, big, { radialLeave: 0, axialLeave: 0, ...(fine ? { springPasses: 2 } : {}), ...(short ? { bottom: +mm(floor) } : {}) }, 'Brings the long walls to size');
      add('contour', `Finish walls, Ø${mm(wall.diameter)}`, wall, { radialLeave: 0, axialLeave: 0, ...(fine ? { springPasses: 2 } : {}), ...(wallFloor > p.partBottomZ + 0.05 ? { bottom: +mm(wallFloor) } : {}) }, 'Brings the walls to size, into the corners');
      const ball = curved ? tools.filter(t => t.type === 'ball' && fits(t)).sort((a, b) => b.diameter - a.diameter)[0] : null;
      if (ball) add('scallop', `Finish curved surfaces, Ø${mm(ball.diameter)} ball`, ball, { minSlope: 2, maxSlope: 80, ...(fine ? { stepover: +mm(ball.diameter * 0.05) } : {}) }, 'Even, fine passes over everything that is not flat or upright');
      else if (curved) warnings.push('The part has curved surfaces and you have no ball end mill, so they stay stepped.');
      if (below || flatTop) for (const t of [big, ...rest]) add('flat', `Finish floors, Ø${mm(t.diameter)}`, t, { radialLeave: 0, axialLeave: 0 }, 'Takes the last thin layer off flat areas');
    }
  }
  // holes, by size
  const sizes = new Map(); for (const h of p.holes || []) { const k = mm(h.diameter); if (!sizes.has(k)) sizes.set(k, []); sizes.get(k).push(h); }
  for (const [d, list] of sizes) {
    const deepestHole = list.reduce((a, b) => (b.needs || b.depth) > (a.needs || a.depth) ? b : a), how = holeTool(deepestHole, tools.filter(fits)), D = Number(d);
    if (!how) { if (!rough || D < big.diameter * 1.2) warnings.push(`Ø${d} holes are left out: no drill or end mill in your library fits them and reaches the bottom.`); continue; }
    const pick = { holeSelect: 'diameter range', minDia: +mm(D - 0.06), maxDia: +mm(D + 0.06) }, n = `${list.length > 1 ? `${list.length} holes` : 'hole'} Ø${d}`;
    if (how.how === 'drill') add('drill', `Drill ${n}`, how.tool, { ...pick, cycle: deepestHole.depth > D * 3 ? 'peck' : 'drill' }, 'You have a drill of this size');
    else add(D > how.tool.diameter * 2.2 ? 'circular' : 'bore', `Bore ${n}`, how.tool, pick, 'No drill of this size, so an end mill spirals it out');
    const thread = list[0].tapDrillFor;
    if (thread) {
      const major = Number(/M([\d.]+)/.exec(thread)?.[1]), mill = tools.filter(t => t.type === 'thread' && t.diameter < D - 0.2).sort((a, b) => b.diameter - a.diameter)[0];
      if (mill) { add('thread', `Thread ${thread}`, mill, { ...pick }, `Ø${d} is the drill size for ${thread}`); warnings.push(`The Ø${d} holes are threaded ${thread} because their size matches. If they are plain holes, delete “Thread ${thread}”.`); }
      else if (major) warnings.push(`The Ø${d} holes could be ${thread} threads. You have no thread mill that fits, so they are left plain.`);
    }
  }
  if (deburr) { const v = tools.find(t => ['chamfer', 'vbit'].includes(t.type) && fits(t)); if (v) add('chamfer2d', 'Break the edges', v, { width: 0.3 }, 'You asked for chamfered edges'); else warnings.push('No chamfer tool or V-bit for the edges.'); }
  const n = new Set(operations.map(o => o.toolId)).size;
  return { summary: `${operations.length} operations with ${n} cutter${n === 1 ? '' : 's'}: ${rough ? 'roughing' : 'roughing, then finishing'}${sizes.size ? ', then holes' : ''}. Made from fixed rules, without AI.`,
    setupNotes: 'Hold the part so that nothing is in the way of the outside walls: tape and glue, a fixture, or tabs you add yourself. Zero as shown in the setup.', operations, warnings, newTools: [] };
}

// Which cutters suit this job, before anything is planned: those of the instant plan, a drill and a tap or thread mill for each
// hole size, a spot drill when there is something to drill, and a ball end mill for curved surfaces.
// Returns Map tool id -> why. Empty when nothing is known yet.
export function suggestTools({ draft, holes = [], tools, limits = {}, deburr = false, curved = false }) {
  const out = new Map(), fits = t => t && (!limits.maxToolDiameter || t.diameter <= limits.maxToolDiameter), put = (t, why) => { if (fits(t) && !out.has(t.id)) out.set(t.id, why); };
  for (const o of draft?.operations || []) put(tools.find(t => t.id === o.toolId), o.name);
  let drilled = false;
  for (const h of holes) {
    const D = h.diameter, how = holeTool(h, tools.filter(fits)); if (how) put(how.tool, `Holes Ø${mm(D)}`); if (how?.how === 'drill') drilled = true;
    const [, major, pitch] = /M([\d.]+)(?:×([\d.]+))?/.exec(h.tapDrillFor || '') || [];
    if (major) { put(tools.find(t => t.type === 'tap' && Math.abs(t.diameter - major) < 0.05 && (!pitch || !t.pitch || Math.abs(t.pitch - pitch) < 0.01)), `Thread ${h.tapDrillFor}`); put(tools.filter(t => t.type === 'thread' && t.diameter < D - 0.2).sort((a, b) => b.diameter - a.diameter)[0], `Thread ${h.tapDrillFor}`); }
  }
  if (drilled) put(tools.find(t => t.type === 'spot'), 'Marks the holes before drilling');
  if (curved) put(tools.filter(t => t.type === 'ball' && fits(t)).sort((a, b) => b.diameter - a.diameter)[0], 'Curved surfaces');
  if (deburr) put(tools.find(t => ['chamfer', 'vbit'].includes(t.type) && fits(t)), 'Breaks the edges');
  return out;
}
