// A real CAD machine: reads the part tree (STEP, or the Datum CAM export from Fusion), stands the machine upright,
// works out what moves on X, Y and Z and how far, and builds a model whose axes follow the tool.
//
// DATA (cached in IndexedDB, in the CAD file's own frame, mm):
//   { key, file, source: 'fusion'|'step', up, nodes: [{ id, name, parent }], meshes: [{ node, name, pos, nor, idx, box }], joints, rigid, grounded }
// CONFIG (small, saved with the machine settings, in the machine frame: X right, Y back, Z up, min corner at 0):
//   { key, file, source, R, t, type, label: { nodeId: axis }, look: { nodeId: { opacity, color, button, buttonName } }, spindle,
//     nose: [x, y, z], stickout, range: { x: [back, forward], ... }, rangeFrom: { x: 'joint'|'rails'|'you'|'guess' }, bedBase, spoilboard, beamZ }
//   Ranges are how far the tool can go from where the machine was drawn. Parts are labelled by the axis that moves them;
//   a part inside a labelled part moves with it, and unlabelled parts stay still.

export const AXES = ['x', 'y', 'z'];
export const GREY = '#9aa0a8', SPINDLE_BLACK = '#17181a';
const LABELS = new Set(['fixed', 'x', 'y', 'z']);
const BED_NAME = /work ?(plate|surface|top)|spoil ?board|waste ?board|bed ?(plate|top|board)|t-?slot|fixture ?plate/i;
// blocks drawn to show where the machine can work, not real parts
const REFERENCE = /^(work(ing)? ?(area|envelope|volume|zone)|build (area|volume)|travel|reach|keep.?out)\b/i;
export const referenceParts = data => data.nodes.filter(n => REFERENCE.test(n.name)).map(n => n.id);
const GUESS = { x: 300, y: 300, z: 80 };
const isNum = v => v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round1 = v => Math.round(v * 10) / 10;

// ------------------------------------------------------------------ boxes
const emptyBox = () => [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
const grow = (a, b) => { for (let k = 0; k < 3; k++) { a[0][k] = Math.min(a[0][k], b[0][k]); a[1][k] = Math.max(a[1][k], b[1][k]); } return a; };
export function boxOf(pos) {
  const b = emptyBox();
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < b[0][k]) b[0][k] = v; if (v > b[1][k]) b[1][k] = v; }
  return b;
}

// ------------------------------------------------------------------ tree helpers
export function indexTree(data) {
  if (data._tree) return data._tree;
  const kids = data.nodes.map(() => []), meshes = data.nodes.map(() => []), byId = new Map();
  data.nodes.forEach((n, i) => { byId.set(n.id, i); if (n.parent >= 0) kids[n.parent].push(i); });
  data.meshes.forEach((m, i) => meshes[m.node].push(i));
  const under = i => [...meshes[i], ...kids[i].flatMap(under)];
  const chain = i => { const out = []; for (let n = i; n >= 0; n = data.nodes[n].parent) out.unshift(n); return out; };
  // the useful top: skip wrappers that hold a single assembly and no shapes of their own
  let root = 0;
  while (kids[root].length === 1 && !meshes[root].length) root = kids[root][0];
  if (!kids[root].length && root) root = data.nodes[root].parent;
  const tree = { kids, meshes, byId, under, chain, root };
  Object.defineProperty(data, '_tree', { value: tree, enumerable: false, configurable: true });
  return tree;
}
export const cleanLabel = s => String(s || 'Part').replace(/:\d+$/, '').trim() || 'Part';
export function makeNodes(list) { // [{ name, parent }] -> nodes with ids that stay the same when the file is exported again
  const used = new Set(), nodes = [];
  for (const { name, parent } of list) {
    const base = (parent >= 0 ? nodes[parent].id + '/' : '') + name;
    let id = base; for (let k = 2; used.has(id); k++) id = `${base}#${k}`;
    used.add(id); nodes.push({ id, name: cleanLabel(name), parent });
  }
  return nodes;
}

