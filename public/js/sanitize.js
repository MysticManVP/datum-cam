import { cleanVise } from './vise.js';
import { oldDirection } from './ops.js';
// Cleans data that comes from outside the running app (saved projects, project and bundle files, tool
// libraries, AI answers) before it is used: numbers become numbers, names lose control characters and are
// capped, ids are plain, unknown fields are dropped. The page also escapes what it shows; this is the second
// layer, and it keeps line breaks out of names that end up in G-code comments.

const finite = (v, def) => { const n = Number(v); return v !== '' && v !== null && v !== undefined && Number.isFinite(n) ? n : def; };
export const cleanName = (s, max = 80) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
// Custom G-code: the line breaks are part of the program. Joining lines would drop every command after a ";" comment.
const cleanCode = s => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').slice(0, 200000);
export const safeId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id) ? id : null;
const oneOf = (v, list, def) => list.includes(v) ? v : def;
const nums = (a, n, def) => Array.isArray(a) && a.length >= n ? a.slice(0, n).map((v, i) => finite(v, def[i])) : def;

// A parameter value: numbers, short strings ('auto', option names), booleans, or point lists.
function cleanValue(v, key) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean' || v === null) return v;
  if (typeof v === 'string') return key === 'manualText' ? cleanCode(v) : cleanName(v, 2000);
  if (Array.isArray(v)) return v.slice(0, 5000).map(p => Array.isArray(p) ? p.slice(0, 3).map(x => finite(x, 0)) : p && typeof p === 'object' ? [p.x, p.y, ...(p.z == null ? [] : [p.z])].map(x => finite(x, 0)) : finite(p, 0));
  return null;
}

export const COOLANTS = ['off', 'air', 'mist', 'flood'];
export const TAB_SIZE = { width: 6, height: 2 };
// What the user prefers on this machine: coolant, and the size of holding tabs
export function cleanMachinePrefs(m) {
  const size = (v, def, max) => { const n = finite(v, def); return n > 0 ? Math.min(max, n) : def; };
  return { coolant: oneOf(m?.coolant, COOLANTS, 'off'), tabs: { width: size(m?.tabs?.width, TAB_SIZE.width, 100), height: size(m?.tabs?.height, TAB_SIZE.height, 50) } };
}

const FEED_KEYS = ['rpm', 'feed', 'plunge', 'ramp'];
export function cleanFeeds(f) {
  const o = {};
  for (const k of FEED_KEYS) if (f && Object.hasOwn(f, k)) { const v = finite(f[k], null); if (v !== null && v >= 0) o[k] = v; }
  if (f && COOLANTS.includes(f.coolant)) o.coolant = f.coolant;
  if (f && typeof f.confidence === 'string') o.confidence = cleanName(f.confidence, 120);
  return o;
}

// ops: the OPS table (operation types and their parameter keys); newId(): a fresh id
export function cleanOp(op, ops, newId) {
  if (!op || typeof op !== 'object' || !Object.hasOwn(ops, op.type)) return null;
  const allowed = new Set(ops[op.type].params.map(p => p.key)), params = {};
  for (const [k, v] of Object.entries(oldDirection(op.type, op.params || {}))) if (allowed.has(k)) params[k] = cleanValue(v, k);
  if (['face', 'adaptive', 'adaptive2d', 'pocket', 'contour', 'ramp', 'steepShallow', 'parallel', 'scallop', 'spiral', 'radial', 'morphedSpiral'].includes(op.type) && !('area' in params)) params.area = 'whole stock'; // the same for this one
  if (op.type === 'pocket' && !('flatDetect' in params)) params.flatDetect = false; // and this one
  if (op.type === 'contour2d' && !('wallFinish' in params)) params.wallFinish = 'off'; // saved before this setting existed: keep its toolpath
  return {
    id: safeId(op.id) || newId(), type: op.type, name: cleanName(op.name) || ops[op.type].name,
    toolId: safeId(op.toolId), params, feeds: cleanFeeds(op.feeds), feedsAuto: op.feedsAuto !== false,
    // coolant of its own: said so, or set before the job had a coolant setting
    coolantOwn: op.coolantOwn === undefined ? !!op.feeds?.coolant && op.feeds.coolant !== 'off' && COOLANTS.includes(op.feeds.coolant) : op.coolantOwn === true,
    visible: op.visible !== false, reason: cleanName(op.reason, 600),
  };
}

