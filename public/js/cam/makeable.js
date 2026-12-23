// "Can I make this?" before any toolpath: how close can the user's own cutters get to the part from above? Every cutter is
// pressed onto the part everywhere it fits, its holder included, and what none of them can reach is reported with the size of
// cutter that would. Pure geometry, no DOM.
import { clMap, cloneGrid, NEG } from './field.js';
import { leftoverSpots } from './leftover.js';
import { holderGeom } from '../tools.js';

const MILLS = new Set(['flat', 'bull', 'ball', 'face']);
const DRILL_SIZES = [6, 5, 4, 3.175, 3, 2.5, 2, 1.5, 1, 0.8, 0.5];

// The lowest surface a tool leaves behind: touch the part everywhere (clMap), then take the underside of all those positions.
// The second step is the first one turned upside down.
function carve(H, tool, holder = null) {
  const cl = clMap(H, tool, 0, 0);
  if (holder) { const top = clMap(H, { type: 'flat', diameter: holder.holderD }, 0, 0).data; for (let k = 0; k < cl.data.length; k++) if (top[k] - holder.stickout > cl.data[k]) cl.data[k] = top[k] - holder.stickout; }
  const neg = cloneGrid(cl, Float32Array.from(cl.data, v => -v)), out = clMap(neg, tool, 0, 0).data;
  for (let k = 0; k < out.length; k++) out[k] = -out[k];
  return out;
}

