// Remembers how the user likes things: what they change in plans, what they write in the notes box, and which of the three
// plans they pick. Kept on this computer. It is a hint for planning: machine limits and what the user asks now always win.
// No DOM or app state, so Node can test it.

export const freshLearn = () => ({ edits: {}, picks: {}, rules: [], notes: [], removed: {} });
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const norm = s => text(s, 300).toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, ' ').trim();

// Settings that say something about taste. Heights, picked points and sizes belong to one part, so they are never learned.
export const HABITS = { stepover: 'stepover', stepdown: 'stepdown', radialLeave: 'stock left on walls', axialLeave: 'stock left on floors', direction: 'cutting direction', rampAngle: 'ramp angle', springPasses: 'spring passes', finishPasses: 'finishing passes', finishPass: 'finishing wall pass', wallFinish: 'how 2D contours finish the wall', tabs: 'holding tabs', tabCount: 'number of tabs', tabHeight: 'tab height', tabWidth: 'tab width', cornerRelief: 'corner relief', onionSkin: 'onion skin', cycle: 'drilling cycle', zigzag: 'both-ways passes', stepUps: 'step-up passes', shallowMode: 'shallow pattern', pitch: 'helix pitch' };
const same = (a, b) => String(a ?? '') === String(b ?? '') || (a !== '' && b !== '' && a != null && b != null && Math.abs(Number(a) - Number(b)) < 1e-6);

// What the user changed in one planned operation. planned / now: { type, params, toolId, tool }
export function editsOf(planned, now) {
  const out = [];
  for (const k of Object.keys(HABITS)) {
    if (!(k in (planned.params || {})) && !(k in (now.params || {}))) continue;
    const a = planned.params?.[k], b = now.params?.[k];
    if (!same(a, b) && b !== undefined) out.push({ key: k, from: a, to: b });
  }
  return out;
}
export function learnEdits(L, op, edits, { material, tool }) {
  for (const e of edits) {
    const D = Number(tool?.diameter) || 0, id = [op.type, e.key, material, D ? `${D}${tool.type}` : ''].join('|'), old = L.edits[id];
    if (typeof e.to === 'object') continue;
    // the same change again makes it a habit; a different one starts over
    L.edits[id] = old && same(old.to, e.to) ? { ...old, n: old.n + 1 } : { type: op.type, key: e.key, material, D, from: e.from ?? 'auto', to: e.to, n: 1 };
  }
  trim(L.edits, 80);
}
export function learnRemoved(L, type) { L.removed[type] = (L.removed[type] || 0) + 1; }
const trim = (o, max) => { const k = Object.keys(o); for (const x of k.slice(0, Math.max(0, k.length - max))) delete o[x]; };

export function learnPick(L, name, original = false) { const k = original ? 'Kept the original' : text(name, 40); if (k) L.picks[k] = (L.picks[k] || 0) + 1; }
// The notes box: the words themselves (they may be about one part), and the lasting wishes the AI found in them
export function learnNote(L, note) {
  const t = text(note, 300); if (!t) return;
  const old = L.notes.find(x => norm(x.text) === norm(t));
  if (old) { old.n++; L.notes = [...L.notes.filter(x => x !== old), old]; } else L.notes.push({ text: t, n: 1 });
  L.notes = L.notes.slice(-12);
}
export function learnRules(L, rules) {
  for (const r of (Array.isArray(rules) ? rules : []).slice(0, 3)) {
    const t = text(typeof r === 'string' ? r : '', 160); if (t.length < 6) continue;
    const old = L.rules.find(x => norm(x.text) === norm(t)); if (old) old.n++; else L.rules.push({ text: t, n: 1 });
  }
  L.rules = L.rules.slice(-30);
}