const cleanStock = (s, def, origins) => ({
  ...def, mode: oneOf(s?.mode, ['offset', 'fixed'], def.mode),
  side: finite(s?.side, def.side), top: finite(s?.top, def.top), bottom: finite(s?.bottom, def.bottom),
  fixed: nums(s?.fixed, 3, def.fixed), at: Array.isArray(s?.at) && s.at.length >= 2 ? s.at.slice(0, 2).map(v => finite(v, null)) : null, sides: Array.isArray(s?.sides) && s.sides.length >= 4 ? s.sides.slice(0, 4).map(v => Math.max(0, finite(v, 0))) : null, wcs: oneOf(s?.wcs, origins, def.wcs), ...(s?.wcsOn === 'part' ? { wcsOn: 'part' } : {}),
  ...(s?.only === true ? { only: true, piece: ['xmin', 'ymin', 'zmin', 'xmax', 'ymax', 'zmax'].every(k => Number.isFinite(s.piece?.[k])) ? Object.fromEntries(['xmin', 'ymin', 'zmin', 'xmax', 'ymax', 'zmax'].map(k => [k, s.piece[k]])) : null } : {}), // only the piece the part is in
  ...(typeof s?.same === 'boolean' ? { same: s.same } : {}), // later setups: the block of the setup before, turned with the part
});
const cleanFixtures = list => (Array.isArray(list) ? list : []).slice(0, 50).map(f => ({
  kind: f?.kind === 'keep-out' ? 'keep-out' : 'clamp', name: cleanName(f?.name, 40) || 'Clamp', enabled: f?.enabled !== false,
  x: finite(f?.x, 0), y: finite(f?.y, 0), w: finite(f?.w, 10), l: finite(f?.l, 10), h: finite(f?.h, 10),
}));
const WORK_OFFSETS = ['G54', 'G55', 'G56', 'G57', 'G58', 'G59'];

// Which side of the part a setup is for (Plan the sides)
const cleanSide = s => s && typeof s === 'object' ? { id: oneOf(s.id, ['top', 'bottom', 'front', 'back', 'left', 'right'], 'top'), order: Math.max(0, Math.min(5, Math.round(finite(s.order, 0)))), of: Math.max(1, Math.min(6, Math.round(finite(s.of, 1)))), opposite: !!s.opposite, floor: finite(s.floor, null), note: cleanName(s.note, 900) } : null;

