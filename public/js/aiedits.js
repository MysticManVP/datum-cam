// Changes the AI asks for, checked before they are used and described afterwards. Every setting has to exist, have the right
// kind of value and one of its allowed options; whatever is wrong becomes a plain sentence that goes back to the AI and, if it
// still fails, to the user. Nothing is dropped without saying so. No DOM, so Node can test it.
import { wantsNewTool } from './toolimport.js';

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const show = v => v === null || v === undefined || v === '' ? 'automatic' : v === true ? 'on' : v === false ? 'off' : Array.isArray(v) ? `${v.length} point${v.length === 1 ? '' : 's'}` : typeof v === 'object' ? JSON.stringify(v).slice(0, 60) : isNum(v) ? String(Math.round(v * 1000) / 1000) : String(v).slice(0, 60);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || (a !== '' && b !== '' && a != null && b != null && typeof a !== 'object' && typeof b !== 'object' && String(a) === String(b));

// [[x,y],...], [{x,y},...] or one point -> [[x,y(,z)],...]; null when it is not a list of points
export function toPoints(v) {
  if (!Array.isArray(v)) return null;
  const list = v.length >= 2 && v.length <= 3 && v.every(n => isNum(n)) ? [v] : v, out = [];
  for (const p of list) {
    const a = Array.isArray(p) ? p.slice(0, 3) : p && typeof p === 'object' ? [p.x ?? p.X, p.y ?? p.Y, ...((p.z ?? p.Z) != null ? [p.z ?? p.Z] : [])] : null;
    if (!a || a.length < 2 || a.some(n => n === null || n === '' || typeof n === 'boolean' || !Number.isFinite(Number(n)))) return null;
    out.push(a.map(Number));
  }
  return out;
}

// One setting: { value } or { problem }
export function checkValue(p, v) {
  const name = `“${p.label.replace(/ \(.*\)/, '')}” (${p.key})`;
  if (p.key === 'spotOnly' && (typeof v === 'boolean' || /^(true|yes|on|false|no|off)$/i.test(String(v)))) return { value: v === true || /^(true|yes|on)$/i.test(String(v)) ? 0.5 : 0 }; // (often answered as yes / no)
  if (p.type === 'bool') {
    if (typeof v === 'boolean') return { value: v };
    if (/^(true|yes|on|1)$/i.test(String(v))) return { value: true };
    if (/^(false|no|off|0)$/i.test(String(v))) return { value: false };
    return { problem: `${name} must be true or false, not ${show(v)}` };
  }
  if (p.type === 'select') {
    const s = String(v ?? '').trim().toLowerCase(), hit = p.options.find(o => o.toLowerCase() === s) || (l => l.length === 1 && s ? l[0] : null)(p.options.filter(o => o.toLowerCase().startsWith(s)));
    return hit ? { value: hit } : { problem: `${name} must be one of: ${p.options.join(', ')}. ${show(v)} is not` };
  }
  if (p.type === 'points') { const pts = toPoints(v); return pts ? { value: pts } : { problem: `${name} must be a list of [x, y] in mm` }; }
  if (p.type === 'text') return typeof v === 'string' ? { value: v } : { problem: `${name} must be text` };
  if (isNum(v)) return { value: v };
  if ((v === null || v === '' || /^auto(matic)?$/i.test(String(v))) && (p.def === null || p.def === 'auto' || p.def === '')) return { value: p.def };
  if (v === null || v === '') return { value: p.def };
  const m = /^\s*(-?\d*\.?\d+)\s*(mm|deg|°|degrees)?\s*$/i.exec(String(v));
  if (m && typeof v === 'string') return { value: Number(m[1]) };
  return { problem: `${name} must be a number${p.unit ? ' in ' + p.unit : ''}${p.def === 'auto' || p.def === null ? ' or auto' : ''}, not ${show(v)}` };
}

