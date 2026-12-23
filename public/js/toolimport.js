// Adding cutters: reading them out of what the AI found on a shop page, and the rule for when the AI may add one itself.
// No DOM or app state, so Node can test it.

// Did the user ask for a new cutter in this text? ("add a 3 mm ball end mill to my tools" yes; "add a drill operation" no)
export function wantsNewTool(text) {
  const t = String(text || '');
  if (/\b(don'?t|do not|never|without|no)\b[^.!?\n]{0,25}\b(add|adding|new|make|making|invent\w*|create|creating)\b/i.test(t)) return false;
  return /\b(add|create|insert|suggest|recommend)\b[^.!?\n]{0,60}\b(tools?|cutters?|(?:router |engraving |v-?)?bits?|end ?mills?)\b(?!\s*-?(path|change|library is))/i.test(t);
}

export const TOOL_FIELDS = ['diameter', 'flutes', 'fluteLength', 'shankDiameter', 'stickout', 'cornerRadius', 'angle', 'pitch'];
const LIMITS = { diameter: [0.05, 100], flutes: [1, 12], fluteLength: [0.1, 200], shankDiameter: [0.5, 50], stickout: [1, 300], cornerRadius: [0, 50], angle: [5, 180], pitch: [0.1, 10] };
const number = (v, k) => { const n = typeof v === 'boolean' || v === null || v === undefined || v === '' ? NaN : Number(v), [lo, hi] = LIMITS[k]; return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 1e4) / 1e4 : null; };
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

// Fields a type can't do without, and a careful estimate when the page doesn't say
function estimate(k, t) {
  const D = t.diameter || 6;
  if (k === 'flutes') return 2;
  if (k === 'fluteLength') { // on the short side: it limits how deep one pass may go
    const cone = ['vbit', 'chamfer', 'spot'].includes(t.type) ? D / 2 / Math.tan((t.angle || 60) * Math.PI / 360) : null;
    return t.diameter ? Math.round((t.type === 'face' ? Math.min(6, D * 0.3) : cone ?? Math.min(25, D * 2.5)) * 10) / 10 : null;
  }
  if (k === 'shankDiameter') return D;
  if (k === 'angle') return { vbit: 60, chamfer: 90, spot: 90, drill: 118 }[t.type] ?? null;
  if (k === 'cornerRadius') return t.type === 'bull' ? Math.round(D * 0.1 * 100) / 100 : null;
  if (k === 'pitch') return null;
  return null;
}
const NEEDS = { angle: ['vbit', 'chamfer', 'spot', 'drill'], cornerRadius: ['bull'], pitch: ['tap', 'thread'] };

// AI answer -> rows for the user to check: { tool, guessed: [fields not on the page], listed, owned, add }
export function toolRows(answer, { types, library = [] }) {
  return (Array.isArray(answer?.tools) ? answer.tools : []).slice(0, 60).filter(t => t && typeof t === 'object').map(raw => {
    const t = { type: types.includes(raw.type) ? raw.type : 'flat', name: text(raw.name, 80), material: /hss/i.test(raw.material) ? 'HSS' : 'carbide' }, guessed = [];
    for (const k of TOOL_FIELDS) { const v = number(raw[k], k); if (v !== null) t[k] = v; }
    // stickout depends on how it sits in the holder: a page can't know it
    delete t.stickout;
    if (!t.diameter) guessed.push('diameter');
    for (const k of TOOL_FIELDS) {
      if (k === 'diameter' || k === 'stickout' || k in t || (NEEDS[k] && !NEEDS[k].includes(t.type))) continue;
      const v = estimate(k, t); guessed.push(k); if (v !== null) t[k] = v;
    }
    for (const k of Object.keys(NEEDS)) if (!NEEDS[k].includes(t.type)) delete t[k];
    if (!t.name) t.name = `${t.diameter || '?'} mm ${t.type}`;
    return { tool: t, guessed, listed: text(raw.listed, 100), owned: library.some(x => sameCutter(x, t)), add: true };
  }).map(r => ({ ...r, add: !r.owned }));
}
export function sameCutter(a, b) {
  const near = (k, tol) => Math.abs((Number(a[k]) || 0) - (Number(b[k]) || 0)) <= tol;
  return a.type === b.type && near('diameter', 0.01) && near('cornerRadius', 0.01) && near('angle', 0.5) && near('flutes', 0) && near('fluteLength', 0.6);
}

// Rows the user confirmed -> library tools with the next free numbers. Throws if one can't be used.
export function toolsToAdd(rows, library, newId) {
  let next = Math.max(0, ...library.map(t => Number(t.number) || 0));
  return rows.map(r => {
    const t = { ...r };
    for (const k of TOOL_FIELDS) { const v = number(t[k], k); if (v === null) delete t[k]; else t[k] = v; }
    const name = text(t.name, 80) || 'New tool';
    if (!t.diameter) throw new Error(`“${name}” needs a diameter.`);
    for (const k of Object.keys(NEEDS)) if (NEEDS[k].includes(t.type) && !t[k]) throw new Error(`“${name}” needs a ${{ angle: 'tip angle', cornerRadius: 'corner radius', pitch: 'pitch' }[k]}.`);
    if (t.type === 'bull' && t.cornerRadius > t.diameter / 2) throw new Error(`“${name}”: the corner radius can’t be more than half the diameter.`);
    return { flutes: 2, fluteLength: estimate('fluteLength', t), shankDiameter: t.diameter, material: 'carbide', ...t, name, id: newId(), number: ++next };
  });
}