const show = v => v === true || v === 'true' ? 'on' : v === false || v === 'false' ? 'off' : v === '' || v == null ? 'auto' : String(v);
const editText = (e, names) => `${names[e.type] || e.type}: ${HABITS[e.key] || e.key} ${show(e.to)} instead of ${show(e.from)}${e.D ? ` (Ø${e.D} mm cutter` : ' ('}${e.D ? ', ' : ''}${e.material})`;
// Everything learned, for the list in Settings: { id, kind, text, n }
export function learned(L, names = {}) {
  return [
    ...L.rules.map((r, i) => ({ id: `rules.${i}`, kind: 'From your notes', text: r.text, n: r.n })),
    ...Object.entries(L.edits).map(([k, e]) => ({ id: `edits.${k}`, kind: 'You changed', text: editText(e, names), n: e.n })),
    ...Object.entries(L.removed).map(([k, n]) => ({ id: `removed.${k}`, kind: 'You removed', text: `${names[k] || k} operations`, n })),
    ...Object.entries(L.picks).map(([k, n]) => ({ id: `picks.${k}`, kind: 'You picked', text: k, n })),
    ...L.notes.map((r, i) => ({ id: `notes.${i}`, kind: 'You wrote', text: r.text, n: r.n })),
  ];
}
export function forget(L, id) {
  const i = id.indexOf('.'), kind = id.slice(0, i), key = id.slice(i + 1);
  if (Array.isArray(L[kind])) L[kind].splice(Number(key), 1); else if (L[kind]) delete L[kind][key];
}
export const favourite = L => { const p = Object.entries(L.picks).filter(([k]) => k !== 'Kept the original').sort((a, b) => b[1] - a[1]); return p.length && p[0][1] >= 2 && (!p[1] || p[0][1] > p[1][1]) ? p[0][0] : null; };

// For the AI: what is known, strongest first, with how sure it is
export function forPrompt(L, material, names = {}) {
  const lines = [];
  for (const r of [...L.rules].sort((a, b) => b.n - a.n).slice(0, 12)) lines.push(`- Said: ${r.text}${r.n > 1 ? ` (${r.n} times)` : ''}`);
  for (const e of Object.values(L.edits).filter(e => e.material === material || e.n >= 3).sort((a, b) => b.n - a.n).slice(0, 14)) lines.push(`- Changed ${e.n > 1 ? `${e.n} times` : 'once'}: ${editText(e, names)}`);
  for (const [k, n] of Object.entries(L.removed).filter(([, n]) => n >= 2)) lines.push(`- Removed ${names[k] || k} operations ${n} times`);
  const fav = favourite(L); if (fav) lines.push(`- When comparing plans, usually picks "${fav}"`);
  const old = L.notes.slice(-6).map(x => `"${x.text}"${x.n > 1 ? ` (${x.n} times)` : ''}`);
  if (old.length) lines.push(`- Notes on earlier jobs (some may be about those parts only): ${old.join('; ')}`);
  return lines.join('\n');
}
// For the planner without AI: changes made at least twice, on the same cutter and material
export function habitsFor(L, type, tool, material) {
  const out = {};
  for (const e of Object.values(L.edits)) if (e.n >= 2 && e.type === type && e.material === material && Math.abs(e.D - (Number(tool?.diameter) || 0)) < 0.01) out[e.key] = e.to;
  return out;
}
// Saved data back into shape (it lives in the browser's storage and in exported files)
export function cleanLearn(o) {
  const L = freshLearn(), n = v => Math.min(999, Math.max(1, Math.round(Number(v)) || 1)); if (!o || typeof o !== 'object') return L;
  for (const [k, e] of Object.entries(o.edits || {}).slice(-80)) if (e && Object.hasOwn(HABITS, e.key) && typeof e.to !== 'object') L.edits[text(k, 120)] = { type: text(e.type, 30), key: e.key, material: text(e.material, 60), D: Number(e.D) || 0, from: typeof e.from === 'object' ? 'auto' : e.from, to: typeof e.to === 'string' ? text(e.to, 60) : e.to, n: n(e.n) };
  for (const kind of ['picks', 'removed']) for (const [k, v] of Object.entries(o[kind] || {}).slice(0, 40)) L[kind][text(k, 40)] = n(v);
  for (const kind of ['rules', 'notes']) if (Array.isArray(o[kind])) L[kind] = o[kind].slice(-30).map(r => ({ text: text(r?.text, 300), n: n(r?.n) })).filter(r => r.text);
  return L;
}