// ------------------------------------------------------------------ STEP: the part tree is read from the file's text
const unescapeStep = s => s.replace(/\r?\n/g, '').replace(/''/g, "'")
  .replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (_, h) => h.match(/.{4}/g).map(x => String.fromCharCode(parseInt(x, 16))).join(''))
  .replace(/\\X\\([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
const STEP_TYPES = new Set(['NEXT_ASSEMBLY_USAGE_OCCURRENCE', 'PRODUCT_DEFINITION', 'PRODUCT_DEFINITION_FORMATION', 'PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE', 'PRODUCT',
  'PRODUCT_DEFINITION_SHAPE', 'SHAPE_DEFINITION_REPRESENTATION', 'SHAPE_REPRESENTATION_RELATIONSHIP', 'ADVANCED_BREP_SHAPE_REPRESENTATION', 'MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS']);
// -> { list: [{ name, parent }], solids: [node index of each solid, in the order the STEP reader returns them] }
export function parseStepTree(text) {
  const E = new Map(), of = {};
  for (const m of text.matchAll(/#(\d+)\s*=\s*([A-Z_0-9]+)\s*\(((?:'[^']*'|[^';])*)\)\s*;/g)) {
    if (!STEP_TYPES.has(m[2])) continue;
    E.set(m[1], { type: m[2], body: m[3] }); (of[m[2]] ||= []).push(m[1]);
  }
  const refs = id => [...(E.get(id)?.body || '').replace(/'(?:[^']|'')*'/g, "''").matchAll(/#(\d+)/g)].map(m => m[1]);
  const strings = id => [...(E.get(id)?.body || '').matchAll(/'((?:[^']|'')*)'/g)].map(m => unescapeStep(m[1]));
  const solidCount = new Map(); // shape representation -> number of solids
  for (const r of of.ADVANCED_BREP_SHAPE_REPRESENTATION || []) solidCount.set(r, refs(r).filter(x => /SOLID_BREP|WITH_VOIDS/.test(E.get(x)?.type || '')).length);
  const linked = new Map();
  for (const r of of.SHAPE_REPRESENTATION_RELATIONSHIP || []) {
    const [a, b] = refs(r);
    if (solidCount.has(b)) linked.set(a, (linked.get(a) || 0) + solidCount.get(b));
    else if (solidCount.has(a)) linked.set(b, (linked.get(b) || 0) + solidCount.get(a));
  }
  const solidsOf = new Map(); // product definition -> solids directly in it
  for (const r of of.SHAPE_DEFINITION_REPRESENTATION || []) {
    const [pds, rep] = refs(r), pd = refs(pds).find(x => E.get(x)?.type === 'PRODUCT_DEFINITION');
    if (pd) solidsOf.set(pd, (solidsOf.get(pd) || 0) + (solidCount.get(rep) || 0) + (linked.get(rep) || 0));
  }
  const productName = pd => { const f = refs(pd)[0], p = refs(f).find(x => E.get(x)?.type === 'PRODUCT'); const [id, name] = strings(p); return name || id || 'Part'; };
  const kids = new Map(), used = new Set();
  for (const r of of.NEXT_ASSEMBLY_USAGE_OCCURRENCE || []) {
    const [parent, child] = refs(r), s = strings(r);
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push({ child, name: s[1] || s[0] }); used.add(child);
  }
  const list = [], solids = [];
  const walk = (pd, name, parent, depth) => {
    const i = list.push({ name: name || productName(pd), parent }) - 1;
    if (depth < 60) for (const k of kids.get(pd) || []) walk(k.child, k.name, i, depth + 1);
    for (let n = solidsOf.get(pd) || 0; n > 0; n--) solids.push(i); // an assembly's own solids come after its children
  };
  for (const pd of of.PRODUCT_DEFINITION || []) if (!used.has(pd)) walk(pd, null, -1, 0);
  if (list.filter(n => n.parent < 0).length > 1) { // several top parts: give them one root
    for (const n of list) n.parent++;
    list.unshift({ name: 'Machine', parent: -1 }); for (let i = 0; i < solids.length; i++) solids[i]++;
  }
  return { list, solids };
}
// Combines the STEP reader's shapes with the tree. If they don't line up, uses the reader's own (shallower) groups.
export function machineFromStep(result, text, file) {
  let tree = null;
  try { tree = parseStepTree(text); } catch (e) { console.warn('STEP tree could not be read', e); }
  let list, nodeOf;
  const norm = s => cleanLabel(s).replace(/[^\w]+/g, '').toLowerCase();
  if (tree && tree.list.length && tree.solids.length === result.meshes.length) {
    const named = result.meshes.map((m, i) => [norm(m.name || ''), norm(tree.list[tree.solids[i]].name)]).filter(([a]) => a && !/^solid\d*$/.test(a));
    const hits = named.filter(([a, b]) => a === b || a.includes(b) || b.includes(a)).length;
    if (!named.length || hits / named.length > 0.5) { list = tree.list; nodeOf = tree.solids; }
  }
  if (!list) {
    list = []; nodeOf = [];
    const walk = (n, parent) => { const i = list.push({ name: n.name || 'Part', parent }) - 1; for (const k of n.meshes || []) nodeOf[k] = i; for (const c of n.children || []) walk(c, i); };
    walk(result.root || { name: file, meshes: result.meshes.map((_, i) => i) }, -1);
  }
  const meshes = result.meshes.map((m, i) => {
    const pos = Float32Array.from(m.attributes.position.array);
    return { node: nodeOf[i] ?? 0, name: m.name || '', pos, nor: m.attributes.normal ? Float32Array.from(m.attributes.normal.array) : null, idx: Uint32Array.from(m.index.array), box: boxOf(pos) };
  });
  return finishData({ file, source: 'step', up: null, nodes: makeNodes(list), meshes, joints: [] });
}

// ------------------------------------------------------------------ the file written by the Fusion export script (a zip)
export const MACHINE_FORMAT = 'datum-machine';
export function machineFromExport(files, file) {
  const raw = files['machine.json'], bin = files['shapes.bin'];
  if (!raw || !bin) throw new Error('This is not a Datum CAM machine file');
  const j = JSON.parse(new TextDecoder().decode(raw));
  if (j.format !== MACHINE_FORMAT) throw new Error('This is not a Datum CAM machine file');
  if (j.version > 1) throw new Error('This file was made by a newer export script. Update Datum CAM first');
  if (!Array.isArray(j.nodes) || !Array.isArray(j.meshes) || !j.nodes.length || !j.meshes.length) throw new Error('The machine file has no shapes in it');
  j.nodes.forEach((n, i) => { if (!(Number.isInteger(n.parent) && n.parent >= -1 && n.parent < i)) throw new Error('The machine file has a damaged part tree'); });
  const buf = bin.byteOffset % 4 || bin.byteLength !== bin.buffer.byteLength ? bin.slice().buffer : bin.buffer;
  const part = (Type, at, n) => {
    if (!(Number.isInteger(at) && Number.isInteger(n) && at >= 0 && n >= 0 && at % 4 === 0 && at + n * 4 <= buf.byteLength)) throw new Error('The machine file is incomplete. Export it again');
    return new Type(buf.slice(at, at + n * 4));
  };
  const meshes = j.meshes.map(m => {
    if (!Number.isInteger(m.node) || !j.nodes[m.node]) throw new Error('The machine file has a damaged part tree');
    const pos = part(Float32Array, m.pos, m.nv * 3), nor = m.nor == null ? null : part(Float32Array, m.nor, m.nv * 3), idx = part(Uint32Array, m.idx, m.nt * 3);
    for (const i of idx) if (i >= m.nv) throw new Error('The machine file has a damaged shape. Export it again');
    return { node: m.node, name: String(m.name || ''), pos, nor, idx, box: boxOf(pos) };
  });
  const list = a => Array.isArray(a) ? a : [];
  const node = i => Number.isInteger(i) && j.nodes[i] ? i : -1;
  const joints = list(j.joints).filter(x => x && x.kind === 'slider' && Array.isArray(x.dir) && x.dir.length === 3 && x.dir.every(isNum))
    .map(x => ({ name: String(x.name || 'Joint'), one: node(x.one), two: node(x.two), dir: x.dir.map(Number), value: Number(x.value) || 0, min: isNum(x.min) ? Number(x.min) : null, max: isNum(x.max) ? Number(x.max) : null }));
  const rigid = list(j.rigid).map(g => list(g).map(node).filter(i => i >= 0)).filter(g => g.length > 1);
  return finishData({ file, source: 'fusion', up: j.up === 'Y' || j.up === 'Z' ? j.up : null, nodes: makeNodes(j.nodes.map(n => ({ name: String(n.name || 'Part'), parent: n.parent }))), meshes, joints, rigid, grounded: list(j.grounded).map(node).filter(i => i >= 0) });
}
function finishData(d) {
  d.meshes = d.meshes.filter(m => m.idx.length && m.box[0].every(Number.isFinite));
  if (!d.meshes.length) throw new Error('No shapes were found in this file');
  let tris = 0; for (const m of d.meshes) tris += m.idx.length / 3;
  d.key = `${d.file}|${d.nodes.length}|${d.meshes.length}|${tris}`;
  return d;
}

// ------------------------------------------------------------------ which way is up, right and back
const unit = (k, s) => [0, 1, 2].map(i => i === k ? s : 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]].map(v => v + 0);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mainAxis = v => { let k = 0; for (let i = 1; i < 3; i++) if (Math.abs(v[i]) > Math.abs(v[k])) k = i; return k; };
const apply = (R, t, p) => R.map((r, i) => dot(r, p) + t[i]);
export function mapBox(R, t, b) {
  const p = apply(R, t, b[0]), q = apply(R, t, b[1]);
  return [p.map((v, i) => Math.min(v, q[i])), p.map((v, i) => Math.max(v, q[i]))];
}
const nodeBox = (data, i) => indexTree(data).under(i).reduce((b, m) => grow(b, data.meshes[m].box), emptyBox());
export const partBox = (data, cfg, i) => { const b = nodeBox(data, i); return b[0].every(Number.isFinite) ? mapBox(cfg.R, cfg.t, b) : null; };

// The spindle by name; the biggest one that isn't a bracket for it.
export function findSpindle(data) {
  const T = indexTree(data); let best = -1, size = 0;
  data.nodes.forEach((n, i) => {
    if (!/spindle|router|trimmer/i.test(n.name) || /mount|bracket|clamp|plate|holder|nut|bearing|cnc|machine|table/i.test(n.name) || !T.under(i).length) return;
    const b = nodeBox(data, i), v = (b[1][0] - b[0][0]) * (b[1][1] - b[0][1]) * (b[1][2] - b[0][2]);
    if (v > size) { size = v; best = i; }
  });
  return best;
}
// A spindle is long along its axis, and the collet end is the thin one. -> { axis, up: +1|-1 } or null
export function spindleAxis(data, node) {
  if (node < 0) return null;
  const b = nodeBox(data, node), s = [0, 1, 2].map(k => b[1][k] - b[0][k]);
  const k = s.indexOf(Math.max(...s)), [u, v] = [0, 1, 2].filter(i => i !== k);
  if (s[k] < 1.15 * Math.max(s[u], s[v])) return null;
  const cu = (b[0][u] + b[1][u]) / 2, cv = (b[0][v] + b[1][v]) / 2, r = [0, 0];
  for (const i of indexTree(data).under(node)) {
    const p = data.meshes[i].pos;
    for (let q = 0; q < p.length; q += 3) {
      const f = (p[q + k] - b[0][k]) / s[k], e = f < 0.06 ? 0 : f > 0.94 ? 1 : -1;
      if (e >= 0) r[e] = Math.max(r[e], Math.hypot(p[q + u] - cu, p[q + v] - cv));
    }
  }
  return { axis: k, up: Math.abs(r[0] - r[1]) < 0.05 * Math.max(...r) ? 0 : r[0] < r[1] ? 1 : -1 };
}

// ------------------------------------------------------------------ what moves what
// Follows the sliding joints outwards from the spindle: the spindle side of each joint is what that axis moves.
function moversFromJoints(data, spindle, upAxis) {
  const T = indexTree(data), out = { chain: [], sides: [] };
  const sides = data.joints.map((j, q) => {
    if (j.one < 0 || j.two < 0) return null;
    const a = T.chain(j.one), b = T.chain(j.two); let k = 0;
    while (k < a.length && k < b.length && a[k] === b[k]) k++;
    if (k >= a.length && k >= b.length) return null;
    // a joint to the assembly that holds the part: the part is what moves
    return { q, one: a[k] ?? a.at(-1), two: b[k] ?? b.at(-1), held: k >= a.length ? 'two' : k >= b.length ? 'one' : null, axis: mainAxis(j.dir) };
  }).filter(Boolean);
  out.sides = sides;
  if (spindle < 0) return out;
  let have = new Set(T.chain(spindle)); // parts that contain (or carry) the spindle so far
  const seen = new Set();
  for (let guard = 0; guard < 8; guard++) {
    const next = sides.filter(s => !seen.has(s.q) && (s.held ? have.has(s[s.held]) : have.has(s.one) !== have.has(s.two)))
      .map(s => { const one = s.held ? s.held === 'one' : have.has(s.one); return { ...s, mover: one ? s.one : s.two, base: one ? s.two : s.one }; })
      .sort((a, b) => T.chain(b.mover).length - T.chain(a.mover).length)[0]; // innermost first
    if (!next) break;
    seen.add(next.q); have = new Set([...have, ...T.chain(next.base)]);
    if (!out.chain.some(c => c.axis === next.axis)) out.chain.push(next);
    for (const s of sides) if (s.axis === next.axis) seen.add(s.q); // the twin joint on the other rail
  }
  // an axis that isn't in the spindle's chain but slides on its own: a moving table
  const table = sides.find(s => !out.chain.some(c => c.axis === s.axis) && s.axis !== upAxis);
  if (table && out.chain.length) {
    const still = new Set([...(data.grounded || []), ...(data.grounded || []).flatMap(T.chain)]);
    const mover = table.held ? table[table.held] : still.has(table.one) && !still.has(table.two) ? table.two : table.one;
    out.table = { ...table, mover, base: mover === table.one ? table.two : table.one };
  }
  return out;
}
// No joints (plain STEP): the assembly holding the spindle moves in Z, what holds that moves in X, and the gantry in Y.
function moversFromNames(data, spindle) {
  const T = indexTree(data), out = {};
  const top = T.kids[T.root], find = re => top.find(i => re.test(data.nodes[i].name));
  if (spindle >= 0) {
    const path = T.chain(spindle).filter(i => i !== T.root && !T.chain(T.root).includes(i));
    out.z = path.length > 1 ? path.at(-2) : path.at(-1);
    if (path.length > 2) out.x = path.at(-3);
    else if (path.length === 2 && !/mov|z.?axis/i.test(data.nodes[out.z].name)) { out.x = out.z; out.z = path.at(-1); }
  }
  out.x ??= find(/z.?axis|carriage/i);
  out.y = top.find(i => i !== out.x && i !== out.z && /x.?axis|gantry|beam|bridge/i.test(data.nodes[i].name));
  if (out.x === out.z) delete out.x;
  return out;
}

export function axisOf(data, cfg, node) { // the label that applies to a part
  for (let n = node; n >= 0; n = data.nodes[n].parent) { const l = cfg.label[data.nodes[n].id]; if (l) return l; }
  return 'fixed';
}
export function lookOf(data, cfg, node) { // appearance, inherited from the assemblies above
  const out = { opacity: 1, color: GREY };
  for (const n of indexTree(data).chain(node)) { const l = cfg.look[data.nodes[n].id]; if (l) { if (l.opacity != null) out.opacity = l.opacity; if (l.color) out.color = l.color; } }
  return out;
}

// ------------------------------------------------------------------ first setup from a file
export function analyzeMachine(data) {
  const T = indexTree(data), spindle = findSpindle(data), sp = spindleAxis(data, spindle);
  const notes = [];
  const upK = sp ? sp.axis : data.up === 'Y' ? 1 : 2;
  const J = moversFromJoints(data, spindle, upK), names = moversFromNames(data, spindle);
  // without joints, the gantry's long side is X
  const label = {}; let xK = null, type = 'gantry';
  const tag = (i, l) => { if (i != null && i >= 0) label[data.nodes[i].id] = l; };
  const flat = J.chain.filter(c => c.axis !== upK);
  const jointFor = {};
  if (J.chain.length) {
    const z = J.chain.find(c => c.axis === upK);
    if (z) { tag(z.mover, 'z'); jointFor.z = z; } else tag(names.z, 'z');
    if (flat[0]) { xK = flat[0].axis; tag(flat[0].mover, 'x'); jointFor.x = flat[0]; } else tag(names.x, 'x');
    if (flat[1]) { tag(flat[1].mover, 'y'); jointFor.y = flat[1]; }
    else if (J.table) { type = 'moving-table'; tag(J.table.mover, 'y'); jointFor.y = J.table; }
    else tag(names.y, 'y');
    // parts fixed to a moving part with a rigid joint go along with it
    for (const g of data.rigid || []) {
      const tops = g.map(i => T.chain(i).find(n => n !== T.root && !T.chain(T.root).includes(n))).filter(n => n != null);
      const l = tops.map(i => label[data.nodes[i].id]).find(Boolean);
      const held = new Set((data.grounded || []).map(i => T.chain(i)).flat());
      if (l) for (const i of tops) if (!label[data.nodes[i].id] && !held.has(i)) tag(i, l);
    }
  } else for (const a of AXES) tag(names[a], a);
  const flatAxes = [0, 1, 2].filter(k => k !== upK);
  const idx = a => { const id = Object.keys(label).find(k => label[k] === a); return id == null ? -1 : T.byId.get(id); };
  if (xK == null) {
    const g = idx('y') >= 0 ? idx('y') : T.root, b = nodeBox(data, g);
    xK = flatAxes.reduce((p, k) => (b[1][k] - b[0][k] > b[1][p] - b[0][p] ? k : p));
  }
  const yK = flatAxes.find(k => k !== xK);
  // a joint that isn't linked to the others still gives the limits of the part it moves
  for (const [a, k] of [['x', xK], ['y', yK], ['z', upK]]) {
    const mover = idx(a); if (jointFor[a] || mover < 0) continue;
    const s = J.sides.find(q => q.axis === k && (q.one === mover) !== (q.two === mover));
    if (s) jointFor[a] = { ...s, mover };
  }
  const up = unit(upK, sp?.up || 1);
  // the spindle hangs in front of the gantry, and the front faces the person
  let front = -1;
  const beam = idx('y');
  if (spindle >= 0 && beam >= 0 && type === 'gantry') {
    const a = nodeBox(data, spindle), b = nodeBox(data, beam);
    front = (a[0][yK] + a[1][yK]) > (b[0][yK] + b[1][yK]) ? 1 : -1;
  }
  const back = unit(yK, -front), R = [cross(back, up), back, up];
  const all = mapBox(R, [0, 0, 0], data.meshes.reduce((b, m) => grow(b, m.box), emptyBox()));
  const t = all[0].map(v => -v + 0);
  const cfg = {
    v: 1, key: data.key, file: data.file, source: data.source, R, t, type, label, look: {}, spindle: spindle >= 0 ? data.nodes[spindle].id : null,
    nose: null, stickout: 30, range: {}, rangeFrom: {}, bedBase: 0, spoilboard: null, beamZ: null, upSure: !!sp?.up, notes,
  };
  if (spindle >= 0) cfg.look[cfg.spindle] = { color: SPINDLE_BLACK };
  data.nodes.forEach((n, i) => { // enclosure panels start see-through, and they and the table get a button
    if (i === T.root || T.chain(T.root).includes(i) || !T.kids[i].length || T.chain(i).some(p => p !== i && cfg.look[data.nodes[p].id])) return;
    if (/^(enclosure )?(panels?|doors?|windows?|covers?)$/i.test(n.name)) cfg.look[n.id] = { opacity: 0.3, button: true };
    else if (/^(table|table frame|stand|legs|cabinet)$/i.test(n.name)) cfg.look[n.id] = { button: true };
  });
  for (const i of data.nodes.keys()) { // what is bolted to the table and panels gets a button too, so it isn't left floating when they are off
    const sib = T.kids[i]; if (!sib.some(k => cfg.look[data.nodes[k].id]?.button)) continue;
    if (i !== T.root) for (const k of sib) if (/support|mount|bracket|feet|hinge/i.test(data.nodes[k].name) && T.under(k).length) cfg.look[data.nodes[k].id] ||= { button: true };
  }
  cfg.joint = Object.fromEntries(Object.entries(jointFor).map(([a, s]) => [a, { q: s.q, sign: (s.mover === s.one ? 1 : -1) }]));
  return measure(data, cfg);
}

// ------------------------------------------------------------------ travel, bed and gantry height, measured from the model
// Rails and bearing blocks: how far the blocks can slide before they leave the rail. -> [back, forward] or null
export function railTravel(data, cfg, axis) {
  const T = indexTree(data), k = AXES.indexOf(axis), others = [0, 1, 2].filter(i => i !== k);
  const carried = { z: ['z'], x: ['x', 'z'], y: cfg.type === 'moving-table' ? ['y'] : ['y', 'x', 'z'] }[axis];
  const neighbour = { z: ['x'], x: cfg.type === 'moving-table' ? ['fixed'] : ['y'], y: ['fixed'] }[axis];
  const rails = [], blocks = [];
  data.meshes.forEach(m => {
    const l = axisOf(data, cfg, m.node), moving = carried.includes(l);
    if (!moving && !neighbour.includes(l)) return;
    const path = T.chain(m.node).filter(i => i !== T.root).map(i => data.nodes[i].name).join('/') + '/' + m.name;
    const b = mapBox(cfg.R, cfg.t, m.box), s = b[1].map((v, i) => v - b[0][i]);
    if (/rail/i.test(path) && s[k] > 3 * Math.max(...others.map(i => s[i]))) rails.push({ b, moving });
    else if (/block|bearing|carriage|runner|slider/i.test(path)) blocks.push({ b, moving });
  });
  let lo = -Infinity, hi = Infinity, n = 0;
  for (const r of rails) {
    const on = blocks.filter(q => q.moving !== r.moving && others.every(i => Math.min(q.b[1][i], r.b[1][i]) - Math.max(q.b[0][i], r.b[0][i]) > 1)
      && q.b[1][k] > r.b[0][k] && q.b[0][k] < r.b[1][k]);
    if (!on.length) continue;
    n++;
    const b0 = Math.min(...on.map(q => q.b[0][k])), b1 = Math.max(...on.map(q => q.b[1][k]));
    const [back, fwd] = r.moving ? [b1 - r.b[1][k], b0 - r.b[0][k]] : [r.b[0][k] - b0, r.b[1][k] - b1];
    lo = Math.max(lo, Math.min(0, back)); hi = Math.min(hi, Math.max(0, fwd));
  }
  if (!n || hi - lo < 5) return null;
  return axis === 'y' && cfg.type === 'moving-table' ? [-hi + 0, -lo + 0] : [lo + 0, hi + 0]; // the tool moves the other way over a moving table
}
function jointTravel(data, cfg, axis, rails) {
  const ref = cfg.joint?.[axis], j = ref && data.joints[ref.q];
  if (!j || j.min == null || j.max == null || j.max - j.min < 1) return null;
  const k = AXES.indexOf(axis), along = dot(cfg.R[k], j.dir);
  if (Math.abs(along) < 0.9) return null;
  const s = Math.sign(along) * ref.sign * (axis === 'y' && cfg.type === 'moving-table' ? -1 : 1) * (ref.flip ? -1 : 1);
  const r = [s * (j.min - j.value), s * (j.max - j.value)].sort((a, b) => a - b).map(v => v + 0);
  if (rails && !ref.flip) { // joints can be drawn in either direction: the rails show which way there is room
    const miss = q => Math.abs(q[0] - rails[0]) + Math.abs(q[1] - rails[1]), other = [-r[1] + 0, -r[0] + 0];
    if (miss(other) + 5 < miss(r)) return other;
  }
  return r;
}
export function measure(data, cfg) {
  const T = indexTree(data), sp = cfg.spindle != null ? T.byId.get(cfg.spindle) : undefined;
  const whole = mapBox(cfg.R, cfg.t, data.meshes.reduce((b, m) => grow(b, m.box), emptyBox()));
  if (sp != null && T.under(sp).length) { const b = partBox(data, cfg, sp); cfg.nose = [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2, b[0][2]]; }
  else cfg.nose = [(whole[0][0] + whole[1][0]) / 2, (whole[0][1] + whole[1][1]) / 2, (whole[0][2] + whole[1][2]) / 2];
  for (const a of AXES) {
    if (cfg.rangeFrom[a] === 'you') continue;
    const rails = railTravel(data, cfg, a), joint = jointTravel(data, cfg, a, rails);
    cfg.range[a] = (joint || rails || (a === 'z' ? [-GUESS.z, 0] : [-GUESS[a] / 2, GUESS[a] / 2])).map(round1);
    cfg.rangeFrom[a] = joint ? 'joint' : rails ? 'rails' : 'guess';
  }
  if (!cfg.bedByYou) { const z = bedUnder(data, cfg); cfg.bedFound = z != null; cfg.bedBase = round1(z ?? cfg.nose[2] - cfg.stickout + cfg.range.z[0]); }
  // the plate the bed height came from, so the question about a spoilboard can name it (it is always asked)
  const plate = cfg.bedFound ? data.nodes.findIndex((n, i) => BED_NAME.test(n.name) && T.under(i).length && Math.abs(partBox(data, cfg, i)[1][2] - cfg.bedBase) < 0.6) : -1;
  cfg.bedPart = plate >= 0 ? data.nodes[plate].name : null;
  cfg.beamZ = lowestGantry(data, cfg);
  return cfg;
}
// The highest flat surface that covers a fair part of the area the tool can reach.
function bedUnder(data, cfg) {
  const N = 24, [nx, ny, nz] = cfg.nose, x0 = nx + cfg.range.x[0], y0 = ny + cfg.range.y[0], dx = (cfg.range.x[1] - cfg.range.x[0]) / N, dy = (cfg.range.y[1] - cfg.range.y[0]) / N;
  if (!(dx > 0 && dy > 0)) return null;
  const bedLabels = cfg.type === 'moving-table' ? ['fixed', 'y'] : ['fixed'], H = new Float64Array(N * N).fill(-Infinity);
  for (const m of data.meshes) {
    if (!bedLabels.includes(axisOf(data, cfg, m.node)) || indexTree(data).chain(m.node).some(i => REFERENCE.test(data.nodes[i].name))) continue;
    const b = mapBox(cfg.R, cfg.t, m.box);
    if (b[1][0] < x0 || b[0][0] > x0 + N * dx || b[1][1] < y0 || b[0][1] > y0 + N * dy || b[0][2] > nz) continue;
    const P = i => apply(cfg.R, cfg.t, [m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]]);
    for (let f = 0; f < m.idx.length; f += 3) {
      const A = P(m.idx[f]), B = P(m.idx[f + 1]), C = P(m.idx[f + 2]);
      const det = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]); if (Math.abs(det) < 1e-9) continue;
      const i0 = Math.max(0, Math.ceil((Math.min(A[0], B[0], C[0]) - x0) / dx - 0.5)), i1 = Math.min(N - 1, Math.floor((Math.max(A[0], B[0], C[0]) - x0) / dx - 0.5));
      const j0 = Math.max(0, Math.ceil((Math.min(A[1], B[1], C[1]) - y0) / dy - 0.5)), j1 = Math.min(N - 1, Math.floor((Math.max(A[1], B[1], C[1]) - y0) / dy - 0.5));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = x0 + (i + 0.5) * dx - A[0], py = y0 + (j + 0.5) * dy - A[1];
        const u = (px * (C[1] - A[1]) - (C[0] - A[0]) * py) / det, v = ((B[0] - A[0]) * py - px * (B[1] - A[1])) / det;
        if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
        const z = A[2] + u * (B[2] - A[2]) + v * (C[2] - A[2]);
        if (z < nz && z > H[j * N + i]) H[j * N + i] = z;
      }
    }
  }
  const bins = new Map();
  for (const z of H) if (z > -Infinity) { const q = Math.round(z * 2) / 2; const c = bins.get(q) || [0, z]; bins.set(q, [c[0] + 1, Math.max(c[1], z)]); }
  const good = [...bins.values()].filter(([n]) => n >= 0.08 * N * N).map(([, z]) => z);
  return good.length ? Math.max(...good) : null;
}
// Underside of what passes over the work with the gantry (not the Z axis): limits how tall a part can be.
function lowestGantry(data, cfg) {
  let z = Infinity;
  const x0 = cfg.nose[0] + cfg.range.x[0], x1 = cfg.nose[0] + cfg.range.x[1];
  for (const m of data.meshes) {
    const l = axisOf(data, cfg, m.node);
    if (l !== 'x' && !(l === 'y' && cfg.type === 'gantry')) continue;
    const b = mapBox(cfg.R, cfg.t, m.box);
    if (l === 'x' || (b[1][0] > x0 && b[0][0] < x1)) z = Math.min(z, b[0][2]);
  }
  return Number.isFinite(z) && z > cfg.bedBase ? round1(z) : null;
}

