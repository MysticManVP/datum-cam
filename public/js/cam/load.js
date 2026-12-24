// How hard is the cutter working? Follows a finished toolpath through the stock that is really there, and estimates the
// cutting force, the bend and the stress of the tool from the depth and width it is buried in. Where that is too much for the
// tool, the feed is held down there. Estimates, not measurements: good for finding the bad spots. No DOM.
import { NEG } from './field.js';
import { holderGeom } from '../tools.js';

// kc: cutting pressure (N/mm²) for a 1 mm chip; it rises as chips get thinner (kc · h^-0.25)
const KC = [[/alumin/i, 700], [/mild steel/i, 1700], [/stainless/i, 2100], [/titan/i, 1500], [/brass/i, 750], [/copper/i, 1100], [/acryl|delrin|pom|hdpe|abs|nylon|poly/i, 110], [/carbon|g10|fr4|fiber|fibre/i, 350], [/foam|wax/i, 12], [/mdf|ply|wood|oak|pine|maple|walnut/i, 45]];
export const cuttingPressure = material => KC.find(([re]) => re.test(material || ''))?.[1] ?? 700;
const EXP = 0.25;
export const LIMIT = { bend: 0.08, stress: 700, stressHSS: 450 }; // mm at the tip, MPa
const STEPS = [1, 0.8, 0.65, 0.5, 0.35];

// Bend (mm) and stress (MPa) for 1 N at the tip: the flutes count as 80 % of the diameter, the shank as solid
export function stiffness(tool, spindle = null) {
  const g = holderGeom(tool, spindle), E = tool.material === 'HSS' ? 210000 : 600000, I = d => Math.PI * d ** 4 / 64;
  const df = tool.diameter * (tool.type === 'ball' || tool.type === 'bull' ? 0.78 : 0.8), L = g.stickout, lf = Math.min(L, g.fluteLength), If = I(df), Is = I(Math.max(df, g.shankD));
  const bend = L ** 3 / (3 * E * Is) + lf ** 3 / (3 * E) * (1 / If - 1 / Is);
  return { bend, stress: Math.max(lf * df / 2 / If, L * Math.max(df, g.shankD) / 2 / Is), limit: tool.material === 'HSS' ? LIMIT.stressHSS : LIMIT.stress };
}

/**
 * moves: [{ t, x, y, z }]; grid: heights of the stock before this operation (gets cut); feeds: { rpm, feed, ramp }.
 * Returns { moves, caps, stats, trace }. trace: [position, load, ...] for the load graph; position = move number + how far along it, load 1 = at the limit.
 * caps[i]: highest feed per turn (mm/rev) for move i, 0 = no limit. Long moves are split where the limit changes.
 */
