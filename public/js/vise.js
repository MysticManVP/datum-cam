// A real vise: the jaws hold the stock by its sides, lower than its top, and the stock rests on parallels.
// Setup coordinates in mm, z up. Plain numbers in, plain numbers out: no DOM, so Node can test it.
const r2 = v => Math.round(v * 100) / 100 || 0;
const mm = v => +v.toFixed(1) || 0;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// base: from the machine table to the vise bed. Typical sizes: the user can type their own.
// listed smallest first: defaultVise takes the first one that will do
export const VISES = {
  v3: { label: '3 in (75 mm) machine vise', jawWidth: 76, jawHeight: 30, jawDepth: 18, opening: 76, base: 45 },
  v4: { label: '4 in (100 mm) machine vise', jawWidth: 102, jawHeight: 35, jawDepth: 22, opening: 100, base: 50 },
  t100: { label: '100 mm (4 in) screwless toolmaker’s vise', jawWidth: 100, jawHeight: 45, jawDepth: 30, opening: 125, base: 35 },
  lp4: { label: '4 in (100 mm) low-profile vise', jawWidth: 102, jawHeight: 22, jawDepth: 20, opening: 130, base: 25 },
  v5: { label: '5 in (125 mm) machine vise', jawWidth: 127, jawHeight: 40, jawDepth: 25, opening: 125, base: 60 },
  lp5: { label: '5 in (125 mm) low-profile vise', jawWidth: 127, jawHeight: 25, jawDepth: 22, opening: 160, base: 30 },
  v6: { label: '6 in (150 mm) machine vise', jawWidth: 152, jawHeight: 45, jawDepth: 30, opening: 150, base: 70 },
};

const MIN_GRIP = 3, SAFE_GRIP = 5;
const CLEAR = 0.5; // the cutter stays this far above the jaws
const PARALLEL = 4; // thickness of one parallel

// stock measured across the jaws (what the opening has to take) and along them
const sizes = (stock, axis) => {
  const w = stock.xmax - stock.xmin, l = stock.ymax - stock.ymin;
  return axis === 'x' ? { across: w, along: l } : { across: l, along: w };
};

export function defaultVise(stock, part) {
  // jaws along the longer sides hold best
  const long = stock.xmax - stock.xmin >= stock.ymax - stock.ymin ? ['y', 'x'] : ['x', 'y'];
  const all = Object.entries(VISES).flatMap(([size, v]) => long.map(axis => ({ size, v, axis, ...sizes(stock, axis) })));
  const fits = all.filter(c => c.across <= c.v.opening + 1e-6);
  const cover = c => Math.min(1, c.v.jawWidth / c.along);
  const pick = fits.find(c => cover(c) >= 0.5)
    // a long bar: take the jaws that cover most of it
    || [...fits].sort((a, b) => cover(b) - cover(a))[0]
    // too big for all of them: the nearest miss, so checkVise can say by how much
    || [...all].sort((a, b) => (a.across - a.v.opening) - (b.across - b.v.opening))[0];
  const { label, ...dims } = pick.v;

  const height = stock.zmax - stock.zmin;
  const beside = [part.xmin - stock.xmin, stock.xmax - part.xmax, part.ymin - stock.ymin, stock.ymax - part.ymax].some(m => m > 0.05);
  // with material round the part the outline is cut down to its bottom, so the jaws stay under that
  const room = beside ? part.zmin - stock.zmin - CLEAR : height - 1;
  const grip = Math.min(Math.max(MIN_GRIP, Math.floor(room * 2 + 1e-6) / 2), dims.jawHeight, height);
  return { size: pick.size, axis: pick.axis, ...dims, grip: r2(grip), shift: 0, on: true };
}

const RANGE = { base: [0, 300], jawWidth: [10, 600], jawHeight: [5, 200], jawDepth: [3, 150], opening: [2, 1000], grip: [0, 200], shift: [-1000, 1000] };

