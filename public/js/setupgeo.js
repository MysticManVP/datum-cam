// Where the part sits in its stock, and clamps and keep-out zones that can be dragged. Plain numbers in, plain numbers out:
// no DOM, so Node can test it. Clamps are measured from the front-left corner of the stock, everything else from the part.
const r2 = v => Math.round(v * 100) / 100;

// A length as people type it: "12", "12 in", 12", 1/2", 1 1/4 in, 3.5cm, "10+5". Always returns mm, or null.
export function parseLen(text, unit = 'mm') {
  let s = String(text ?? '').trim().toLowerCase().replace(/,/g, '.').replace(/[”″]|''/g, '"');
  if (!s) return null;
  const U = { mm: 1, cm: 10, m: 1000, in: 25.4, inch: 25.4, inches: 25.4, '"': 25.4 };
  const m = /(mm|cm|inches|inch|in|m|")\s*$/.exec(s); if (m) s = s.slice(0, m.index).trim();
  const k = U[m ? m[1] : unit === 'inch' ? 'in' : unit] || 1;
  let sum = 0;
  if (!s) return null;
  const parts = s.replace(/\s*\+\s*/g, '+').replace(/(?<=[\d)])\s*-\s*(?=\d)/g, '+-').split('+');
  for (const p of parts) {
    const f = /^(-)?\s*(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)$/.exec(p.trim()), n = /^-?(\d+\.?\d*|\.\d+)$/.test(p.trim()) ? Number(p) : null;
    if (f && Number(f[4])) sum += (f[1] ? -1 : 1) * ((Number(f[2]) || 0) + Number(f[3]) / Number(f[4])); else if (n !== null) sum += n; else return null;
  }
  return Math.round(sum * k * 10000) / 10000;
}

// ---- the stock around the part. b: part bounds; s: the stock settings
// fixed size: s.at = [mm left of the part, mm in front of it], null = in the middle
// around the part: s.side on every side, or s.sides = [left, right, front, back]
export function stockAround(b, s) {
  const top = b.zmax + (Number(s.top) || 0);
  if (s.mode === 'fixed') {
    const [w, l, h] = s.fixed.map(Number), free = [w - (b.xmax - b.xmin), l - (b.ymax - b.ymin)], at = [0, 1].map(i => Number.isFinite(s.at?.[i]) ? s.at[i] : free[i] / 2);
    const xmin = b.xmin - at[0], ymin = b.ymin - at[1];
    return { xmin, xmax: xmin + w, ymin, ymax: ymin + l, zmin: top - h, zmax: top };
  }
  const [l, r, f, k] = Array.isArray(s.sides) ? s.sides.map(Number) : [0, 0, 0, 0].fill(Number(s.side) || 0);
  return { xmin: b.xmin - l, xmax: b.xmax + r, ymin: b.ymin - f, ymax: b.ymax + k, zmin: b.zmin - (Number(s.bottom) || 0), zmax: top };
}
// The same block of material seen from a setup where the part is turned another way.
// s: the stock settings there; rel: { M, t, partSize } from cam/carryover.js between(); size: the part's size here.
// box: only this piece of the block, in the coordinates of that setup. Returns what changes in the settings here: { mode, fixed, top, at, sides }.
export function turnStock(s, rel, size, box = null) {
  const [xmax, ymax, zmax] = rel.partSize, b = box || stockAround({ xmin: 0, ymin: 0, zmin: 0, xmax, ymax, zmax }, s);
  const lo = [b.xmin, b.ymin, b.zmin], hi = [b.xmax, b.ymax, b.zmax], r4 = v => Math.round(v * 1e4) / 1e4 || 0;
  const ends = rel.M.map((row, i) => { const j = row.findIndex(v => v), p = row[j] * lo[j] + rel.t[i], q = row[j] * hi[j] + rel.t[i]; return [Math.min(p, q), Math.max(p, q)]; });
  return { mode: 'fixed', fixed: ends.map(([p, q]) => r4(q - p)), top: r4(ends[2][1] - size[2]), at: [r4(-ends[0][0]), r4(-ends[1][0])], sides: null };
}
// A box read from a grid is up to a cell off: its edges go to the part's or the block's own where those are that close, and never inside the part.
export function snapBox(box, part, block, near = 0.35) {
  const out = { ...box };
  for (const k of Object.keys(out)) {
    const low = k.endsWith('min'), to = [part[k], block[k]].filter(v => Math.abs(v - out[k]) <= near).sort((a, b) => Math.abs(a - out[k]) - Math.abs(b - out[k]))[0];
    out[k] = to ?? (low ? Math.min(out[k], part[k]) : Math.max(out[k], part[k]));
  }
  return out;
}
export const marginsOf = (b, box) => ({ left: b.xmin - box.xmin, right: box.xmax - b.xmax, front: b.ymin - box.ymin, back: box.ymax - b.ymax });
// Free room when the stock has a fixed size: [x, y], negative = the part does not fit
export const freeRoom = (b, s) => [Number(s.fixed[0]) - (b.xmax - b.xmin), Number(s.fixed[1]) - (b.ymax - b.ymin)];
// Put the part at an edge, in a corner or in the middle. where: 'left' | 'center' | 'right', 'front' | 'center' | 'back'; gap: mm kept from the edge
export function anchorAt(b, s, x, y, gap = 0) {
  const [fx, fy] = freeRoom(b, s), put = (w, free, lo, hi) => { const g = Math.max(0, Math.min(gap, free / 2)); return w === lo ? g : w === hi ? free - g : null; };
  const at = [put(x, fx, 'left', 'right'), put(y, fy, 'front', 'back')].map(v => v === null ? null : r2(v));
  return at[0] === null && at[1] === null ? null : at;
}
export function anchorOf(b, s) { // which of the nine places it is in, or null
  const [fx, fy] = freeRoom(b, s), at = [s.at?.[0] ?? fx / 2, s.at?.[1] ?? fy / 2], name = (v, free, lo, hi) => Math.abs(v - free / 2) < 0.02 ? 'center' : v < free / 2 ? lo : hi;
  return [name(at[0], fx, 'left', 'right'), name(at[1], fy, 'front', 'back')];
}
// Dragging the part inside its plate: stays inside, and catches the middle and the edges (at 0 and at gap)
export function dragPart(b, s, at, { gap = 0, snap = 0, fine = false } = {}) {
  const free = freeRoom(b, s), hit = [null, null];
  const out = at.map((v, i) => {
    const f = Math.max(0, free[i]); let x = Math.min(f, Math.max(0, v));
    if (!fine) x = Math.round(x);
    if (snap > 0) for (const [t, n] of [[f / 2, 'middle'], [0, 'edge'], [f, 'edge'], [gap, 'gap'], [f - gap, 'gap']]) if (t >= 0 && t <= f && Math.abs(v - t) <= snap) { x = t; hit[i] = n; break; }
    return r2(Math.min(f, x));
  });
  return { at: out, hit };
}