// def: the operation type (OPS[type]); before: its settings now. Returns the settings to change and what was wrong.
export function checkParams(def, params, before = {}) {
  const out = {}, problems = [];
  for (const [k, v] of Object.entries(params || {})) {
    const p = def.params.find(x => x.key === k);
    if (!p) { problems.push(`${def.name} has no setting called “${String(k).slice(0, 40)}”`); continue; }
    const r = checkValue(p, v);
    if (r.problem) problems.push(r.problem); else out[k] = r.value;
  }
  // settings that only work together: a number of tabs says nothing while tabs are off, or while picked spots decide it
  const now = k => (k in out ? out[k] : before[k]), has = k => def.params.some(p => p.key === k);
  if (has('tabCount')) {
    if (out.tabCount !== undefined && out.tabCount < 1) { out.tabs = false; delete out.tabCount; }
    else if (out.tabCount !== undefined) {
      out.tabCount = Math.round(out.tabCount);
      if (!('tabs' in out) && !before.tabs) out.tabs = true;
      if (!out.tabPoints && !same(before.tabCount, out.tabCount) && now('tabMode') === 'picked' && (before.tabPoints || []).length !== out.tabCount) out.tabMode = 'auto (avoids clamps)';
    }
    if (out.tabPoints?.length) { if (!('tabMode' in out)) out.tabMode = 'picked'; if (now('tabMode') === 'picked') out.tabCount = out.tabPoints.length; }
    if (now('tabMode') === 'picked' && !(now('tabPoints') || []).length && ('tabMode' in out || 'tabPoints' in out)) { out.tabMode = 'auto (avoids clamps)'; problems.push('Tabs can only be “picked” with a list of positions (tabPoints); they are placed automatically'); }
  }
  if (has('holeSelect')) {
    if (('minDia' in out || 'maxDia' in out) && !('holeSelect' in out) && now('holeSelect') !== 'diameter range') out.holeSelect = 'diameter range';
    if (out.path?.length && !('holeSelect' in out)) out.holeSelect = 'picked points';
    if (now('holeSelect') === 'picked points' && !(now('path') || []).length && 'holeSelect' in out) { problems.push('“picked points” needs a list of hole centres (path)'); delete out.holeSelect; }
  }
  return { params: out, problems };
}

const FEEDS = { rpm: 'Spindle', feed: 'Feed', plunge: 'Plunge', ramp: 'Ramp feed' };
export function checkFeeds(feeds) {
  const out = {}, problems = [];
  for (const [k, v] of Object.entries(feeds || {})) {
    if (k === 'confidence') continue;
    if (k === 'coolant') { const s = String(v).toLowerCase(); if (['off', 'air', 'mist', 'flood'].includes(s)) out.coolant = s; else problems.push(`Coolant must be off, air, mist or flood, not ${show(v)}`); continue; }
    if (!FEEDS[k]) { problems.push(`There is no feed setting called “${String(k).slice(0, 40)}”`); continue; }
    const n = typeof v === 'string' && v.trim() ? Number(v.replace(/\s*(rpm|mm\/min)\s*$/i, '')) : v;
    if (isNum(n) && n > 0) out[k] = n; else problems.push(`${FEEDS[k]} must be a number above 0, not ${show(v)}`);
  }
  return { feeds: out, problems };
}

// What is different now, in words. a, b: { name, toolId, params, feeds, visible }; tool(id): its name
export function opChanges(def, a, b, tool = id => id) {
  const out = [];
  if (a.name !== b.name) out.push(`name “${b.name}”`);
  if (a.toolId !== b.toolId) out.push(`tool ${tool(a.toolId)} → ${tool(b.toolId)}`);
  for (const p of def.params) {
    const [x, y] = [a, b].map(o => o.params?.[p.key] === undefined ? p.def : o.params[p.key]); // (a setting that was never touched has its default)
    if (!same(x, y)) out.push(p.type === 'points' || p.type === 'text' ? `${p.label.replace(/ \(.*\)/, '')} changed` : `${p.label} ${show(x)} → ${show(y)}`);
  }
  for (const k of [...Object.keys(FEEDS), 'coolant']) if (!same(a.feeds?.[k], b.feeds?.[k])) out.push(`${FEEDS[k] || 'Coolant'} ${show(a.feeds?.[k])} → ${show(b.feeds?.[k])}`);
  if ((a.visible !== false) !== (b.visible !== false)) out.push(b.visible === false ? 'switched off' : 'switched on');
  return out;
}

