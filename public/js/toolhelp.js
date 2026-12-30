// Says which tool would make the holes that nothing in the library can, so the user can add it with one click.
// No DOM or app state, so Node can test it.
import { holeTool, reachOf } from './partcheck.js';

const num = (v, d = 2) => String(+Number(v).toFixed(d));
const size = v => `${num(v)} mm`;
const len = v => `${num(v, 1)} mm`;
const isMill = t => t.type === 'flat' || t.type === 'bull';
// the planner never sees tools wider than the limit, so neither do we
const usable = (tools, limits) => tools.filter(t => !limits?.maxToolDiameter || t.diameter <= limits.maxToolDiameter);
const solves = (h, tools) => !!holeTool(h, tools);

// [diameter up to, flute length, overall length]: jobber drills (DIN 338) and long series (DIN 340)
const rows = s => s.split(' ').map(r => r.split(':').map(Number));
const JOBBER = rows('1:12:34 1.5:18:40 2:24:49 2.5:30:57 3:33:61 3.5:39:70 4:43:75 4.5:47:80 5:52:86 6:57:93 6.7:63:101 7.5:69:109 8.5:75:117 9.5:81:125 10.6:87:133 11.8:94:142 13:101:151');
const LONG = rows('2:56:85 2.5:62:95 3:66:100 3.5:73:112 4:78:119 4.5:82:126 5:87:132 6:91:139 6.7:97:148 7.5:102:156 8.5:109:165 9.5:115:175 10.6:121:184 11.8:128:195 13:134:205');
const row = (table, d) => table.find(r => d <= r[0] + 0.001);

// end mills that are really sold: [flute length, overall length]
const MILLS = [
  [3, '12:50 18:75'], [3.175, '12.7:38.1 19.05:63.5'], [4, '12:50 16:50 20:75 24:75'], [5, '16:50 20:60 25:75 30:75'],
  [6, '18:50 24:63 30:75 36:100'], [6.35, '19.05:63.5 25.4:63.5 31.75:76.2 38.1:101.6'], [8, '20:63 25:63 32:75 40:100'], [10, '25:75 30:75 40:100 50:100'],
].map(([d, s]) => ({ d, lengths: rows(s) }));
const isLong = (d, flute) => flute > 4 * d + 0.1;
const INCH_NAMES = { 3.175: '1/8 in', 6.35: '1/4 in' };

// number drills #1 to #43, in mm
const NUMBER = '5.791 5.613 5.41 5.309 5.22 5.182 5.105 5.055 4.978 4.915 4.851 4.801 4.699 4.623 4.572 4.496 4.394 4.305 4.216 4.089 4.039 3.988 3.912 3.861 3.797 3.734 3.658 3.569 3.454 3.264 3.048 2.946 2.87 2.819 2.794 2.705 2.642 2.578 2.527 2.489 2.438 2.375 2.261'.split(' ').map(Number);
function inchName(D) {
  const n = Math.round(D / 25.4 * 64);
  if (n >= 4 && n <= 32 && Math.abs(n * 25.4 / 64 - D) <= 0.03) {
    let a = n, b = 64; while (!(a % 2)) { a /= 2; b /= 2; }
    return { d: n * 25.4 / 64, name: `${a}/${b} in` };
  }
  const i = NUMBER.findIndex(d => Math.abs(d - D) <= 0.03);
  return i < 0 ? null : { d: NUMBER[i], name: `#${i + 1}` };
}
// The drill you can buy for this hole, or null when it is better bored
function drillSize(D) {
  const step = D <= 10 ? 0.1 : 0.5, metric = Math.round(D / step) * step;
  if (D >= 1 && Math.abs(metric - D) <= 0.011) return { d: +metric.toFixed(1), label: size(metric) };
  const inch = inchName(D);
  return inch && { d: +inch.d.toFixed(3), label: `${size(inch.d)} (${inch.name})` };
}

// How far a tool can stick out and still be held firmly
const maxStickout = (overall, shank, drill) => overall - Math.max(drill ? 12 : 15, (drill ? 3 : 2.5) * shank);
// Puts a stickout on a new tool only when the usual one is too short; null when it can't reach
function fitReach(tool, overall, h) {
  if (tool.fluteLength < h.depth - 0.5) return null;
  if (reachOf(tool) >= h.needs) return tool;
  const stickout = Math.ceil(h.needs + 1);
  return stickout <= maxStickout(overall, tool.shankDiameter, tool.type === 'drill') ? { ...tool, stickout } : null;
}

const millTool = (d, flute) => ({
  type: 'flat', diameter: d, flutes: 2, fluteLength: flute, shankDiameter: d, material: 'carbide',
  name: `${INCH_NAMES[d] || size(d)} flat end mill${isLong(d, flute) ? ', long' : ''}`,
});
// the shortest sold version of this end mill that gets to the bottom
function millFor(d, lengths, h) {
  for (const [flute, overall] of lengths) {
    const tool = fitReach(millTool(d, flute), overall, h);
    if (tool) return tool;
  }
  return null;
}