// ---- clamps and keep-out zones: { kind, name, x, y, w, l, h, enabled } from the front-left corner of the stock
export const MIN_SIZE = 3;
export const PRESETS = {
  toe: { label: 'Toe clamp', w: 30, l: 25, h: 12, over: 12 },
  strap: { label: 'Strap clamp', w: 60, l: 25, h: 20, over: 25 },
  screw: { label: 'Screw', w: 12, l: 12, h: 6, over: 18 },
};
const overlap = (a, b, pad = 0) => a.xmin < b.xmax + pad && a.xmax > b.xmin - pad && a.ymin < b.ymax + pad && a.ymax > b.ymin - pad;
export const boxOf = (f, box) => ({ xmin: box.xmin + +f.x, xmax: box.xmin + +f.x + +f.w, ymin: box.ymin + +f.y, ymax: box.ymin + +f.y + +f.l });

// Drag a clamp to x, y: whole mm, and it catches the edges and the middle of the stock and lines up with other clamps
export function dragFixture(f, x, y, { size, others = [], snap = 0, fine = false }) {
  const lines = [], axis = (v, len, total, get, i) => {
    let best = null; const at = fine ? Math.round(v * 10) / 10 : Math.round(v);
    if (snap > 0 && !fine) {
      const targets = [[0, 0], [0, total], [len, 0], [len, total], [len / 2, total / 2]]; // [point on the clamp, where it goes]
      for (const o of others) { const [p, q] = get(o); targets.push([0, p], [len, p + q], [len / 2, p + q / 2]); }
      for (const [own, t] of targets) { const d = Math.abs(v + own - t); if (d <= snap && (!best || d < best.d)) best = { d, v: t - own, t }; }
    }
    if (best) lines.push([i, best.t]);
    return r2(best ? best.v : at);
  };
  return { x: axis(x, +f.w, size[0], o => [+o.x, +o.w], 'x'), y: axis(y, +f.l, size[1], o => [+o.y, +o.l], 'y'), lines };
}
// Pull one side or corner. grip: 'w' 'e' 's' 'n' or two of them; p: where the pointer is, from the corner of the stock
export function resizeFixture(f, grip, p, { size, snap = 0, fine = false }) {
  const o = { x: +f.x, y: +f.y, w: +f.w, l: +f.l }, near = (v, total) => { const t = [0, total / 2, total].find(t => !fine && Math.abs(v - t) <= snap); return t ?? (fine ? Math.round(v * 10) / 10 : Math.round(v)); };
  const px = near(p[0], size[0]), py = near(p[1], size[1]), right = o.x + o.w, back = o.y + o.l;
  if (grip.includes('w')) { o.x = Math.min(px, right - MIN_SIZE); o.w = right - o.x; } if (grip.includes('e')) o.w = Math.max(MIN_SIZE, px - o.x);
  if (grip.includes('s')) { o.y = Math.min(py, back - MIN_SIZE); o.l = back - o.y; } if (grip.includes('n')) o.l = Math.max(MIN_SIZE, py - o.y);
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r2(v)]));
}
export const grips = f => [['w', 0, 0.5], ['e', 1, 0.5], ['s', 0.5, 0], ['n', 0.5, 1], ['sw', 0, 0], ['se', 1, 0], ['nw', 0, 1], ['ne', 1, 1]].map(([id, u, v]) => ({ id, x: +f.x + u * f.w, y: +f.y + v * f.l }));

