// Turns what the engine measured about a part into a plain list: what can't be made, what needs care, and what would fix it.
// No DOM or app state, so Node can test it.

const mm = (v, d = 1) => String(+Number(v).toFixed(d));
const at = s => `near X${mm((s.x[0] + s.x[1]) / 2)} Y${mm((s.y[0] + s.y[1]) / 2)}`;

// What makes a hole, from the user's tools: { how, tool } or null
export function holeTool(h, tools) {
  const D = h.diameter, need = Math.max(h.depth, h.needs || 0), fits = t => t.diameter < D - 0.04, deep = t => (!(t.fluteLength > 0) || t.fluteLength >= h.depth - 0.5) && reachOf(t) >= need;
  const drill = tools.find(t => t.type === 'drill' && Math.abs(t.diameter - D) <= 0.06 && deep(t));
  if (drill) return { how: 'drill', tool: drill };
  const mill = tools.filter(t => ['flat', 'bull'].includes(t.type) && fits(t) && t.diameter >= D * 0.25).sort((a, b) => b.diameter - a.diameter).find(t => t.diameter <= D * 0.92 && reachOf(t) >= need) || null;
  if (mill) return { how: 'bore', tool: mill };
  return null;
}
export const reachOf = t => Math.max(Number(t.stickout) || 0, (Number(t.fluteLength) || 10) + (t.stickout ? 0 : 10));

/**
 * p: { size: {x,y,z}, stock: {x,y,z}, holes, corners: [{x,y,r,height}] (exact, from STEP), reach: { tight, reach }, sides: result of pickSides,
 *      thinWalls: [{ thickness, bbox }], floors: [{ z, thickness }], tools, limits, room: { x, y, z } (machine travel), threads: bool }
 * Returns { verdict: 'yes' | 'care' | 'no', items: [{ level: 'no' | 'care' | 'info', title, text, need? }] }
 */
