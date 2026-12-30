// Alignment pins for turning a block over: which of the user's dowel pins can be used on this job, and where they go.
// Plain numbers in, plain numbers and sentences out: no DOM, so Node can test it.
//
// The block is turned about its own middle line, so the two holes must land on themselves or on each other. That leaves
// two kinds of places: both on the middle line, or a pair with the middle line half way between them.
import { parseLen } from './setupgeo.js';

const mm = (v, d = 1) => String(+Number(v).toFixed(d));
const r3 = v => Math.round(v * 1000) / 1000;
const DIA = [1, 25], LEN = [3, 200], MAX = 20; // mm; more pins than that are not kept
const GRIP = 4;       // mm of a pin that must be in the block
const SHIFT = 10;     // how far off-centre is enough to see that the block went in the wrong way (mm it then sits out of place)
const FIT = 0.05;     // hole to pin, and hole to its mirror image

// ---- the pins the user owns: [{ dia, length }], length 0 = not known
export function cleanPins(list) {
  const out = new Map();
  for (const p of Array.isArray(list) ? list : []) {
    const dia = r3(Number(p?.dia)), l = r3(Number(p?.length) || 0);
    if (!(dia >= DIA[0] && dia <= DIA[1])) continue;
    const length = l >= LEN[0] && l <= LEN[1] ? l : 0;
    out.set(`${dia}|${length}`, { dia, length });
  }
  return [...out.values()].sort((a, b) => a.dia - b.dia || a.length - b.length).slice(0, MAX);
}
// "6, 1/4 in x 25, 8x30" -> pins. What can't be read is left out.
export function parsePins(text, unit = 'mm') {
  return cleanPins(String(text ?? '').split(/[,;\n]+/).map(s => {
    const [d, l] = s.replace(/[øØ⌀]/g, '').split(/\s*[x×*]\s*/i);
    return { dia: parseLen(d, unit), length: l === undefined ? 0 : parseLen(l, unit) };
  }));
}
export const pinsText = list => cleanPins(list).map(p => p.length ? `${mm(p.dia, 3)} x ${mm(p.length, 3)}` : mm(p.dia, 3)).join(', ');

const awayFrom = (b, x, y) => Math.hypot(Math.max(b.xmin - x, 0, x - b.xmax), Math.max(b.ymin - y, 0, y - b.ymax)); // 0 = on it

// What makes a hole of this size right through the block and into the board: { how, tool }, or { why }
function pinTool(dia, deep, tools, limits) {
  const ok = tools.filter(t => !limits?.maxToolDiameter || t.diameter <= limits.maxToolDiameter + 1e-6), flute = t => Number(t.fluteLength) || 0;
  const stick = t => Math.max(Number(t.stickout) || 0, flute(t) + (t.stickout ? 0 : 10));
  const drills = ok.filter(t => t.type === 'drill' && Math.abs(t.diameter - dia) <= FIT);
  // no thinner than half the hole, or a core is left standing; not so thick that the chips can't get out
  const mills = ok.filter(t => t.type === 'flat' && t.diameter > dia * 0.5 && t.diameter <= dia * 0.92).sort((a, b) => b.diameter - a.diameter);
  const drill = drills.find(t => stick(t) >= deep && (!flute(t) || flute(t) >= deep - 0.5)); if (drill) return { how: 'drill', tool: drill };
  const mill = mills.find(t => stick(t) >= deep && ((Number(t.shankDiameter) || t.diameter) < dia - 0.05 || flute(t) >= deep)); if (mill) return { how: 'bore', tool: mill };
  if (!drills.length && !mills.length) return { why: `You have nothing to make a Ø${mm(dia, 2)} hole with. Add a Ø${mm(dia, 2)} drill, or a flat end mill between ${mm(dia * 0.5 + 0.1)} and ${mm(dia * 0.92)} mm.` };
  const best = Math.max(...drills.map(t => Math.min(stick(t), flute(t) || Infinity)), ...mills.map(t => (Number(t.shankDiameter) || t.diameter) < dia - 0.05 ? stick(t) : Math.min(stick(t), flute(t) || Infinity)));
  return { why: `The hole is ${mm(deep)} mm deep and your ${drills.length ? 'drill' : 'cutter'} for it only reaches ${mm(best)} mm. Use one that reaches ${Math.ceil(deep)} mm.` };
}

// How long a pin may be: into the board, across a gap under the block, a grip in the block, and never up where the cutter works
function pinLength(length, depth, lift, height) {
  const min = depth + lift + Math.min(GRIP, Math.max(1, height - 1)), max = depth + lift + height - 1;
  if (length && length < min - 1e-6) return { why: `${mm(length)} mm is too short: ${mm(depth)} mm goes into the board${lift > 0.01 ? ` and ${mm(lift)} mm bridges the gap under the part` : ''}. It has to be at least ${mm(Math.ceil(min * 10 - 1e-6) / 10)} mm long.` };
  if (length && length > max + 1e-6) return { why: `${mm(length)} mm is too long: it would stand up where the cutter works. Use one of ${mm(Math.floor(max * 10 + 1e-6) / 10)} mm or shorter, or make the holes in the board ${mm(Math.ceil((length - max) * 10 - 1e-6) / 10)} mm deeper.` };
  return { min, max };
}