// Numbers the rest of the app uses. The tool tip is `stickout` below the spindle nose.
export function machineNumbers(cfg) {
  const tip = [cfg.nose[0], cfg.nose[1], cfg.nose[2] - cfg.stickout], tableZ = round1(cfg.bedBase + (Number(cfg.spoilboard) || 0));
  return {
    envelope: { min: AXES.map((a, k) => round1(tip[k] + cfg.range[a][0])), max: AXES.map((a, k) => round1(tip[k] + cfg.range[a][1])) },
    tableZ, travel: Object.fromEntries(AXES.map(a => [a, round1(cfg.range[a][1] - cfg.range[a][0])])),
    clearance: cfg.beamZ == null ? null : round1(cfg.beamZ - tableZ),
  };
}
// Outline of the collet nut and spindle above the nose: [{ z, r, top }], each step wider than the one below. Used to check for collisions.
export function spindleShape(data, cfg) {
  const T = indexTree(data), sp = cfg.spindle != null ? T.byId.get(cfg.spindle) : undefined;
  if (sp == null) return null;
  const R = [], [nx, ny, nz] = cfg.nose; // widest radius in each millimetre of height
  for (const i of T.under(sp)) {
    const m = data.meshes[i], P = n => { const p = apply(cfg.R, cfg.t, [m.pos[n * 3], m.pos[n * 3 + 1], m.pos[n * 3 + 2]]); return [p[0] - nx, p[1] - ny, p[2] - nz]; };
    for (let f = 0; f < m.idx.length; f += 3) {
      const t = [P(m.idx[f]), P(m.idx[f + 1]), P(m.idx[f + 2])];
      for (let e = 0; e < 3; e++) {
        const a = t[e], b = t[(e + 1) % 3], [lo, hi] = a[2] < b[2] ? [a, b] : [b, a], h = hi[2] - lo[2];
        for (let k = Math.max(0, Math.floor(lo[2] + 1e-3)); k <= hi[2] + 1e-3; k++) for (const z of [Math.max(k, lo[2]), Math.min(k + 1, hi[2])]) {
          const u = h > 1e-9 ? Math.min(1, Math.max(0, (z - lo[2]) / h)) : 0;
          R[k] = Math.max(R[k] || 0, Math.hypot(lo[0] + (hi[0] - lo[0]) * u, lo[1] + (hi[1] - lo[1]) * u), h > 1e-9 ? 0 : Math.hypot(hi[0], hi[1]));
        }
      }
    }
  }
  const out = [];
  for (let k = 0; k < R.length; k++) {
    const r = R[k] || 0, last = out.at(-1);
    if (!last) out.push({ z: 0, r });
    else if (r > last.r + 1) { if (k - last.z < 5) last.r = r; else out.push({ z: k, r }); } // a chamfer is part of the step above it
    else last.r = Math.max(last.r, r);
  }
  return out.length && out[0].r > 1 ? out.map((s, i) => ({ z: s.z, r: round1(s.r + 0.05), top: out[i + 1]?.z ?? R.length })) : null;
}
// What still needs a look before the numbers can be trusted.
export function openQuestions(cfg) {
  const out = [], n = machineNumbers(cfg);
  if (!cfg.spindle) out.push({ key: 'spindle', text: 'Which part is the spindle?' });
  else if (!cfg.upSure) out.push({ key: 'up', text: 'Check that the machine is the right way up' });
  for (const a of AXES) if (!Object.values(cfg.label).includes(a)) out.push({ key: 'moves-' + a, text: `Which part moves in ${a.toUpperCase()}?` });
  for (const a of AXES) {
    if (cfg.rangeFrom[a] === 'guess') out.push({ key: 'travel-' + a, text: `${a.toUpperCase()} travel is only a placeholder (${n.travel[a]} mm). How far does it really move?` });
    else if (cfg.rangeFrom[a] === 'rails') out.push({ key: 'travel-' + a, text: `${a.toUpperCase()} travel (${n.travel[a]} mm) is measured from the rails. Check it on your machine` });
  }
  if (cfg.spoilboard == null) out.push({ key: 'spoilboard', text: cfg.bedPart ? `How thick is the spoilboard on top of the ${cfg.bedPart}? Say 0 if there is none` : 'How thick is the spoilboard or bed on top of the frame?' });
  if (n.envelope.min[2] > n.tableZ + 1) out.push({ key: 'reach', text: `A tool sticking out ${cfg.stickout} mm stops ${round1(n.envelope.min[2] - n.tableZ)} mm above the bed`, info: true });
  return out;
}