export function cleanVise(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const preset = Object.hasOwn(VISES, v.size) ? VISES[v.size] : null;
  const out = { size: preset ? v.size : 'custom', axis: v.axis === 'x' ? 'x' : 'y' };
  const fallback = { base: 40, jawDepth: 20, grip: MIN_GRIP, shift: 0, ...preset };
  for (const [k, [lo, hi]] of Object.entries(RANGE)) {
    const given = (typeof v[k] === 'number' || (typeof v[k] === 'string' && v[k].trim())) && Number.isFinite(Number(v[k]));
    const n = given ? Number(v[k]) : fallback[k];
    if (n === undefined) return null; // a vise of our own with no size cannot be used
    out[k] = r2(clamp(n, lo, hi));
  }
  out.on = v.on !== false;
  return out;
}

// a box from measures across and along the jaws
const boxAt = (axis, name, kind, [a0, a1], [b0, b1], zbot, ztop) => {
  const [x, y] = axis === 'x' ? [[a0, a1], [b0, b1]] : [[b0, b1], [a0, a1]];
  return { name, kind, xmin: r2(x[0]), ymin: r2(y[0]), xmax: r2(x[1]), ymax: r2(y[1]), zbot: r2(zbot), ztop: r2(ztop) };
};

function layout(vise, stock) {
  const x = vise.axis === 'x';
  const faces = x ? [stock.xmin, stock.xmax] : [stock.ymin, stock.ymax];
  const mid = (x ? stock.ymin + stock.ymax : stock.xmin + stock.xmax) / 2 + vise.shift;
  const ztop = stock.zmin + vise.grip;
  return { faces, span: [mid - vise.jawWidth / 2, mid + vise.jawWidth / 2], ztop, zbot: ztop - vise.jawHeight };
}

export function viseBoxes(vise, stock) {
  if (!vise || vise.on === false) return [];
  const { faces: [lo, hi], span, ztop, zbot } = layout(vise, stock), t = vise.jawDepth;
  const low = [lo - t, lo], high = [hi, hi + t];
  // the fixed jaw is at the back of the machine, or on the left
  const [fixed, moving] = vise.axis === 'x' ? [low, high] : [high, low];
  return [boxAt(vise.axis, 'Fixed jaw', 'vise', fixed, span, zbot, ztop), boxAt(vise.axis, 'Moving jaw', 'vise', moving, span, zbot, ztop)];
}

// the bed and the parallels are only drawn: they are never above the bottom of the stock
export function viseParts(vise, stock) {
  if (!vise || vise.on === false) return [];
  const { faces: [lo, hi], span, zbot } = layout(vise, stock), t = vise.jawDepth;
  const bedTop = Math.min(zbot, stock.zmin);
  const out = [boxAt(vise.axis, 'Vise bed', 'vise-body', [lo - t, hi + t], span, bedTop - Math.max(5, vise.base ?? 40), bedTop)];
  if (bedTop < stock.zmin - 0.01) {
    const w = Math.min(PARALLEL, (hi - lo) / 2);
    for (const across of [[lo, lo + w], [hi - w, hi]]) out.push(boxAt(vise.axis, 'Parallel', 'vise-body', across, span, bedTop, stock.zmin));
  }
  return out;
}

const viseName = vise => {
  const p = VISES[vise.size];
  return p ? p.label : `custom vise (${mm(vise.jawWidth)} mm jaws)`;
};