const PLACES = { left: 0, right: 0, front: 1, back: 1, center: 2, centre: 2, middle: 2 };
const STOCK = { side: 'Stock side offset', top: 'Stock top offset', bottom: 'Stock bottom offset' };
// Material and stock. Returns { stock, material, changes, problems }
export function checkSetup(a, { stock, material, materials, origins, part = null }) {
  const next = structuredClone(stock), changes = [], problems = []; let mat = material, coolant;
  if (a.coolant !== undefined) { const c = String(a.coolant).trim().toLowerCase(); if (['off', 'air', 'mist', 'flood', 'machine'].includes(c)) coolant = c; else problems.push(`Coolant must be off, air, mist, flood or machine, not ${show(a.coolant)}`); }
  if (a.material !== undefined) {
    const s = String(a.material).trim().toLowerCase(), hit = materials.find(m => m.toLowerCase() === s) || (l => l.length === 1 ? l[0] : null)(materials.filter(m => s && m.toLowerCase().includes(s)));
    if (!hit) problems.push(`Material must be one of: ${materials.join(', ')}. ${show(a.material)} is not`); else if (hit !== material) { mat = hit; changes.push(`Material ${material} → ${hit}`); }
  }
  const st = a.stock && typeof a.stock === 'object' ? a.stock : {};
  if (st.place !== undefined && Array.isArray(st.fixed) && next.mode !== 'fixed' && st.mode === undefined) st.mode = 'fixed';
  for (const [k, v] of Object.entries(st).sort((x, y) => (x[0] === 'place') - (y[0] === 'place'))) { // (the size first: the place depends on it)
    if (STOCK[k]) { const n = Number(v); if (v !== '' && v !== null && Number.isFinite(n) && (k === 'top' || n >= 0)) { if (n !== next[k]) changes.push(`${STOCK[k]} ${show(next[k])} → ${show(n)}`); next[k] = n; } else problems.push(`${STOCK[k]} must be a number in mm`); }
    else if (k === 'fixed') { if (Array.isArray(v) && v.length === 3 && v.every(n => Number(n) > 0)) { const f = v.map(Number); if (!same(f, next.fixed)) changes.push(`Stock size ${f.join(' × ')} mm`); next.fixed = f; if (st.mode === undefined && next.mode !== 'fixed') { next.mode = 'fixed'; changes.push('Stock is a fixed size box'); } } else problems.push('Stock size (fixed) must be [X, Y, Z] in mm, all above 0'); }
    else if (k === 'place') { // where the part sits in a plate of fixed size: "left", "front-left", "center", or { left: mm, front: mm }
      const free = part ? [next.fixed[0] - part[0], next.fixed[1] - part[1]] : null, at = [next.at?.[0] ?? null, next.at?.[1] ?? null], gap = Number(st.gap) > 0 ? Number(st.gap) : 5;
      const words = typeof v === 'string' ? v.toLowerCase().split(/[\s,-]+/).filter(Boolean) : null, edges = words ? null : v && typeof v === 'object' ? Object.entries(v) : [];
      if ((st.mode || next.mode) !== 'fixed' || !free) problems.push('The part can only be placed in stock of a fixed size (mode "fixed")');
      else if (words ? !words.length || words.some(w => !(w in PLACES)) : !edges.length || edges.some(([e, n]) => !(PLACES[e] < 2) || !Number.isFinite(Number(n)))) problems.push('place must be left, right, front, back or center (or two of them, like "front-left"), or distances like { "left": 10, "front": 5 }');
      else {
        const put = (e, g) => { const i = PLACES[e]; if (i === 2) return; const m = Math.max(0, Math.min(g, free[i])); at[i] = e === 'left' || e === 'front' ? m : free[i] - m; };
        if (words) { if (words.some(w => PLACES[w] === 2)) at[0] = at[1] = null; for (const w of words) put(w, Math.min(gap, free[PLACES[w]] / 2)); } else for (const [e, n] of edges) put(e, Number(n));
        next.at = at.some(x => x !== null) ? at : null; changes.push(`Part is at ${words ? words.join('-') : edges.map(([e, n]) => `${n} mm from the ${e} edge`).join(', ')} of the stock`);
      }
    } else if (k === 'gap') { if (!st.place) problems.push('gap only goes together with place'); }
    else if (k === 'mode') { if (['offset', 'fixed'].includes(v)) { if (v !== next.mode) changes.push(v === 'fixed' ? 'Stock is a fixed size box' : 'Stock is a box around the part'); next.mode = v; } else problems.push('Stock mode must be offset or fixed'); }
    else if (k === 'wcs') { if (origins.includes(v)) { if (v !== next.wcs) changes.push(`Work origin ${next.wcs} → ${v}`); next.wcs = v; } else problems.push(`Work origin (wcs) must be one of: ${origins.join(', ')}`); }
    else if (k === 'wcsOn') { if (['stock', 'part'].includes(v)) { if (v !== (next.wcsOn || 'stock')) changes.push(`Work origin is on the ${v}`); next.wcsOn = v; } else problems.push('wcsOn must be stock or part'); }
    else problems.push(`Stock has no setting called “${String(k).slice(0, 40)}”`);
  }
  return { stock: next, material: mat, changes, problems, ...(coolant ? { coolant } : {}) };
}

// Is this message asking for something to be changed (not just a question)? Only used to notice an answer that changed nothing.
export const looksLikeChange = t => wantsNewTool(t) || (/\b(change|set|make|use|only|add|remove|delete|move|reorder|increase|decrease|lower|raise|reduce|slower|faster|switch|turn (on|off)|rename|replace|swap|combine|merge|tune|fix|update|put|skip|disable|enable)\b/i.test(t) && !/^\s*(what|why|how|when|which|who|where|is|are|does|do|did|explain)\b[^.!]*\?\s*$/i.test(t));

// What to tell the AI for its second try
export const secondTry = (changes, missed) => `YOUR LAST ANSWER WAS APPLIED AND CHECKED BY THE APP.
What really changed: ${changes.length ? changes.join('; ') : 'nothing'}
What did NOT work:
${missed.map(m => '- ' + m).join('\n')}
CURRENT SETUP above is the job as it is now. Return only the actions still needed to do everything the user asked, with the problems corrected. If something can't be done, return no action for it and say so plainly in "reply".`;