// ------------------------------------------------------------------ changes asked for in the wizard (by the AI): every value is checked
const LIMITS = { maxFeedXY: [10, 60000], maxFeedZ: [10, 30000], rapid: [10, 60000], minRPM: [0, 60000], maxRPM: [100, 100000], maxDOC: [0.05, 50], maxWOC: [0.05, 100], maxSlotDepth: [0.05, 50], maxToolDiameter: [0.1, 100] };
export function applyMachineActions(data, cfg, actions, { controllers = [] } = {}) {
  const T = indexTree(data), out = { done: [], skipped: [], limits: {}, hidden: {}, name: null }; let again = false;
  const nodeOf = v => Number.isInteger(Number(v)) && v !== '' && v !== null ? (data.nodes[Number(v)] ? Number(v) : -1) : -1;
  const label = i => data.nodes[i].name;
  for (const a of Array.isArray(actions) ? actions.slice(0, 60) : []) {
    if (!a || typeof a !== 'object') continue;
    if (a.action === 'look') {
      const parts = (Array.isArray(a.parts) ? a.parts : [a.parts]).map(nodeOf).filter(i => i >= 0);
      if (!parts.length) { out.skipped.push('a part that does not exist'); continue; }
      for (const i of parts) {
        const l = { ...(cfg.look[data.nodes[i].id] || {}) }, said = [];
        if (isNum(a.opacity)) { l.opacity = clamp(Number(a.opacity), 5, 100) / 100; said.push(`${Math.round(l.opacity * 100)}% opacity`); }
        if (typeof a.color === 'string' && /^#[0-9a-f]{6}$/i.test(a.color)) { l.color = a.color.toLowerCase(); said.push('colour'); }
        if (typeof a.button === 'boolean') { l.button = a.button; said.push(a.button ? 'on/off button' : 'no button'); }
        if (typeof a.visible === 'boolean') { out.hidden[data.nodes[i].id] = !a.visible; said.push(a.visible ? 'shown' : 'hidden'); }
        if (!said.length) continue;
        cfg.look[data.nodes[i].id] = l;
        if (isNum(a.opacity) || l.color) for (const k of T.kids[i].flatMap(function all(n) { return [n, ...T.kids[n].flatMap(all)]; })) { // the group's setting wins over older ones inside it
          const c = cfg.look[data.nodes[k].id]; if (!c) continue;
          if (isNum(a.opacity)) delete c.opacity;
          if (a.color && data.nodes[k].id !== cfg.spindle) delete c.color;
        }
        out.done.push(`${label(i)}: ${said.join(', ')}`);
      }
    } else if (a.action === 'moves') {
      const i = nodeOf(a.part), axis = String(a.axis || '').toLowerCase();
      if (i < 0 || !LABELS.has(axis)) { out.skipped.push('a movement I could not use'); continue; }
      if (i === T.root || T.chain(T.root).includes(i)) { out.skipped.push('moving the whole machine'); continue; }
      setMover(data, cfg, i, axis, { only: false }); again = true;
      out.done.push(`${label(i)} ${axis === 'fixed' ? 'stays still' : 'moves in ' + axis.toUpperCase()}`);
    } else if (a.action === 'spindle') {
      const i = nodeOf(a.part); if (i < 0 || !T.under(i).length) { out.skipped.push('a spindle that does not exist'); continue; }
      setSpindle(data, cfg, i); out.done.push(`${label(i)} is the spindle`);
    } else if (a.action === 'set') {
      const v = a.value, f = a.field;
      const t = /^([xyz])Travel$/.exec(f || '');
      if (t && isNum(v) && v > 1 && v < 10000) { setTravel(cfg, t[1], Number(v)); again = true; out.done.push(`${t[1].toUpperCase()} travel ${round1(Number(v))} mm`); }
      else if (f === 'spoilboard' && isNum(v) && v >= 0 && v < 500) { cfg.spoilboard = round1(Number(v)); out.done.push(`Spoilboard ${cfg.spoilboard} mm`); }
      else if (f === 'stickout' && isNum(v) && v >= 1 && v < 300) { cfg.stickout = round1(Number(v)); out.done.push(`Tool sticks out ${cfg.stickout} mm`); }
      else if (f === 'type' && ['gantry', 'moving-table'].includes(v)) { cfg.type = v; again = true; out.done.push(v === 'gantry' ? 'The gantry moves' : 'The table moves'); }
      else if (f === 'name' && typeof v === 'string' && v.trim()) { out.name = v.trim().slice(0, 80); out.done.push(`Name: ${out.name}`); }
      else if (f === 'controller' && controllers.includes(v)) { out.limits.controller = v; out.done.push(`Controller: ${v}`); }
      else if (LIMITS[f] && isNum(v) && v >= LIMITS[f][0] && v <= LIMITS[f][1]) { out.limits[f] = Number(v); out.done.push(`${LIMIT_NAMES[f]} ${Number(v)}`); }
      else out.skipped.push(`${f || 'a setting'} (${String(v).slice(0, 20)} isn't usable)`);
    }
  }
  if (again) measure(data, cfg);
  return out;
}
export const LIMIT_NAMES = { maxFeedXY: 'Max feed XY', maxFeedZ: 'Max feed Z', rapid: 'Rapid rate', minRPM: 'Min spindle rpm', maxRPM: 'Max spindle rpm', maxDOC: 'Max depth of cut', maxWOC: 'Max width of cut', maxSlotDepth: 'Max slot depth', maxToolDiameter: 'Max tool diameter' };
// only: this part becomes the single one for that axis (the wizard's lists); otherwise it is added to the others
export function setMover(data, cfg, i, axis, { only = true } = {}) {
  if (only) for (const k of Object.keys(cfg.label)) if (cfg.label[k] === axis) delete cfg.label[k];
  if (i >= 0) cfg.label[data.nodes[i].id] = axis;
}
export function setTravel(cfg, axis, mm) { // keeps the end with no room where it is and moves the other one
  const [b, f] = cfg.range[axis];
  cfg.range[axis] = (Math.abs(b) <= Math.abs(f) ? [b, b + mm] : [f - mm, f]).map(round1);
  cfg.rangeFrom[axis] = 'you';
}
export function flipTravel(cfg, axis) { const [b, f] = cfg.range[axis]; cfg.range[axis] = [-f + 0, -b + 0]; cfg.rangeFrom[axis] = 'you'; }
export function setSpindle(data, cfg, i) {
  if (cfg.spindle && cfg.look[cfg.spindle]?.color === SPINDLE_BLACK) delete cfg.look[cfg.spindle].color;
  cfg.spindle = data.nodes[i].id; cfg.look[cfg.spindle] = { ...(cfg.look[cfg.spindle] || {}), color: SPINDLE_BLACK };
  measure(data, cfg);
}
// Turns the whole machine a quarter turn about a machine axis and measures it again.
export function turnMachine(data, cfg, axis) {
  const [X, Y, Z] = cfg.R, neg = v => v.map(q => -q + 0);
  cfg.R = axis === 'x' ? [X, neg(Z), Y] : axis === 'y' ? [Z, Y, neg(X)] : [neg(Y), X, Z];
  cfg.t = mapBox(cfg.R, [0, 0, 0], data.meshes.reduce((b, m) => grow(b, m.box), emptyBox()))[0].map(v => -v + 0);
  cfg.upSure = true;
  for (const a of AXES) if (cfg.rangeFrom[a] === 'you') cfg.rangeFrom[a] = 'guess';
  return measure(data, cfg);
}

// Short part list for the AI: every assembly, and single parts unless they are just "Component12".
export function treeForAI(data, cfg, max = 170) {
  const T = indexTree(data), out = [];
  const walk = (i, d) => {
    if (out.length >= max) return;
    const b = partBox(data, cfg, i), kids = T.kids[i];
    if (d <= 1 || kids.length || !/^(component|body|solid|part)[\s_]*\d*/i.test(data.nodes[i].name)) {
      const l = lookOf(data, cfg, i);
      out.push(`${'  '.repeat(d)}${i}: ${data.nodes[i].name}${kids.length ? ` (${T.under(i).length} shapes)` : ''}${b ? ` size ${b[1].map((v, k) => Math.round(v - b[0][k])).join('x')} at ${b[0].map(Math.round).join(',')}` : ' (no shape)'} moves:${axisOf(data, cfg, i)}${l.opacity < 1 ? ` opacity:${Math.round(l.opacity * 100)}` : ''}`);
    }
    if (d < 4) for (const k of kids) walk(k, d + 1);
  };
  walk(T.root, 0);
  return out.join('\n');
}

// ------------------------------------------------------------------ the 3D model
// Tool tip positions are machine coordinates; the groups move by how far the tip is from where the machine was drawn.
export function buildCadRig(THREE, data, cfg, hidden = {}) {
  const T = indexTree(data), root = new THREE.Group(); root.name = 'machine';
  const frame = new THREE.Matrix4().set(...cfg.R[0], cfg.t[0], ...cfg.R[1], cfg.t[1], ...cfg.R[2], cfg.t[2], 0, 0, 0, 1);
  const groups = {}; for (const l of LABELS) { groups[l] = new THREE.Group(); groups[l].name = l; const g = new THREE.Group(); g.matrixAutoUpdate = false; g.matrix.copy(frame); groups[l].add(g); groups[l].inner = g; root.add(groups[l]); }
  const mats = new Map(), meshes = [];
  const mat = (color, opacity, lit) => {
    const k = `${color}|${opacity}|${lit}`;
    if (!mats.has(k)) mats.set(k, new THREE.MeshStandardMaterial({ color: new THREE.Color(color), metalness: 0.15, roughness: 0.6, side: THREE.DoubleSide, transparent: opacity < 1, opacity, depthWrite: opacity >= 1, emissive: new THREE.Color(lit ? 0x1f6fb0 : 0), emissiveIntensity: lit ? 0.8 : 0 }));
    return mats.get(k);
  };
  for (const m of data.meshes) {
    if (!m.geo) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
      if (m.nor) g.setAttribute('normal', new THREE.BufferAttribute(m.nor, 3));
      g.setIndex(new THREE.BufferAttribute(m.idx, 1));
      if (!m.nor) g.computeVertexNormals();
      Object.defineProperty(m, 'geo', { value: g, enumerable: false, configurable: true });
    }
    const o = new THREE.Mesh(m.geo); o.userData.node = m.node; o.name = data.nodes[m.node].name; meshes.push(o);
  }
  const rig = { root, groups, cad: true };
  rig.refresh = (c = cfg, hide = hidden, selected = -1) => {
    cfg = c; hidden = hide;
    const lit = selected >= 0 ? new Set(T.under(selected).map(i => meshes[i])) : null;
    frame.set(...cfg.R[0], cfg.t[0], ...cfg.R[1], cfg.t[1], ...cfg.R[2], cfg.t[2], 0, 0, 0, 1);
    for (const l of LABELS) { groups[l].inner.matrix.copy(frame); groups[l].inner.matrixWorldNeedsUpdate = true; }
    for (const o of meshes) {
      const n = o.userData.node, look = lookOf(data, cfg, n), g = groups[axisOf(data, cfg, n)].inner;
      if (o.parent !== g) g.add(o);
      o.material = mat(look.color, look.opacity, !!lit?.has(o));
      o.visible = !T.chain(n).some(i => hidden[data.nodes[i].id]);
      o.renderOrder = look.opacity < 1 ? 2 : 0;
    }
  };
  rig.pose = (x, y, z, stickout = cfg.stickout) => {
    const d = cadPose(cfg, x, y, z, stickout);
    for (const l of LABELS) groups[l].position.set(...d[l]);
  };
  // idle: where it was drawn, with Z all the way up
  rig.park = () => rig.pose(cfg.nose[0], cfg.nose[1], cfg.nose[2] - cfg.stickout + cfg.range.z[1], cfg.stickout);
  rig.spindleShown = () => cfg.spindle != null && !T.chain(T.byId.get(cfg.spindle) ?? T.root).some(i => hidden[data.nodes[i].id]);
  rig.dispose = () => { for (const m of mats.values()) m.dispose(); };
  rig.refresh();
  return rig;
}
export function cadPose(cfg, x, y, z, stickout = cfg.stickout) {
  const dx = x - cfg.nose[0], dy = y - cfg.nose[1], dz = z - (cfg.nose[2] - stickout), table = cfg.type === 'moving-table';
  return { fixed: [0, 0, 0], y: [0, table ? -dy : dy, 0], x: [dx, table ? 0 : dy, 0], z: [dx, table ? 0 : dy, dz] };
}

// Saved settings can come from an edited or older file: keep only what is usable.
export function validCadConfig(c) {
  const vec = v => Array.isArray(v) && v.length === 3 && v.every(q => typeof q === 'number' && Number.isFinite(q));
  return !!c && typeof c === 'object' && c.v === 1 && typeof c.key === 'string' && Array.isArray(c.R) && c.R.length === 3 && c.R.every(vec) && vec(c.t) && vec(c.nose)
    && ['gantry', 'moving-table'].includes(c.type) && !!c.label && !!c.look && isNum(c.stickout) && isNum(c.bedBase)
    && AXES.every(a => Array.isArray(c.range?.[a]) && c.range[a].length === 2 && c.range[a].every(q => typeof q === 'number' && Number.isFinite(q)));
}