// Is a clamp in the way? 'part' = it stands on the part, 'path' = the cutter needs that space to cut the outside
export function fixtureClash(f, b, box, cutter, clearance = 3) {
  const c = boxOf(f, box); return overlap(c, b) ? 'part' : overlap(c, b, cutter + clearance) ? 'path' : null;
}
// A good place for a new clamp: on the stock, clear of the part, the cutter and the clamps there are, where there is most room
export function placeFixture(preset, { b, box, others = [], cutter = 8, clearance = 3 }) {
  const { w, l, h, over } = PRESETS[preset], W = box.xmax - box.xmin, L = box.ymax - box.ymin, need = cutter + clearance, m = marginsOf(b, box), spots = [];
  const screw = preset === 'screw';
  for (const [side, room] of Object.entries(m)) {
    const flat = side === 'left' || side === 'right', across = flat ? w : l, on = Math.max(2, Math.min(over, room - need)); // mm of the clamp on the stock
    for (const t of [0.5, 0.2, 0.8]) {
      const along = (flat ? L : W) * t - (flat ? l : w) / 2, edge = screw ? Math.max(3, (room - need - across) / 2) : on - across, far = (flat ? W : L) - edge - across;
      const f = { x: flat ? (side === 'left' ? edge : far) : along, y: flat ? along : side === 'front' ? edge : far, w, l, h };
      const bad = fixtureClash(f, b, box, cutter, clearance), hits = others.some(o => overlap(boxOf(o, box), boxOf(f, box), 2)), opposite = others.filter(o => (flat ? Math.sign(+o.x + o.w / 2 - W / 2) === (side === 'left' ? -1 : 1) : Math.sign(+o.y + o.l / 2 - L / 2) === (side === 'front' ? -1 : 1))).length;
      spots.push({ f, score: (bad ? -1000 : 0) + (hits ? -5000 : 0) + Math.min(room, 60) - opposite * 25 - Math.abs(t - 0.5) * 10 });
    }
  }
  const best = spots.sort((a, b2) => b2.score - a.score)[0].f; return { ...best, x: r2(best.x), y: r2(best.y) };
}
// A vise: two jaws against the front and back (or left and right) of the stock. up: how far they stand above its top
export function viseJaws(box, { axis = 'y', thick = 20, up = 0, width = 100 } = {}) {
  const W = box.xmax - box.xmin, L = box.ymax - box.ymin, h = Math.max(0.5, up);
  return axis === 'y' ? [{ x: r2(W / 2 - width / 2), y: -thick, w: width, l: thick, h }, { x: r2(W / 2 - width / 2), y: r2(L), w: width, l: thick, h }]
    : [{ x: -thick, y: r2(L / 2 - width / 2), w: thick, l: width, h }, { x: r2(W), y: r2(L / 2 - width / 2), w: thick, l: width, h }];
}