// H: heights of the part from above. holes: recognised holes a drill, tap or bore can make (they are left out here).
export function reachable(H, tools, bounds, { holes = [], spindle = null, maxDiameter = Infinity } = {}) {
  const mills = tools.filter(t => MILLS.has(t.type) && t.diameter > 0 && t.diameter <= maxDiameter);
  const n = H.data.length, best = new Float32Array(n).fill(Infinity), ideal = new Float32Array(n).fill(Infinity);
  const lower = (into, s) => { for (let k = 0; k < n; k++) if (s[k] < into[k]) into[k] = s[k]; };
  const left0 = s => { let v = 0; for (let k = 0; k < n; k++) if (H.data[k] > NEG) v += Math.max(0, Math.min(s[k], bounds.zmax) - H.data[k] - 0.12) * H.res * H.res; return v; };
  const each = [];
  for (const t of mills) { const s = carve(H, t, holderGeom(t, spindle)); lower(best, s); lower(ideal, carve(H, t)); if (t.type !== 'ball' && t.type !== 'face') each.push({ id: t.id, d: t.diameter, s }); }
  if (!mills.length) { best.fill(bounds.zmax); ideal.fill(bounds.zmax); }
  const inHole = (x, y) => holes.some(h => Math.hypot(x - h.x, y - h.y) < h.diameter / 2 + H.res);
  const spots = surface => {
    const mask = new Uint8Array(n), excess = new Float32Array(n);
    for (let j = 0; j < H.ny; j++) for (let i = 0; i < H.nx; i++) {
      const k = j * H.nx + i, z = H.data[k]; if (z <= NEG) continue;
      const d = Math.min(surface[k], bounds.zmax) - z;
      if (d > 0.12 && !inHole(H.x0 + i * H.res, H.y0 + j * H.res)) { mask[k] = 2; excess[k] = d; }
    }
    return leftoverSpots({ mask, excess, h: Float32Array.from(surface, v => Math.min(v, bounds.zmax)), partZ: H.data, nx: H.nx, ny: H.ny, rx: H.res, ry: H.res, xmin: H.x0, ymin: H.y0, minDepth: 0.12, limit: 12 }).list.filter(s => s.volume > 0.5);
  };
  const left = spots(best), tight = spots(ideal);
  const overlap = (a, b) => a.x[0] <= b.x[1] && a.x[1] >= b.x[0] && a.y[0] <= b.y[1] && a.y[1] >= b.y[0];
  // too deep: a cutter of the right size exists, but its holder hits before it gets there
  const reach = left.filter(s => { const t = tight.filter(o => overlap(o, s)).reduce((v, o) => v + o.volume, 0); return s.volume > t * 1.5 + 1; }).map(s => {
    // how far a tool must stick out here: from the bottom of the spot to the highest thing the holder would pass
    const R = 18 + 1; let top = NEG;
    for (let y = s.y[0] - R; y <= s.y[1] + R; y += H.res * 2) for (let x = s.x[0] - R; x <= s.x[1] + R; x += H.res * 2) { const i = Math.round((x - H.x0) / H.res), j = Math.round((y - H.y0) / H.res); if (i >= 0 && j >= 0 && i < H.nx && j < H.ny) top = Math.max(top, H.data[j * H.nx + i]); }
    return { ...s, needs: Math.ceil(top - s.z[0] + 2) };
  });
  // too tight: the biggest end mill that clears nearly all of it
  const own = mills.length ? Math.min(...mills.map(t => t.diameter)) : 6;
  const sizes = DRILL_SIZES.filter(d => !mills.length || d < Math.min(...mills.map(t => t.diameter)) - 0.01), tried = new Map();
  const tightOut = tight.map(s => {
    const corner = s.volume / Math.max(0.1, s.max) < 0.08 * own * own; // what a round cutter leaves in a corner is about 0.054 x its size squared
    for (const d of sizes) {
      if (corner && d < H.res * 10) break; // too fine for this grid to judge
      if (!tried.has(d)) tried.set(d, d < H.res * 5 ? null : carve(H, { type: 'flat', diameter: d }));
      const c = tried.get(d); if (!c) break;
      let v = 0;
      for (let j = Math.max(0, Math.floor((s.y[0] - H.y0) / H.res)); j <= Math.min(H.ny - 1, Math.ceil((s.y[1] - H.y0) / H.res)); j++) for (let i = Math.max(0, Math.floor((s.x[0] - H.x0) / H.res)); i <= Math.min(H.nx - 1, Math.ceil((s.x[1] - H.x0) / H.res)); i++) { const k = j * H.nx + i; if (H.data[k] > NEG) v += Math.max(0, Math.min(c[k], bounds.zmax) - H.data[k] - 0.12) * H.res * H.res; }
      // in a square corner the rest only shrinks with the cutter (by its size squared) and never goes away: that is not a fit
      const shrink = (d / own) ** 2;
      if (v < s.volume * Math.min(0.12, 0.4 * shrink)) return { ...s, fits: d };
    }
    return { ...s, fits: null };
  });
  // the fewest end mills, biggest first, that together leave about as little as all of them
  const chain = [], sum = new Float32Array(n).fill(Infinity); let now = Infinity;
  each.sort((a, b) => b.d - a.d); const all = new Float32Array(n).fill(Infinity); each.forEach(e => lower(all, e.s)); const goal = left0(all), slack = Math.max(2, goal * 0.1);
  const side = Math.min(bounds.xmax - bounds.xmin, bounds.ymax - bounds.ymin);
  const first = each.find(e => e.d <= Math.max(3, side / 3) && e.d <= 12.7 && (tools.find(t => t.id === e.id).fluteLength || 99) >= e.d) || each[each.length - 1];
  if (first) { chain.push(first.id); lower(sum, first.s); now = left0(sum); }
  while (now > goal + slack && chain.length < 3) { // next: the biggest that gets most of what is still possible
    const gains = each.filter(e => !chain.includes(e.id)).map(e => { const t = sum.slice(); lower(t, e.s); return { e, v: left0(t) }; });
    const pick = gains.find(g => now - g.v > (now - goal) * 0.8) || gains.sort((a, b) => a.v - b.v)[0];
    if (!pick || now - pick.v < 1) break;
    chain.push(pick.e.id); lower(sum, pick.e.s); now = pick.v;
  }
  return { tight: tightOut, reach, res: H.res, chain };
}
export const endMillChain = r => r.chain;