export function checkVise(vise, { stock, part, lowestSideCut = null, throughBottom = false, cutter } = {}) {
  if (!vise || vise.on === false) return { ok: true, items: [] };
  const items = [], say = (kind, text) => items.push({ kind, text });
  const { across, along } = sizes(stock, vise.axis), height = stock.zmax - stock.zmin, grip = vise.grip;

  if (across > vise.opening + 0.01) {
    const other = sizes(stock, vise.axis === 'x' ? 'y' : 'x').across <= vise.opening;
    say('bad', `The vise does not open far enough: the stock is ${mm(across)} mm across the jaws and they open ${mm(vise.opening)} mm, ${mm(across - vise.opening)} mm short. ${other ? 'Turn the jaws the other way.' : 'Use a bigger vise or clamp the stock down instead.'}`);
  }

  if (grip < MIN_GRIP) say('bad', `The jaws hold only ${mm(grip)} mm of the stock, which is not safe. Hold at least ${MIN_GRIP} mm.`);
  else if (grip < SAFE_GRIP || grip < height / 6) say('warn', `The jaws hold only ${mm(grip)} mm of a ${mm(height)} mm tall stock. Take light cuts or grip deeper if you can.`);
  if (grip > height + 0.01) say('warn', `The jaws stand ${mm(grip - height)} mm above the top of the stock. Lower the grip.`);

  const ztop = stock.zmin + grip;
  const gap = lowestSideCut === null ? null : lowestSideCut - ztop;
  if (gap !== null && gap < CLEAR - 0.01) {
    const best = Math.floor((lowestSideCut - stock.zmin - CLEAR) * 10 + 1e-6) / 10;
    const who = cutter > 0 ? `the ${mm(cutter)} mm cutter` : 'the cutter';
    const fix = best >= MIN_GRIP
      ? `Lower the grip by ${mm(grip - best)} mm, to ${mm(best)} mm.`
      : `${best > 0 ? `Only ${mm(best)} mm of grip would be left, which is too little.` : 'There is nothing left to hold below the cut.'} Use taller stock with more material under the part, or hold it another way.`;
    say('bad', `The jaws are in the way: ${who} would hit them. ${fix}`);
  }

  if (grip > vise.jawHeight + 0.01) say('bad', `The stock would hang ${mm(grip - vise.jawHeight)} mm below the vise bed. The jaws are only ${mm(vise.jawHeight)} mm tall, so grip no deeper than that.`);
  if (across < 2 * PARALLEL) say('warn', `The stock is only ${mm(across)} mm across the jaws, too narrow to sit on a pair of parallels.`);

  // how far the stock sticks out past each end of the jaws
  const out = Math.max(0, (along - vise.jawWidth) / 2 + Math.abs(vise.shift));
  if (out >= along - 0.01) say('bad', 'The jaws miss the stock. Move them back towards the middle.');
  else if (out > along / 3 + 0.01) say('warn', `The stock sticks out ${mm(out)} mm past the jaws. It may bend or chatter there: centre the jaws, use a wider vise or support the end.`);

  if (throughBottom) say('warn', grip < vise.jawHeight - 0.01
    ? 'Something is cut right through the bottom. Leave a gap between the parallels under those spots so the tool does not hit them.'
    : 'Something is cut right through the bottom and the stock sits on the vise bed. Raise it on parallels so the tool does not hit the vise.');

  const ok = !items.some(i => i.kind === 'bad');
  if (!items.length) say('ok', `Held ${mm(grip)} mm deep by the ${viseName(vise)}${gap === null ? '' : `, ${mm(gap)} mm below the lowest cut`}.`);
  return { ok, items };
}

// How much higher the stock sits than straight on the table: that much less room is left above it
export const viseLift = vise => !vise || vise.on === false ? 0 : Math.max(0, (vise.base || 0) + vise.jawHeight - vise.grip);

export function viseText(vise) {
  if (!vise || vise.on === false) return '';
  const sides = vise.axis === 'x' ? 'left and right' : 'front and back';
  const rest = vise.jawHeight - vise.grip;
  const shift = Math.abs(vise.shift) < 0.05 ? '' : `, jaws moved ${mm(Math.abs(vise.shift))} mm ${vise.axis === 'x' ? (vise.shift > 0 ? 'back' : 'forward') : (vise.shift > 0 ? 'right' : 'left')}`;
  return `${viseName(vise)}, jaws on the ${sides}, holding ${mm(vise.grip)} mm${rest > 0.05 ? ` on ${mm(rest)} mm parallels` : ''}${shift}`;
}