export function cutterLoad(moves, { tool, grid: g, feeds, material, spindle = null, slow = true }) {
  const R = tool.diameter / 2, kc = cuttingPressure(material), k = stiffness(tool, spindle), flutes = Math.max(1, Number(tool.flutes) || 2), rpm = Math.max(1, Number(feeds?.rpm) || 10000);
  const flute = Number(tool.fluteLength) > 0 ? Number(tool.fluteLength) : R * 6, out = [], caps = [];
  const stats = { force: 0, bend: 0, stress: 0, at: null, slowed: 0, cut: 0, worst: 1, over: false };
  const N = 9, rows = Array.from({ length: N }, (_, i) => { const a = -Math.PI / 2 + Math.PI * (i + 0.5) / N; return { c: Math.cos(a), s: Math.sin(a) }; });
  const rim = Math.max(R * 0.6, R - g.res); // a cell inside the edge: a finished wall the cutter only slides along is not being cut
  const col = (x, y) => { const i = Math.round((x - g.x0) / g.res), j = Math.round((y - g.y0) / g.res); return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? NEG : g.data[j * g.nx + i]; };
  // stamping: cells under the cutter drop to its tip (its shape hardly matters for the load)
  const n = Math.ceil(R / g.res), disc = []; for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (Math.hypot(i, j) * g.res <= R) disc.push(i, j);
  const stamp = (x, y, z) => { const ci = Math.round((x - g.x0) / g.res), cj = Math.round((y - g.y0) / g.res); for (let q = 0; q < disc.length; q += 2) { const i = ci + disc[q], j = cj + disc[q + 1]; if (i >= 0 && j >= 0 && i < g.nx && j < g.ny && g.data[j * g.nx + i] > z) g.data[j * g.nx + i] = z; } };
  // load at (x, y, z) heading (ux, uy) with the given feed
  const loadAt = (x, y, z, ux, uy, feed) => {
    let worst = 0;
    for (const { c, s } of rows) { // round the front of the cutter: c = 1 straight ahead, the full chip; 0 at the sides, none
      const h = col(x + (ux * c - uy * s) * rim, y + (uy * c + ux * s) * rim), d = Math.min(flute, h - z);
      if (d > 0.05) { const chip = Math.max(0.004, feed / rpm / flutes * c); worst = Math.max(worst, kc * chip ** -EXP * d * chip); } // N on one tooth
    }
    return worst;
  };
  const need = f => Math.max(f * k.bend / LIMIT.bend, f * k.stress / k.limit); // 1 = at the limit
  // The load is read every `lag` mm, against the stock as it was at the reading before. Curves and tabs are made of much
  // shorter moves: reading at each of those would only see what the cutter itself had just cleared, and say there is no load.
  const lag = Math.max(R * 0.4, g.res * 1.5), wait = []; let gone = 0, now = 0;
  const settle = () => { for (let i = 0; i < wait.length; i += 3) stamp(wait[i], wait[i + 1], wait[i + 2]); wait.length = 0; gone = 0; };
  let p = null, before = 0;
  const trace = []; let lastV = 0, held = null; // (points on a flat stretch are left out)
  const mark = (pos, v) => { v = Math.round(v * 1000) / 1000; if (Math.abs(v - lastV) < 0.015 && trace.length) { held = pos; return; } if (held !== null) { trace.push(held, lastV); held = null; } trace.push(pos, v); lastV = v; };
  for (const m of moves) {
    if (m.t === 4) { out.push(m); caps.push(0); continue; }
    const q = [m.x, m.y, m.z];
    if (!p || m.t === 0 || m.t === 2) { out.push(m); caps.push(0); mark(out.length, 0); settle(); now = 0; if (p && m.t === 2) stamp(...q); p = q; continue; }
    const L2 = Math.hypot(q[0] - p[0], q[1] - p[1]), L = Math.hypot(L2, q[2] - p[2]), feed = Number(m.t === 3 ? feeds?.ramp || feeds?.feed : feeds?.feed) || 1000;
    const steps = Math.max(1, Math.floor(L / lag)), ux = L2 ? (q[0] - p[0]) / L2 : 0, uy = L2 ? (q[1] - p[1]) / L2 : 0, f = [], loads = [];
    for (let s = 1; s <= steps; s++) {
      const u = s / steps, x = p[0] + (q[0] - p[0]) * u, y = p[1] + (q[1] - p[1]) * u, z = p[2] + (q[2] - p[2]) * u;
      // one sample alone is grid noise: a heavy spot is heavy twice in a row
      gone += L / steps;
      if (gone >= lag * 0.999) { const raw = L2 > 1e-6 ? loadAt(x, y, z, ux, uy, feed) : 0; now = Math.min(raw, before); before = raw; settle(); }
      const N1 = now, over = need(N1); loads.push(over);
      if (N1 > stats.force) Object.assign(stats, { force: N1, bend: N1 * k.bend, stress: N1 * k.stress, at: [x, y, z] });
      // force grows with feed^0.75, so the feed has to drop a bit more than the overload
      const want = over > 1 ? over ** (-1 / (1 - EXP)) : 1; f.push(STEPS.find(v => v <= want + 1e-9) ?? STEPS[STEPS.length - 1]);
      if (want < STEPS[STEPS.length - 1]) stats.over = true;
      wait.push(x, y, z);
    }
    stats.cut += L;
    if (slow && f.some(v => v < 1)) {
      const eased = f.map((v, i) => Math.min(v, f[i + 1] ?? 1)); // already slow when the heavy spot starts
      for (let s = 0; s < steps;) {
        let e = s; while (e + 1 < steps && eased[e + 1] === eased[s]) e++;
        const u = (e + 1) / steps; out.push(e + 1 === steps ? m : { t: m.t, x: p[0] + (q[0] - p[0]) * u, y: p[1] + (q[1] - p[1]) * u, z: p[2] + (q[2] - p[2]) * u });
        caps.push(eased[s] < 1 ? feed * eased[s] / rpm : 0);
        for (let i = s; i <= e; i++) mark(out.length - 1 + (i - s + 1) / (e - s + 1), loads[i] * eased[s] ** (1 - EXP));
        if (eased[s] < 1) { stats.slowed += L * (e + 1 - s) / steps; stats.worst = Math.min(stats.worst, eased[s]); }
        s = e + 1;
      }
    } else { out.push(m); caps.push(0); loads.forEach((v, i) => mark(out.length - 1 + (i + 1) / steps, v)); }
    p = q;
  }
  if (held !== null) trace.push(held, lastV);
  const r = v => Math.round(v * 1000) / 1000;
  return { moves: out, caps, trace, stats: { force: Math.round(stats.force), bend: r(stats.bend), stress: Math.round(stats.stress), at: stats.at?.map(v => Math.round(v * 10) / 10) || null, slowedPart: stats.cut ? r(stats.slowed / stats.cut) : 0, worst: stats.worst, over: stats.over } };
}

// In words, for the operation's warnings. Empty when there is nothing to say.
export function loadNote(s, slowed = true) {
  if (!s || (!s.over && !(s.slowedPart > 0.002))) return '';
  const where = s.at ? ` near X${s.at[0]} Y${s.at[1]} Z${s.at[2]}` : '';
  if (s.over) return `Heavy cut${where}: the cutter could bend about ${s.bend.toFixed(2)} mm${slowed ? ', even slowed down' : ''}. Use a smaller stepdown, a thicker cutter, or one that sticks out less.`;
  return slowed ? `Slows down to ${Math.round(s.worst * 100)}% in heavy spots (${Math.max(1, Math.round(s.slowedPart * 100))}% of the cut) to protect the cutter.` : `Heavy cut${where}: about ${s.bend.toFixed(2)} mm of bend. Turn on “Slow down in heavy cuts”, or use a smaller stepdown.`;
}