function drillOption(h, tools, limits) {
  const s = drillSize(h.diameter);
  if (!s || s.d > 13 || s.d > (limits?.maxToolDiameter || Infinity)) return null;
  for (const [table, long] of [[JOBBER, false], [LONG, true]]) {
    const r = row(table, s.d); if (!r) continue;
    const tool = fitReach({ type: 'drill', diameter: s.d, angle: 118, flutes: 2, fluteLength: r[1], shankDiameter: s.d, material: 'HSS', name: `${s.label} drill${long ? ', long series' : ''}` }, r[2], h);
    if (!tool || !solves(h, [...tools, tool])) continue;
    return {
      kind: 'drill', label: `Add a ${size(s.d)} drill`, long, tool,
      detail: `Drills these holes straight to size: buy a ${s.label} HSS ${long ? 'long series' : 'jobber'} drill with a 118 degree point${tool.stickout ? `, and let it stick out ${len(tool.stickout)}` : ''}.`,
    };
  }
  return null;
}

function millOption(h, tools, limits) {
  const max = limits?.maxToolDiameter || Infinity;
  const found = MILLS.filter(m => m.d <= max).map(m => ({ ratio: m.d / h.diameter, tool: millFor(m.d, m.lengths, h) }))
    .filter(c => c.tool && c.ratio >= 0.25 && c.ratio <= 0.86 && solves(h, [...tools, c.tool]));
  // best is 55 to 80 percent of the hole; outside that, whatever comes closest
  const good = c => c.ratio >= 0.55 && c.ratio <= 0.8 ? 0 : 1, long = c => isLong(c.tool.diameter, c.tool.fluteLength) ? 1 : 0, inch = c => INCH_NAMES[c.tool.diameter] ? 1 : 0;
  found.sort((a, b) => good(a) - good(b) || long(a) - long(b) || (good(a) ? Math.abs(a.ratio - 0.65) - Math.abs(b.ratio - 0.65) : 0) || inch(a) - inch(b) || b.ratio - a.ratio);
  if (!found.length) return null;
  const { tool } = found[0], isL = isLong(tool.diameter, tool.fluteLength), name = INCH_NAMES[tool.diameter] ? `${INCH_NAMES[tool.diameter]} (${size(tool.diameter)})` : size(tool.diameter);
  return {
    kind: 'mill', label: `Add a ${INCH_NAMES[tool.diameter] || size(tool.diameter)} end mill`, long: isL, tool,
    detail: `An end mill spirals these holes out: buy a ${name} carbide flat end mill with ${len(tool.fluteLength)} of cutting length${isL ? ' (a long one, so ask for the long version)' : ''}${tool.stickout ? `, and let it stick out ${len(tool.stickout)}` : ''}.`,
  };
}

// An owned tool that only needs to stick out further
function stickoutOption(h, tools) {
  const stickout = Math.ceil(h.needs + 1);
  const found = tools.filter(t => (t.type === 'drill' || isMill(t)) && t.fluteLength >= h.depth - 0.5 && reachOf(t) < h.needs).filter(t => {
    const drill = t.type === 'drill', shank = t.shankDiameter || t.diameter;
    // the library has no overall length, so go by what such a tool usually measures
    const sold = drill ? [JOBBER, LONG].map(x => row(x, t.diameter)).find(r => r && r[1] >= t.fluteLength - 0.5)?.[2]
      : MILLS.find(m => Math.abs(m.d - t.diameter) < 0.01)?.lengths.find(l => l[0] >= t.fluteLength - 0.5)?.[1];
    return stickout <= maxStickout(sold || t.fluteLength * 2.5, shank, drill) && solves(h, tools.map(x => x === t ? { ...t, stickout } : x));
  }).sort((a, b) => (b.type === 'drill') - (a.type === 'drill') || b.diameter - a.diameter);
  const t = found[0];
  if (!t) return null;
  const name = t.name || `${size(t.diameter)} ${t.type === 'drill' ? 'drill' : 'end mill'}`;
  return {
    kind: 'stickout', label: `Stick it out ${len(stickout)}`, toolId: t.id, stickout,
    detail: `Nothing to buy: loosen your ${name}, let it stick out ${len(stickout)} from the holder, and tighten it well.`,
  };
}