// A saved project (localStorage or a project / bundle file). ctx: { ops, newId, defaultStock, origins }
// What the user decided for the whole job: the only cutters that may be used, and an order that is kept
export const cleanRules = r => ({ tools: Array.isArray(r?.tools) && r.tools.length ? r.tools.map(safeId).filter(Boolean).slice(0, 300) : null, spotLast: r?.spotLast === true, keepOrder: r?.keepOrder === true });
export function cleanProject(p, { ops, newId, defaultStock, origins }) {
  if (!p || typeof p !== 'object') return null;
  const stock = cleanStock(p.stock, defaultStock, origins);
  const opList = list => (Array.isArray(list) ? list : []).slice(0, 500).map(o => cleanOp(o, ops, newId)).filter(Boolean);
  const out = {
    stock, material: cleanName(p.material, 60) || undefined, fixtures: cleanFixtures(p.fixtures),
    placement: Array.isArray(p.placement) ? nums(p.placement, 2, [0, 0]) : null, ops: opList(p.ops),
    chat: (Array.isArray(p.chat) ? p.chat : []).slice(-60).map(m => ({ role: oneOf(m?.role, ['ai', 'user', 'sys'], 'sys'), text: cleanName(m?.text, 8000), ...(m?.extra ? { extra: cleanCode(m.extra).slice(0, 4000) } : {}) })),
    part: p.part && typeof p.part === 'object' ? { name: cleanName(p.part.name, 200), units: oneOf(p.part.units, ['mm', 'cm', 'm', 'inch'], 'mm'),
      upAxis: oneOf(p.part.upAxis, ['Z', 'Y'], 'Z'), rotation: nums(p.part.rotation, 3, [0, 0, 0]) } : null,
    activeSetup: safeId(p.activeSetup), rules: cleanRules(p.rules),
  };
  if (Array.isArray(p.setups)) out.setups = p.setups.slice(0, 20).map(su => ({
    id: safeId(su?.id) || newId(), name: cleanName(su?.name, 60) || 'Setup', workOffset: oneOf(su?.workOffset, WORK_OFFSETS, 'G54'),
    flipped: !!su?.flipped, rotation: nums(su?.rotation, 3, [0, 0, 0]), stock: cleanStock(su?.stock, defaultStock, origins),
    fixtures: cleanFixtures(su?.fixtures), placement: Array.isArray(su?.placement) ? nums(su.placement, 2, [0, 0]) : null,
    selected: safeId(su?.selected) || 'setup', side: cleanSide(su?.side), coolant: oneOf(su?.coolant, COOLANTS, null), program: cleanName(su?.program, 60), held: !!su?.held, vise: cleanVise(su?.vise), ops: opList(su?.ops),
  }));
  return out;
}

// A tool from a saved or imported library. types: allowed tool types.
// Plain values only (numbers, booleans, short strings), one level of nesting (the tool holder).
function plain(obj, depth) {
  const o = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (typeof v === 'number') { if (Number.isFinite(v)) o[k] = v; }
    else if (typeof v === 'boolean') o[k] = v;
    else if (typeof v === 'string') o[k] = cleanName(v, 120);
    else if (depth > 0 && v && typeof v === 'object' && !Array.isArray(v)) o[k] = plain(v, depth - 1);
  }
  return o;
}
const TOOL_NUMBERS = ['diameter', 'cornerRadius', 'angle', 'pitch', 'flutes', 'fluteLength', 'shankDiameter', 'stickout', 'tipDiameter'];
const onlyNumbers = (o, keys) => { for (const k of keys) if (k in o) { const n = finite(o[k], null); if (n === null || typeof o[k] === 'boolean') delete o[k]; else o[k] = n; } };
export function cleanTool(t, types, newId) {
  if (!t || typeof t !== 'object' || !types.includes(t.type)) return null;
  const o = plain(t, 1);
  o.id = safeId(t.id) || newId();
  onlyNumbers(o, TOOL_NUMBERS);
  if (o.holder && typeof o.holder === 'object') onlyNumbers(o.holder, ['diameter', 'length']); else delete o.holder;
  // the tool number is written into the program (T1 M6), so it must be a plain whole number
  const number = typeof o.number === 'boolean' ? null : finite(o.number, null);
  if (Number.isInteger(number) && number > 0) o.number = number; else delete o.number;
  if (!(o.diameter > 0)) return null;
  return o;
}
// A whole library: tools without a usable number get the next free one.
export function cleanTools(list, types, newId) {
  const tools = list.map(t => cleanTool(t, types, newId)).filter(Boolean);
  let next = Math.max(0, ...tools.map(t => t.number || 0));
  for (const t of tools) if (!t.number) t.number = ++next;
  return tools;
}

// Raw G-code steps: only the user may write or change them, never the AI.
export const isRawCode = (type, ...params) => type === 'manual' && params.some(p => p?.manualKind === 'custom code');
// How many raw G-code steps a project or template file brings in.
export const countRawCode = p => [...(Array.isArray(p?.ops) ? p.ops : []), ...(Array.isArray(p?.setups) ? p.setups : []).flatMap(s => Array.isArray(s?.ops) ? s.ops : [])]
  .filter(o => isRawCode(o?.type, o?.params)).length;