/**
 * axis: 'y' = turned about the Y axis (left becomes right), 'x' = about the X axis (front becomes back). stock: box of the block; part: bounds.
 * pins: [{ dia, length }]. holes: recognised holes { x, y, diameter, top, bottom, through }. fixtures: boxes { xmin … }. depth: mm into the board.
 * cutter: the biggest cutter that goes round the outside, 0 if none. gap: mm of material kept beside a hole.
 * Returns { fits: [{ dia, length, spots, where: 'stock' | 'holes', how: 'drill' | 'bore', tool, note }], no: [{ dia, length, why }], best, need };
 * best: index in fits, or -1; need: mm of free stock beside the part that the thinnest pin takes.
 */
export function checkPins({ axis = 'y', stock, part, pins, tools = [], limits = {}, holes = [], fixtures = [], depth = 6, cutter = 0, gap = 1.5 }) {
  const list = cleanPins(pins), fits = [], no = [], c = Math.max(0, Number(cutter) || 0), into = Math.max(0, Number(depth) || 0);
  const needs = dia => dia + 2 * gap + c, flip = axis === 'x' ? 1 : 0, along = 1 - flip; // flip: the coordinate that is mirrored
  const lo = [stock.xmin, stock.ymin], hi = [stock.xmax, stock.ymax], mid = [0, 1].map(i => (lo[i] + hi[i]) / 2), P0 = [part.xmin, part.ymin], P1 = [part.xmax, part.ymax];
  const thick = stock.zmax - stock.zmin, names = flip ? ['front', 'back', 'left', 'right'] : ['left', 'right', 'front', 'back'];
  // On one of the sides the middle line crosses, two pins fit side by side. Beside it, the same room is needed on both sides.
  const room = [P0[flip] - lo[flip], hi[flip] - P1[flip], P0[along] - lo[along], hi[along] - P1[along]].map(v => Math.max(0, v));
  const widest = Math.max(room[2], room[3], Math.min(room[0], room[1]));
  // the least extra stock that makes enough room: at one end of the middle line, or on both sides of it
  const addStock = need => {
    const short = room.map(v => Math.max(0, Math.ceil((need - v) * 10 - 1e-6) / 10)), end = short[3] < short[2] ? 3 : 2;
    const at = short[0] + short[1] < short[end] ? [0, 1].filter(i => short[i]) : [end];
    return at.map(i => `${mm(short[i])} mm of stock at the ${names[i]}`).join(' and ');
  };
  const mirror = p => { const q = [...p]; q[flip] = r3(2 * mid[flip] - p[flip]); return q; };
  const shiftOf = spots => Math.abs(spots[0][along] + spots[1][along] - 2 * mid[along]); // how far off the block sits when it goes in the wrong way
  const apart = spots => Math.hypot(spots[0][0] - spots[1][0], spots[0][1] - spots[1][1]);

  // The best two places in the free stock, or null
  const inStock = (dia, boxes) => {
    const r = dia / 2, edge = r + gap, off = edge + c; // from the block's edge / from the part
    const slack = ([x, y]) => Math.min(x - lo[0] - edge, hi[0] - x - edge, y - lo[1] - edge, hi[1] - y - edge, awayFrom(part, x, y) - off, ...boxes.map(b => awayFrom(b, x, y) - edge));
    // places worth trying: against every edge that matters, in the middle of each strip, a little off-centre, and a grid in between
    const tries = [0, 1].map(i => {
      const k = i ? 'y' : 'x', v = [lo[i] + edge, hi[i] - edge, P0[i] - off, P1[i] + off, (lo[i] + P0[i] - c) / 2, (hi[i] + P1[i] + c) / 2, mid[i], ...boxes.flatMap(b => [b[k + 'min'] - edge, b[k + 'max'] + edge])];
      if (i === flip) v.push(...v.map(a => 2 * mid[i] - a)); else v.push(...v.flatMap(a => [a - SHIFT, a + SHIFT, a - SHIFT / 2, a + SHIFT / 2]));
      for (let a = 0; a <= 40; a++) v.push(lo[i] + edge + (hi[i] - lo[i] - 2 * edge) * a / 40);
      return [...new Set(v.map(r3))].filter(a => a >= lo[i] + edge - 1e-3 && a <= hi[i] - edge + 1e-3);
    });
    const free = p => slack(p) >= -2e-3; let best = null;
    const offer = spots => {
      const d = apart(spots); if (d < 3 * dia) return;
      const score = d + 1.5 * Math.min(SHIFT, shiftOf(spots)) + Math.min(3, ...spots.map(slack));
      if (!best || score > best.score + 1e-6) best = { score, spots };
    };
    const line = tries[along].map(a => { const p = [0, 0]; p[flip] = r3(mid[flip]); p[along] = a; return p; }).filter(free);
    line.forEach((p, i) => { for (let j = i + 1; j < line.length; j++) offer([p, line[j]]); });
    for (const f of tries[flip]) if (f < mid[flip] - 1e-3) for (const a of tries[along]) { const p = [0, 0]; p[flip] = f; p[along] = a; if (free(p) && free(mirror(p))) offer([p, mirror(p)]); }
    return best && best.spots.map(p => p.map(r3)).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  };
  // Two of the part's own through holes that land on themselves or on each other
  const inHoles = dia => {
    const own = holes.filter(h => h.through && Math.abs(h.diameter - dia) <= FIT && fixtures.every(b => awayFrom(b, h.x, h.y) >= dia / 2)), at = h => [h.x, h.y]; let best = null;
    for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length; j++) {
      const a = own[i], b = own[j], p = at(a), q = at(b), self = Math.abs(p[flip] - mid[flip]) <= FIT / 2 && Math.abs(q[flip] - mid[flip]) <= FIT / 2;
      if (!self && !(Math.abs(p[flip] + q[flip] - 2 * mid[flip]) <= FIT && Math.abs(p[along] - q[along]) <= FIT)) continue;
      const d = apart([p, q]); if (d < 3 * dia) continue;
      const score = d + 1.5 * Math.min(SHIFT, shiftOf([p, q])); if (!best || score > best.score) best = { score, spots: [p, q].map(s => s.map(r3)), top: Math.max(a.top, b.top), low: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
    }
    return best;
  };

  const wayRound = spots => { const s = shiftOf(spots); return s >= 3 ? `They are off-centre on purpose: put in the wrong way round, the block sits ${mm(s, 0)} mm out of place.` : 'They are centred, so the block also fits the wrong way round: mark one edge before you turn it.'; };
  const under = Math.max(0, part.zmin - stock.zmin); // stock under the part: it is on top after turning, and gets faced off
  const refused = new Map(); // pins that fail for room, explained once it is clear which others fit
  for (const pin of list) {
    const { dia, length } = pin, made = pinTool(dia, thick + into, tools, limits), out = why => no.push({ dia, length, why });
    if (made.why) { out(made.why); continue; }
    const say = (where, spots, len, extra) => fits.push({ dia, length, spots, where, how: made.how, tool: made.tool,
      note: [extra, length ? '' : `Use pins ${mm(Math.ceil(len.min * 10 - 1e-6) / 10)} to ${mm(Math.floor(len.max * 10 + 1e-6) / 10)} mm long.`, wayRound(spots), apart(spots) < Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) / 4 ? 'They are close together, so turn the block over with care.' : ''].filter(Boolean).join(' ') });
    const spots = inStock(dia, fixtures), len = spots && pinLength(length, into, 0, thick - under);
    if (spots && !len.why) { say('stock', spots, len, ''); continue; }
    const own = inHoles(dia), ownLen = own && pinLength(length, into, Math.max(0, stock.zmax - own.low), own.top - own.bottom);
    if (own && !ownLen.why) { say('holes', own.spots, ownLen, 'Uses two of the part’s own holes: make them on this side, before turning it over.'); continue; }
    if (spots || own) { out((spots ? len : ownLen).why); continue; }
    const at = no.push({ dia, length, why: '' }) - 1; refused.set(at, { dia, clamps: fixtures.length > 0 && !!inStock(dia, []) });
  }
  for (const [at, { dia, clamps }] of refused) {
    const need = needs(dia), other = fits.filter(f => f.dia < dia).pop(), more = Math.max(0, need - widest);
    const why = clamps ? 'The clamps are in the way of the holes. Move a clamp.'
      : more > 0.005 ? `Needs ${mm(Math.ceil(need * 10 - 1e-6) / 10)} mm of free stock beside the part${c ? ` (${mm(c)} mm of it for the cutter)` : ''}; you have ${mm(Math.floor(widest * 10 + 1e-6) / 10)} mm.`
        : `There is room, but the two holes would be less than ${mm(3 * dia)} mm apart, which does not line the block up well.`;
    const fix = clamps ? '' : other ? ` A ${mm(other.dia, 2)} mm pin fits.` : more > 0.005 ? ` Add ${addStock(need)}, or use a thinner pin.` : ' Use a thinner pin or a bigger block.';
    no[at].why = why + fix;
  }
  let best = -1; fits.forEach((f, i) => { const b = fits[best]; if (!b || (f.where === b.where ? f.dia > b.dia || (f.dia === b.dia && f.length > b.length) : f.where === 'stock')) best = i; });
  return { fits, no, best, need: list.length ? r3(needs(list[0].dia)) : 0 };
}