export function checkPart(p) {
  const items = [], tools = p.tools || [], no = (title, text, need) => items.push({ level: 'no', title, text, ...(need ? { need } : {}) }), care = (title, text, need) => items.push({ level: 'care', title, text, ...(need ? { need } : {}) });
  // does it fit
  if (p.room) for (const a of ['x', 'y', 'z']) if (p.stock[a] > p.room[a] + 1e-6) no(`Too big for your machine in ${a.toUpperCase()}`, `The stock is ${mm(p.stock[a])} mm and the machine moves ${mm(p.room[a])} mm.`);
  // sides
  const sides = p.sides?.sides || [];
  if (p.sides?.missed) no('Some of it can’t be reached from any side', `About ${p.sides.missed.percent}% of the surface has material over it from every straight direction (an undercut or a closed space), around X${mm(p.sides.missed.box[0][0])}–${mm(p.sides.missed.box[0][1])}, Y${mm(p.sides.missed.box[1][0])}–${mm(p.sides.missed.box[1][1])}, Z${mm(p.sides.missed.box[2][0])}–${mm(p.sides.missed.box[2][1])}. It needs a tilted setup, a T-slot cutter, or a change to the design.`);
  if (sides.length > 1 || p.sides?.reorient) care(sides.length > 1 ? `Needs ${sides.length} sides: ${sides.map(s => s.name.toLowerCase()).join(', ')}` : 'Better the other way up', p.sides.reorient ? `Start with the ${sides[0].name.toLowerCase()} facing up. ${sides.length > 1 ? 'That needs the fewest turns.' : 'Then everything can be cut from one side.'}` : 'One setup can’t reach everything. “Plan the sides” sets them up for you.');
  // holes
  const missing = new Map();
  for (const h of p.holes || []) {
    if (holeTool(h, tools)) continue;
    const k = `${mm(h.diameter, 2)}|${Math.ceil(h.depth)}`; missing.set(k, { h, n: (missing.get(k)?.n || 0) + 1 });
  }
  for (const { h, n } of missing.values()) {
    const any = tools.some(t => (t.type === 'drill' && Math.abs(t.diameter - h.diameter) <= 0.06) || (['flat', 'bull'].includes(t.type) && t.diameter <= h.diameter * 0.92));
    no(`${n > 1 ? `${n} holes` : 'A hole'} Ø${mm(h.diameter, 2)} × ${mm(h.depth)} deep`, any ? `Your cutters of that size don’t reach the bottom: they have to stick out about ${Math.ceil(Math.max(h.depth, h.needs || 0) + 1)} mm there. If one can, set its Stickout in the tool library.` : 'You have no drill of that size, and no end mill that fits inside.', { type: 'drill', diameter: +mm(h.diameter, 2), reach: Math.ceil(Math.max(h.depth, h.needs || 0) + 2) });
  }
  for (const h of p.holes || []) if (h.depth > h.diameter * 8 && !items.some(i => i.title === 'Deep, narrow hole')) care('Deep, narrow hole', `Ø${mm(h.diameter, 2)} and ${mm(h.depth)} mm deep. Drill it in small pecks and clear the chips.`);
  const threads = [...new Set((p.holes || []).filter(h => h.tapDrillFor).map(h => h.tapDrillFor))];
  for (const t of threads) {
    const major = Number(/M([\d.]+)/.exec(t)?.[1]) || 0, pitch = Number(/×([\d.]+)/.exec(t)?.[1]) || 0, hole = Math.min(...p.holes.filter(h => h.tapDrillFor === t).map(h => h.diameter));
    if (!tools.some(x => (x.type === 'thread' && x.diameter < hole - 0.2) || (x.type === 'tap' && Math.abs(x.diameter - major) < 0.05 && Math.abs(x.pitch - pitch) < 0.01)))
      care(`No cutter for the ${t} threads`, 'If those holes are threaded, you need a tap or a thread mill that fits. If they are plain holes, ignore this.', { type: 'tap', diameter: major, pitch });
  }
  // the outside walls: the holder comes down beside the part
  const longest = Math.max(0, ...tools.filter(t => ['flat', 'bull'].includes(t.type) && !(p.limits?.maxToolDiameter < t.diameter)).map(reachOf));
  const outside = p.stock.x > p.size.x + 0.1 || p.stock.y > p.size.y + 0.1;
  if (outside && longest && p.size.z > longest + 0.05) no('The outside walls are too tall for your cutters', `They are ${mm(p.size.z)} mm tall and your longest end mill sticks out ${mm(longest)} mm. Set a longer Stickout if the tool allows it, or cut the lower part from the other side.`, { type: 'flat', stickout: Math.ceil(p.size.z + 2) });
  // corners and slots too tight for every cutter; and too deep for the holder
  const tight = (p.reach?.tight || []).filter(s => s.volume > 1), groups = new Map();
  for (const s of tight) { const k = s.fits ?? 'sharp'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
  const smallest = Math.min(...tools.filter(t => ['flat', 'bull', 'ball'].includes(t.type)).map(t => t.diameter));
  for (const [k, list] of groups) {
    const where = list.slice(0, 3).map(at).join('; ') + (list.length > 3 ? `, and ${list.length - 3} more` : ''), big = Math.max(...list.map(s => s.max));
    if (k === 'sharp') care('Sharp inside corners', `${where}. A round cutter always leaves a radius${Number.isFinite(smallest) ? `: with your smallest one it is ${mm(smallest / 2, 2)} mm` : ''}. If something square has to fit there, use a corner relief (dogbone).`);
    else {
      const deep = big > k * 4;
      (big > 0.5 ? no : care)(`Too tight for your cutters${list.length > 1 ? ` (${list.length} places)` : ''}`, `${where}. It takes an end mill of Ø${mm(k, 3)} or smaller, and up to ${mm(big)} mm deep${deep ? ', which is a lot for one that thin' : ''}. Without it, up to ${mm(big)} mm of material stays there.`, { type: 'flat', diameter: k, reach: Math.ceil(big + 2) });
    }
  }
  const deepest = [...(p.reach?.reach || [])].filter(s => s.volume > 2).sort((a, b) => b.needs - a.needs)[0];
  if (deepest) no('Too deep for your cutters as they are set', `${at(deepest)[0].toUpperCase() + at(deepest).slice(1)} the holder would hit the part before the cutter gets to the bottom. A tool has to stick out about ${deepest.needs} mm there. If one of yours can, set its Stickout in the tool library.`, { type: 'flat', stickout: deepest.needs });
  const rounds = [...new Set((p.corners || []).map(c => +mm(c.r, 2)))].sort((a, b) => a - b);
  if (rounds.length) items.push({ level: 'info', title: `Smallest inside corner: radius ${rounds[0]} mm`, text: `Exact, from the CAD file. An end mill of Ø${mm(rounds[0] * 2, 2)} or smaller can follow it.` });
  // weak places
  const thin = [...(p.thinWalls || [])].sort((a, b) => a.thickness - b.thickness)[0];
  if (thin) care(`Thin wall: ${mm(thin.thickness, 2)} mm`, `${mm(p.size.z)} mm tall, near X${mm((thin.bbox[0] + thin.bbox[2]) / 2)} Y${mm((thin.bbox[1] + thin.bbox[3]) / 2)}. It can bend or buzz while it is cut: take light passes and finish it level by level.`);
  const floor = [...(p.floors || [])].sort((a, b) => a.thickness - b.thickness)[0];
  if (floor && floor.thickness < 1) care(`Thin floor: ${mm(floor.thickness, 2)} mm`, 'Support it from below, or it will lift and get thinner than drawn.');
  const verdict = items.some(i => i.level === 'no') ? 'no' : items.some(i => i.level === 'care') ? 'care' : 'yes';
  return { verdict, items: items.sort((a, b) => ['no', 'care', 'info'].indexOf(a.level) - ['no', 'care', 'info'].indexOf(b.level)) };
}
export const VERDICTS = { yes: 'You can make this', care: 'You can make this, with care', no: 'Not completely, with what you have' };

// Cutters that would solve it, for the shopping hint: one line each
export const shopping = check => [...new Set(check.items.filter(i => i.need?.diameter).map(i => `Ø${i.need.diameter} mm ${{ drill: 'drill', tap: 'tap or thread mill', flat: 'end mill' }[i.need.type]}${i.need.reach ? `, reaching ${i.need.reach} mm` : ''}`))];