// What is wrong with the closest tools the user owns
function whyNot(h, all, limits) {
  const D = h.diameter, kind = t => t.type === 'drill' ? 'drill' : t.type === 'bull' ? 'bull nose' : 'flat';
  const sized = t => (t.type === 'drill' && Math.abs(t.diameter - D) <= 0.06) || (isMill(t) && t.diameter < D - 0.04 && t.diameter >= D * 0.25 && t.diameter <= D * 0.92);
  const tools = usable(all, limits);
  const close = tools.filter(sized).sort((a, b) => (b.type === 'drill') - (a.type === 'drill') || reachOf(b) - reachOf(a));
  const t = close[0];
  if (t) {
    const who = `Your ${size(t.diameter)} ${kind(t)}`;
    if (t.type === 'drill' && t.fluteLength > 0 && t.fluteLength < h.depth - 0.5) return `${who} has ${len(t.fluteLength)} of cutting edge, this hole is ${len(h.depth)} deep.`;
    return `${who} reaches ${len(reachOf(t))}, this hole needs ${len(h.needs)}.`;
  }
  const wide = all.find(x => sized(x) && !tools.includes(x));
  if (wide) return `Your ${size(wide.diameter)} ${kind(wide)} is wider than the ${size(limits.maxToolDiameter)} your machine is limited to.`;
  const mills = tools.filter(isMill), tight = mills.filter(m => m.diameter < D - 0.04 && m.diameter > D * 0.92).sort((a, b) => a.diameter - b.diameter)[0];
  if (tight) return `You have no drill of this size, and your ${size(tight.diameter)} ${kind(tight)} is too close to the hole size to bore it.`;
  if (mills.some(m => m.diameter < D * 0.25)) return 'You have no drill of this size, and your end mills are too thin to bore it.';
  return 'You have no drill of this size and no end mill thin enough to bore it.';
}

export function missingTools({ holes = [], tools = [], limits = {} }) {
  // grouped like the planner does it, and judged by the most demanding hole of each size
  const groups = new Map();
  for (const h of holes) {
    const k = num(h.diameter, 3), g = groups.get(k) || { diameter: h.diameter, count: 0, depth: 0, needs: 0, through: true };
    g.count++; g.depth = Math.max(g.depth, h.depth); g.needs = Math.max(g.needs, h.depth, h.needs || 0); g.through &&= !!h.through;
    groups.set(k, g);
  }
  const mine = usable(tools, limits);
  return [...groups.values()].filter(g => !solves(g, mine)).sort((a, b) => b.count - a.count || b.diameter - a.diameter).map(g => {
    const found = [stickoutOption(g, mine), drillOption(g, mine, limits), millOption(g, mine, limits)].filter(Boolean);
    // free first, then a normal drill, then a normal end mill, then the long ones
    const best = found.find(o => o.kind === 'stickout') || found.find(o => !o.long) || found[0];
    return { ...g, why: whyNot(g, tools, limits), options: found.map(({ long, ...o }) => o), recommended: best ? found.indexOf(best) : -1 };
  });
}

export function bestBuy(missing = [], tools = [], limits = {}) {
  const mine = usable(tools, limits), max = limits?.maxToolDiameter || Infinity;
  const fixes = tool => missing.filter(g => solves(g, [...mine, tool]) && g.depth - 0.5 <= tool.fluteLength);
  const candidates = missing.flatMap(g => g.options.filter(o => o.kind === 'drill').map(o => o.tool));
  for (const m of MILLS.filter(x => x.d <= max)) {
    // every length this diameter would be bought in, so one long enough for several sizes is among them
    const can = missing.filter(g => m.d <= g.diameter * 0.85 && m.d >= g.diameter * 0.25 && millFor(m.d, m.lengths, g));
    for (const g of can) candidates.push(millFor(m.d, m.lengths, g));
  }
  const scored = candidates.map(tool => {
    const got = fixes(tool).filter(g => tool.type === 'drill' || tool.diameter <= g.diameter * 0.85);
    return { tool, got, holes: got.reduce((n, g) => n + g.count, 0) };
  }).filter(c => c.got.length > 1);
  const long = t => t.type !== 'drill' && isLong(t.diameter, t.fluteLength) ? 1 : 0;
  scored.sort((a, b) => b.holes - a.holes || b.got.length - a.got.length || long(a.tool) - long(b.tool) || !!INCH_NAMES[a.tool.diameter] - !!INCH_NAMES[b.tool.diameter] || b.tool.diameter - a.tool.diameter || a.tool.fluteLength - b.tool.fluteLength);
  if (!scored.length) return null;
  const { tool, got, holes } = scored[0], sizes = got.map(g => g.diameter), what = tool.type === 'drill' ? 'drill' : 'end mill';
  const name = INCH_NAMES[tool.diameter] || size(tool.diameter);
  return {
    label: `Add a ${name} ${what}`, tool, sizes, holes,
    detail: `One ${name} ${what} with ${len(tool.fluteLength)} of cutting length${long(tool) ? ' (a long one)' : ''} makes all ${holes} holes of ${list(sizes.map(size))}.`,
  };
}

const list = a => a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0];

export function missingText(missing = []) {
  if (!missing.length) return '';
  const n = missing.reduce((s, g) => s + g.count, 0);
  return `${n === 1 ? '1 hole' : `${n} holes`} of ${list(missing.map(g => size(g.diameter)))} ${n === 1 ? 'is' : 'are'} left out: your tools don't fit or don't reach.`;
}
