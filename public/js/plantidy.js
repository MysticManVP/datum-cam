// Every plan goes through here before it is used, whoever made it: rules of the workshop that do not depend on the AI
// remembering them. Returns what was changed in plain words. No DOM or app state.
const CLEAR = new Set(['adaptive', 'adaptive2d', 'pocket']);
const AROUND = new Set([...CLEAR, 'face', 'contour', 'ramp', 'steepShallow', 'parallel', 'scallop', 'spiral', 'radial', 'morphedSpiral']);
const has = v => v !== undefined && v !== null && v !== '' && v !== 'auto' && Number.isFinite(Number(v));
const same = (a, b, skip) => { const pick = o => JSON.stringify(Object.entries(o || {}).filter(([k]) => !skip.includes(k)).sort((x, y) => x[0] < y[0] ? -1 : 1)); return pick(a) === pick(b); };

// Stock beside the part that is wider than the cutter: that much is never worth clearing
export const isWide = (margins, D) => !!margins && Object.values(margins).some(m => m > D + 1);

/**
 * plan: { operations: [{ type, name, toolId, params, feeds, reason }] }, tools: the cutters that may be used,
 * summary: { partTopZ, partBottomZ, stockTopZ }, margins: { left, right, front, back }, wholeStock: the user asked to clear everything
 */
export function tidyPlan(plan, { tools, summary: p, margins = null, wholeStock = false }) {
  const notes = [], tool = id => tools.find(t => t.id === id), D = o => Number(tool(o.toolId)?.diameter) || 0;
  let ops = (plan.operations || []).filter(o => o && o.type).map(o => ({ ...o, params: { ...(o.params || {}) } }));
  // a spot drill only marks holes
  for (const o of ops) {
    if (tool(o.toolId)?.type !== 'spot' || o.type !== 'drill') continue;
    const d = typeof o.params.spotOnly === 'boolean' ? 0 : Number(o.params.spotOnly); // (yes is not a depth)
    if (!(d > 0)) { o.params.spotOnly = 0.5; notes.push(`“${o.name}” only marks the holes, 0.5 mm deep: its tool is a spot drill.`); }
    else if (d > 1) { o.params.spotOnly = 1; notes.push(`“${o.name}” goes 1 mm deep at most: its tool is a spot drill.`); }
  }
  // one area cut up into operations for each depth is one operation that steps down
  const out = [];
  for (const o of ops) {
    const l = out[out.length - 1];
    if (l && CLEAR.has(o.type) && l.type === o.type && l.toolId === o.toolId && has(l.params.bottom) && has(o.params.top) && has(o.params.bottom) && Math.abs(l.params.bottom - o.params.top) < 0.35 && Number(o.params.bottom) < Number(l.params.bottom) && same(l.params, o.params, ['top', 'bottom', 'axialLeave'])) {
      l.params.bottom = Number(o.params.bottom); l.params.axialLeave = o.params.axialLeave ?? l.params.axialLeave; l._n = (l._n || 1) + 1; continue;
    }
    out.push(o);
  }
  for (const o of out) if (o._n) { o.name = String(o.name || '').replace(/[\s,–-]*\(?\b(level|depth|pass|step|layer)\s*\d+(\s*(of|\/)\s*\d+)?\)?/i, '') || o.name; notes.push(`“${o.name}” is one operation that steps down, instead of ${o._n}.`); delete o._n; }
  ops = out;
  // the rest of a big plate stays as it is
  if (!wholeStock) for (const o of ops) if (AROUND.has(o.type) && o.params.area !== undefined && !/^around/i.test(o.params.area) && isWide(margins, D(o))) { o.params.area = 'around the part'; notes.push(`“${o.name}” stays over the part and leaves the rest of the stock alone.`); }
  // nothing to clear or finish inside the outline: the cut around the outside does it all
  if (!wholeStock && p.insideArea !== undefined && p.insideArea <= 1 && !(p.freeformAreaPercent >= 3)) ops = ops.filter(o => { const drop = (CLEAR.has(o.type) || o.type === 'contour') && isWide(margins, D(o)); if (drop) notes.push(`Left out “${o.name}”: there is nothing to cut inside the outline, and one cut goes round the outside.`); return !drop; });
  // what was faced is not cut again: roughing starts at the part, and finishing the floors leaves out the top
  const face = ops.findIndex(o => o.type === 'face' && !(Number(o.params.axialLeave) > 0) && (!has(o.params.bottom) || Math.abs(o.params.bottom - p.partTopZ) < 0.02));
  if (face >= 0) for (const [i, o] of ops.entries()) {
    if (i < face) continue;
    if (CLEAR.has(o.type) && !wholeStock && (!has(o.params.top) || Number(o.params.top) > p.partTopZ)) o.params.top = p.partTopZ;
    if (o.type === 'flat' && (!has(o.params.top) || Number(o.params.top) >= p.partTopZ - 0.02)) o.params.top = +(p.partTopZ - 0.03).toFixed(3);
  }
  return { operations: ops, notes };
}

// Does a program that leaves the big stock alone still free the part? Only a 2D contour around the outside does.
export const cutsOutside = (ops, bottom) => ops.some(o => o.type === 'contour2d' && o.params?.side !== 'inside only' && (!has(o.params?.bottom) || Number(o.params.bottom) <= bottom + 0.05));
