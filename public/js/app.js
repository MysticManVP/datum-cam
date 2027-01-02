import * as THREE from 'three';
import { Viewer } from './viewer.js';
import { loadModelFile, flatten, prepareGeometry, geometryStats, ACCEPT, UNIT_SCALE } from './loaders.js';
import { OPS, GROUPS, opDefaults, HELP } from './ops.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { moveTool, renumber, DEFAULT_TOOLS, TOOL_TYPES, MATERIALS, RIGIDITY, calcFeeds, clampFeeds, toolLabel, holderGeom, canReplace, DEFAULT_HOLDER } from './tools.js';
import { POSTS, postProcess, estimateTime, bounds as moveBounds } from './post.js';
import { StockView, SimClient, COMPARE_LEGEND } from './sim.js';
import { Timeline } from './cam/stockcore.js';
import { requireComplete, inspectMotion, travelCheck } from './checks.js';
import { threadForHole } from './cam/threads.js';
import { cleanRules, COOLANTS, cleanMachinePrefs, cleanProject, cleanTool, cleanTools, cleanName, cleanFeeds, isRawCode, countRawCode } from './sanitize.js';
import { compareInstruction, PLAN_NAMES, validTrial, metrics, repairTarget, validateRepair, revision, chooseTrial, brief } from './strategylab.js';
import { scoreOf, leftoverIssues, allowedActions, checkPlan } from './planfix.js';
import { ProjectPanel, cleanIndex, isOpen, drawThumb } from './projectpanel.js';
import { LoadGraph, loadSeries } from './loadgraph.js';
import { checkParams, checkFeeds, checkSetup, opChanges, looksLikeChange, secondTry } from './aiedits.js';
import { wantsNewTool, toolRows, toolsToAdd, TOOL_FIELDS } from './toolimport.js';
import { checkPart, shopping, VERDICTS, holeTool } from './partcheck.js';
import { autoPlan, suggestTools } from './autoplan.js';
import { SIDES } from './cam/sides.js';
import { tidyPlan, isWide, cutsOutside } from './plantidy.js';
import { parseLen, stockAround, turnStock, snapBox, marginsOf, freeRoom, anchorAt, anchorOf, placeFixture, PRESETS } from './setupgeo.js';
import { SetupEditor } from './setupedit.js';
import { loadNote } from './cam/load.js';
import * as learn from './learn.js';
import { initCliPrompt, updateCliPrompt } from './cliprompt.js';
import { aiStatus, askAI, streamAI, machinePrompt, machineDescribePrompt, machinePhotoPrompt, machineWizardPrompt, planPrompt, planFixPrompt, chatPrompt, fixPrompt, toolPagePrompt, readToolPage } from './ai.js';
import { icon } from './icons.js';
import * as store from './store.js';
import * as nc from './ncsender.js';
import { smartOrder, findThinWalls, toolChanges, wantsSpotLast } from './order.js';
import { restartEntries } from './restart.js';
import { between, carryKey } from './cam/carryover.js';
import { cleanPins, parsePins, pinsText, checkPins } from './pins.js';
import { initUpdater } from './updater.js';
import { buildMachine, normalizeSpec, specFromNumbers, envelopeOf, gantryClearanceIssue } from './machinemodel.js';
import { buildCadRig, machineNumbers, setTravel, spindleShape, validCadConfig } from './machinecad.js';
import { openWizard, isWizardFile } from './machinewizard.js';
import * as postMod from './post.js';
import { VISES, defaultVise, cleanVise, viseBoxes, viseParts, viseLift, checkVise, viseText } from './vise.js';
import { missingTools, bestBuy } from './toolhelp.js';
import { setupSheetHtml, sheetLength } from './setupsheet.js';
import { ViewCube } from './viewcube.js';
import { perTool, operationFiles, runSheet, slug, toolSlug } from './fileset.js';
import { TEMPLATE_FORMAT, findMatchingTool, resetPartParams, makeTemplate, validateTemplate } from './templates.js';
import { sliceAbove, offsetRegion, outersOnly, toMM, SCALE as SLICE_SCALE } from './cam/slice.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9);
const fmtTime = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`; };
let movePartOn = false;   // Setup → Position on machine: dragging the part on the bed
const num = v => (v === '' || v == null || Number.isNaN(Number(v))) ? null : Number(v);

// icon placeholders in static HTML
document.querySelectorAll('button').forEach(b => { b.innerHTML = b.innerHTML.replace(/__(\w+)__/g, (_, n) => icon(n)); });

// ------------------------------------------------------------------ state
const DEFAULT_LIMITS = { maxFeedXY: 5000, maxFeedZ: 1500, rapid: 5000, minRPM: 8000, maxRPM: 24000, maxDOC: 3, maxDOCxD: 1, maxWOC: 6, maxSlotDepth: 1.5, maxSlotDepthxD: 0.5, maxToolDiameter: 12.7, controller: 'grbl' };
const state = {
  provider: 'claude',
  machine: { name: 'Generic CNC router', units: 'mm', upAxis: 'Z', envelope: { min: [0, 0, 0], max: [800, 800, 100] }, tableZ: 0, placement: [50, 50], showModel: true, limits: { ...DEFAULT_LIMITS }, ai: null, modelName: null, simpleModel: null, modelSource: 'simple',
    coolant: 'off', tabs: { width: 6, height: 2 }, rigidity: 'hobby', accel: { x: 500, y: 500, z: 200 }, junction: 0.01, timeFactor: 1 },
  settings: { smartOrder: true, trimAir: true, safeMode: false, autoFix: true, deburr: false, fixtureClearance: 3, toolChange: 'pause', probe: { x: 0, y: 0, plate: 15, feed: 100, depth: 30 }, sensor: { by: 'grblhal', check: true }, homed: true, topGap: 3, controller: {}, ncsender: { enabled: false, host: 'localhost', port: 8090 } },
  cutLog: {},
  learn: learn.freshLearn(),
  fixtures: [],
  rules: { tools: null, spotLast: false, keepOrder: false },
  part: null,
  stock: { mode: 'offset', side: 2, top: 1, bottom: 0, fixed: [100, 100, 25], wcs: 'top-front-left' },
  material: 'Aluminum 6061',
  tools: structuredClone(DEFAULT_TOOLS),
  ops: [],
  selected: 'setup',
  chat: [],
  post: { post: 'grbl', units: 'mm', programNumber: 1001, arcs: true },
  summary: null,
  view: { machine: true, part: true, stock: true, paths: true },
  models: { claude: '', codex: '', gemini: '' },
  theme: 'auto',
};
let setupEdit = null;    // dragging the part and clamps (setupedit.js); made below, once the viewer is there
let machineRaw = null;   // THREE.Object3D as imported
let machineStats = null; // bbox stats in display frame
let machineCad = null;   // shapes and part tree of a machine added with the wizard (machinecad.js)
let wizard = null;       // the open Add Machine wizard

const viewer = new Viewer($('#viewport'));
new ViewCube(viewer, $('#cubeSpot'));
const markers = new THREE.Group(); viewer.setupGroup.add(markers);
queueMicrotask(() => { setupEdit = new SetupEditor({
  viewer, stock: () => state.stock, bounds: () => state.part?.bounds || null, fixtures: () => state.fixtures || (state.fixtures = []), gap: () => Number(state.settings.edgeGap ?? 5),
  canEdit: () => !!state.part && state.selected === 'setup' && !sim && !state.picking && !movePartOn && $('#modalBack').classList.contains('hidden') && !document.querySelector('.aitask'),
  cutter: () => cutterNow(), clearance: () => Number(state.settings.fixtureClearance) || 3,
  select: () => renderProps(), live: () => { refreshScene(); liveSetup(); },
  done: what => { if (what === 'part') setupChanged(true); else if (what === 'nudge') fixturesChanged(false); else fixturesChanged(true); },
  add: f => state.fixtures.push({ kind: 'keep-out', name: newName('keep-out'), ...f, h: 0 }),
}); });

// ------------------------------------------------------------------ worker pool
// Several toolpath workers run in parallel; worker 0 also keeps the "remaining stock" map.
const POOL_SIZE = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
let stockLog = null; // what is in the remaining-stock map on worker 0 right now: { key, cuts: [{ moves, tool }] }, see prepareStock
const pool = []; let reqId = 0; const pending = new Map();
function makeWorker(i) {
  const w = new Worker('/js/cam/worker.js', { type: 'module' });
  w.onmessage = e => { const p = pending.get(e.data.id); if (!p) return; pending.delete(e.data.id); pool[i].busy--; e.data.ok ? p.resolve(e.data) : p.reject(new Error(e.data.error)); };
  pool[i] = { w, version: -1, busy: 0 }; if (!i) stockLog = null;
}
for (let i = 0; i < POOL_SIZE; i++) makeWorker(i);
// Stop whatever toolpaths are being computed right now (used by Cancel).
function cancelWork() {
  for (const p of pool) p.w.terminate();
  for (const p of pending.values()) p.reject(Object.assign(new Error('Cancelled'), { cancelled: true }));
  pending.clear();
  for (let i = 0; i < POOL_SIZE; i++) makeWorker(i);
}
const workOn = (wi, cmd, data, transfer) => new Promise((resolve, reject) => {
  const id = ++reqId; pending.set(id, { resolve, reject }); pool[wi].busy++;
  pool[wi].w.postMessage({ id, cmd, ...data }, transfer || []);
});
const work = (cmd, data, transfer) => workOn(0, cmd, data, transfer);
const pickWorker = () => { let b = 0; pool.forEach((p, i) => { if (p.busy < pool[b].busy) b = i; }); return b; };
let modelVersion = 0;
async function ensureModel(wi) {
  if (!state.part) throw new Error('Import a part first');
  if (pool[wi].version === modelVersion) return;
  const tris = new Float32Array(state.part.geometry.attributes.position.array);
  // CAD files say which face each triangle belongs to: exact holes and corners
  const f = state.part.geometry.attributes.faceId?.array, faceId = f ? Float32Array.from({ length: f.length / 3 }, (_, i) => f[i * 3]) : null;
  await workOn(wi, 'setModel', { tris, bounds: state.part.bounds, faceId }, [tris.buffer]);
  pool[wi].version = modelVersion;
}
const ensureWorkerModel = () => ensureModel(0);

// ------------------------------------------------------------------ helpers
function toast(msg, kind = '') {
  const t = document.createElement('div'); t.className = `toast ${kind}`; t.textContent = msg;
  $('#toasts').appendChild(t); setTimeout(() => t.remove(), kind === 'err' ? 9000 : 4500);
}
function status(msg) { $('#status').textContent = msg; }
let busyTimer = null;
function busy(text) {
  const el = $('#busy');
  clearInterval(busyTimer);
  if (!text) { el.classList.add('hidden'); return; }
  const t0 = Date.now();
  el.classList.remove('hidden');
  const upd = () => { $('#busyText').textContent = `${text}  ${Math.round((Date.now() - t0) / 1000)}s`; };
  upd(); busyTimer = setInterval(upd, 1000);
}
const AI_NAMES = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini' };
const CLI_NAMES = { claude: 'Claude Code CLI', codex: 'Codex CLI', gemini: 'Antigravity CLI' };
const MODEL_EXAMPLES = { claude: 'claude-opus-5-6', codex: 'gpt-6.2-sol', gemini: 'gemini-3-pro' };
const providerName = () => `${AI_NAMES[state.provider] || 'Claude'} (${CLI_NAMES[state.provider] || 'Claude Code CLI'})`;
const toolById = id => state.tools.find(t => t.id === id);
const opById = id => state.ops.find(o => o.id === id);

function stockBox() {
  if (!state.part) return null;
  return stockAround(state.part.bounds, state.stock);
}
// The corner or centre can be one of the stock or of the finished part. Up and down, "stock" is the top of the block as it
// came, and "part" is the top of what is over the part now: that is what can be touched off on. They differ once an earlier setup
// has faced it. The table is the same for both.
function wcsPoint() {
  const box = stockBox(), b = state.part?.bounds; if (!box) return [0, 0, 0];
  const s = state.stock.wcsOn === 'part' && b ? { ...box, xmin: b.xmin, xmax: b.xmax, ymin: b.ymin, ymax: b.ymax, zmax: topNow() ?? box.zmax } : box;
  switch (state.stock.wcs) {
    case 'top-center': return [(s.xmin + s.xmax) / 2, (s.ymin + s.ymax) / 2, s.zmax];
    case 'top-front-right': return [s.xmax, s.ymin, s.zmax];
    case 'top-back-left': return [s.xmin, s.ymax, s.zmax];
    case 'top-back-right': return [s.xmax, s.ymax, s.zmax];
    case 'bottom-center': return [(s.xmin + s.xmax) / 2, (s.ymin + s.ymax) / 2, s.zmin];
    case 'bottom-front-left': return [s.xmin, s.ymin, s.zmin];
    case 'part origin': return [0, 0, 0];
    default: return [s.xmin, s.ymin, s.zmax];
  }
}
// The top of the material over the part after the setups before this one; null in the first setup, or while it is not known
function topNow() {
  const left = setupIndex() > 0 && state.part ? leftNow() : null;
  return left ? Math.min(stockBox().zmax, state.part.bounds.zmax + left.top) : null;
}
const zeroOnTop = () => state.stock.wcs !== 'part origin' && !/^bottom/.test(state.stock.wcs);
// How far the block's own top is above the material there is now, when that is where Z zero is (0: no difference)
function zeroAbove() {
  const top = zeroOnTop() && !onPart() ? topNow() : null, d = top === null ? 0 : stockBox().zmax - top;
  return d > 0.05 ? d : 0;
}
// What has to be known before a program is written: what the earlier setups really leave
async function readyZero() {
  if (setupIndex() < 1 || !state.part) return;
  await ensureEarlier(); await findLeft();
}
// No "looks good" next to something that is wrong
const noPraise = list => list.some(i => i[0] === 'bad') ? list.filter(i => i[0] !== 'ok') : list;
// Reasons not to trust Z zero in this setup, for the check before a program is saved
function zeroIssues() {
  if (setupIndex() < 1 || !state.part || !zeroOnTop()) return [];
  const d = zeroAbove(), c = carried();
  if (d) return [['bad', `Z zero is the original top of the block, but earlier setups cut ${posFmt(d)} mm off it. If you set Z zero on the material as it is now, the tool goes ${posFmt(d)} mm too deep and crashes. Set “Work origin is on” to Part.`]];
  if (onPart() && ((c.setups.length && !leftNow()) || c.missing)) return [['bad', 'Can’t tell how high the material is now, because some operations of the earlier setups have no toolpath. Z zero may be wrong. Generate them first.']];
  if (c.missing) return [['warn', 'Some operations of the earlier setups have no toolpath, so Datum CAM can’t tell whether they lowered the top. Z zero is the original top of the block: if it is gone, generate those operations first.']];
  return [];
}
// Stock position on the bed (mm from the front-left corner of travel). Per project; centred when never set.
function placementOf() {
  if (!Array.isArray(state.placement)) {
    const s = stockBox(), e = state.machine.envelope;
    if (!s) return [0, 0]; // no part yet: don't lock in a position, centre it once the part is loaded
    state.placement = [Math.max(0, ((e.max[0] - e.min[0]) - (s.xmax - s.xmin)) / 2), Math.max(0, ((e.max[1] - e.min[1]) - (s.ymax - s.ymin)) / 2)];
  }
  return state.placement;
}
function machineOffset() {
  const s = stockBox() || { xmin: 0, ymin: 0, zmin: 0 };
  const e = state.machine.envelope, p = placementOf();
  return new THREE.Vector3(s.xmin - (e.min[0] + +p[0]), s.ymin - (e.min[1] + +p[1]), s.zmin - viseLift(activeSetup()?.vise) - +state.machine.tableZ); // (a vise lifts the stock off the table)
}

// Highest tool-tip Z the machine can reach, in part coordinates.
const travelTop = () => state.machine.envelope.max[2] + machineOffset().z;
// Safe height for moves between operations and at the end of a program: above the stock and clamps, inside the travel.
function programSafeZ() {
  const sb = stockBox(); if (!sb) return 10;
  const top = Math.max(sb.zmax, ...fixtureBoxes().map(f => f.ztop));
  return Math.max(top + 1, Math.min(top + 10, travelTop()));
}
// Machine-travel check of everything generated in this setup (null when nothing is).
function travelStatus() {
  const done = state.ops.filter(o => o.status === 'ok' && o.stats && !toolless(o)), sb = stockBox();
  if (!done.length || !sb) return null;
  const off = machineOffset();
  return travelCheck(done.map(o => ({ name: o.name, min: o.stats.bounds.min, max: o.stats.bounds.max })), [off.x, off.y, off.z], state.machine.envelope, sb.zmin);
}

// ------------------------------------------------------------------ persistence + projects
// Global (shared by every project): machine, tools, AI choice, post, view, theme.
// Per project: part, stock, material, operations, chat. Each project keeps its part file in IndexedDB.
const GLOBAL_KEYS = ['provider', 'machine', 'tools', 'post', 'view', 'models', 'theme', 'settings', 'cutLog', 'learn'];
// Job review / Strategy Lab / undo state (see "job tools" near the end of this file).
const reports = new Map();   // setup id -> result of the last whole-job simulation, trusted only while its stamp matches
const histories = new Map(); // project id -> { past, future, current } saved edits for undo / redo
let planTools = null;        // ids of the cutters picked for the plan being made; null = the whole library
// The cutters this job may use: those of the plan being made, else the ones the user picked for the job, else all (null)
function pickedTools() {
  if (planTools) return planTools;
  const ids = (state.rules?.tools || []).filter(id => state.tools.some(t => t.id === id)); return ids.length ? Object.assign(new Set(ids), { strict: true }) : null;
}
// "use T3" lets the assistant use T3, also when it was not picked
const namedTools = text => { const n = [...String(text).matchAll(/\bT(?:ool)?\s*#?(\d{1,3})\b/gi)].map(m => Number(m[1])); return state.tools.filter(t => n.includes(t.number)).map(t => t.id); };
let planInProgress = false;  // Strategy Lab is swapping in trial operations: nothing is saved meanwhile
let restoringHistory = false;
const NO_RULES = () => ({ tools: null, spotLast: false, keepOrder: false }); // what the user decided for the whole job (cleanRules in sanitize.js)
const PER_PROJECT = ['rules', 'part', 'stock', 'material', 'ops', 'selected', 'chat', 'summary', 'lastPlan', 'fixtures', 'placement', 'setups', 'activeSetup'];
const DEFAULT_STOCK = () => ({ mode: 'offset', side: 2, top: 1, bottom: 0, fixed: [100, 100, 25], wcs: 'top-front-left' });
const projects = { list: [], folders: [], active: null }; // list: every project; the ones with open !== false have a tab
const runtime = new Map();            // live state of projects opened this session → instant switching
const partKey = id => `part:${id}`;
const activeProject = () => projects.list.find(p => p.id === projects.active);
const freshProject = () => ({ rules: NO_RULES(), part: null, stock: DEFAULT_STOCK(), material: state.material || 'Aluminum 6061', ops: [], selected: 'setup', chat: [], summary: null, lastPlan: null, fixtures: [], placement: null, setups: [], activeSetup: null });

const serializeOp = op => ({ id: op.id, type: op.type, name: op.name, toolId: op.toolId, params: op.params, feeds: op.feeds, feedsAuto: op.feedsAuto, coolantOwn: !!op.coolantOwn, visible: op.visible, reason: op.reason });
function serializeProject() {
  snapshotActive();
  return {
    rules: state.rules, stock: state.stock, material: state.material, chat: state.chat.slice(-60), fixtures: state.fixtures, placement: state.placement,
    ops: state.ops.map(serializeOp),
    part: state.part ? { name: state.part.name, units: state.part.units, upAxis: state.part.upAxis, rotation: state.part.rotation } : null,
    // top-level stock/fixtures/placement/ops/part.rotation above always mirror the active setup (older versions read those)
    activeSetup: state.activeSetup,
    setups: state.setups.map(su => ({ id: su.id, name: su.name, workOffset: su.workOffset, flipped: !!su.flipped, rotation: su.rotation, stock: su.stock, fixtures: su.fixtures, placement: su.placement, selected: su.selected, side: su.side || null, coolant: su.coolant || null, program: su.program || '', held: !!su.held, vise: su.vise || null, ops: (su.liveOps || su.ops || []).map(serializeOp) })),
  };
}
function persist() {
  if (planInProgress) return; // Strategy Lab trials are never saved
  const g = {}; for (const k of GLOBAL_KEYS) g[k] = state[k];
  if (state._viewBefore) g.view = { ...state.view, ...state._viewBefore }; // don't save simulation-only visibility
  localStorage.setItem('datum.global', JSON.stringify(g));
  if (projects.active) {
    const data = JSON.stringify(serializeProject()), key = 'datum.project.' + projects.active, was = localStorage.getItem(key), p = activeProject();
    if (p && was !== data && (was || state.part)) { p.at = Date.now(); clearTimeout(panelT); panelT = setTimeout(() => projectPanel?.draw(), 300); }
    localStorage.setItem(key, data);
    recordEdit(projects.active, data);
  }
  // (an empty list means the saved one is still being read at startup: saving it now would lose every project)
  if (projects.list.length) localStorage.setItem('datum.projects', JSON.stringify(projects));
}
let panelT = null, projectPanel = null;
let persistT = null; const persistSoon = () => { clearTimeout(persistT); persistT = setTimeout(persist, 400); };

async function restore() {
  try {
    const old = JSON.parse(localStorage.getItem('aicam.v1') || 'null');   // single-project format from earlier versions
    const g = JSON.parse(localStorage.getItem('datum.global') || 'null') || old;
    if (g && Array.isArray(g.tools)) { g.tools = cleanTools(g.tools, Object.keys(TOOL_TYPES), () => 'T' + uid()); if (!g.tools.length) delete g.tools; }
    if (g?.learn) g.learn = learn.cleanLearn(g.learn);
    if (g) for (const k of GLOBAL_KEYS) if (g[k] !== undefined) state[k] = k === 'machine' ? { ...state.machine, ...g[k], limits: { ...DEFAULT_LIMITS, ...g[k].limits }, accel: { ...state.machine.accel, ...(g[k].accel || {}) }, ...cleanMachinePrefs(g[k]) }
      : (k === 'models' || k === 'settings') ? { ...state[k], ...g[k], ...(k === 'settings' ? { probe: { ...state.settings.probe, ...(g[k].probe || {}) }, sensor: { ...state.settings.sensor, ...(g[k].sensor || {}) }, ncsender: { ...state.settings.ncsender, ...(g[k].ncsender || {}) } } : {}) } : g[k];
    if (state.machine.cad) machineCad = await store.get('machineCad') || null;
    const mf = useCadModel() ? null : await store.get('machineFile');
    if (mf) await loadMachineFile(new File([mf.blob], mf.name), { keepSettings: true, silent: true });
    else if (useSimpleModel() || useCadModel()) buildMachineObject();
    let p = JSON.parse(localStorage.getItem('datum.projects') || 'null');
    if (!p || !p.list?.length) {
      const id = uid();
      p = { list: [{ id, name: old?.projectName && old.projectName !== 'Untitled setup' ? old.projectName : 'Project 1' }], active: id };
      const pf = await store.get('partFile');
      if (old || pf) {
        localStorage.setItem('datum.project.' + id, JSON.stringify({ stock: old?.stock, material: old?.material, ops: old?.ops || [], chat: [], part: pf ? { name: pf.name, units: pf.units, upAxis: pf.upAxis, rotation: pf.rotation } : null }));
        if (pf) await store.put(partKey(id), { name: pf.name, blob: pf.blob });
      }
    }
    Object.assign(projects, cleanIndex(p)); p = { ...projects, active: p.active };
    projects.active = null;
    await switchProject(p.list.some(x => x.id === p.active) ? p.active : p.list[0].id);
  } catch (e) { console.warn('restore failed', e); if (!projects.list.length) await newProject(); }
}

async function switchProject(id) {
  if (id === projects.active) return;
  learnFromEdits();
  stopSim(); stopPick(); closeMenus(); if (movePartOn) setMovePart(false); setupEdit?.reset();
  if (projects.active && projects.list.some(p => p.id === projects.active)) {
    persist();
    const snap = {}; for (const k of PER_PROJECT) snap[k] = state[k];
    runtime.set(projects.active, snap);
  }
  for (const op of state.ops) viewer.removeToolpath(op.id);
  projects.active = id; delete activeProject()?.open; // (it has a tab now)
  const rt = runtime.get(id);
  let regenerate = false;
  if (rt) {
    Object.assign(state, rt);
    viewer.setPart(state.part?.geometry || null);
    modelVersion++;
    for (const op of state.ops) if (op.moves) viewer.setToolpath(op.id, op.moves, { visible: op.visible !== false });
  } else {
    Object.assign(state, freshProject());
    viewer.setPart(null);
    const saved = cleanProject(JSON.parse(localStorage.getItem('datum.project.' + id) || 'null'),
      { ops: OPS, newId: uid, defaultStock: DEFAULT_STOCK(), origins: Object.keys(ZERO_SPOTS) });
    if (saved) {
      state.stock = { ...DEFAULT_STOCK(), ...(saved.stock || {}) };
      if (saved.material) state.material = saved.material;
      state.rules = cleanRules(saved.rules);
      state.chat = saved.chat || [];
      state.fixtures = saved.fixtures || [];
      state.placement = Array.isArray(saved.placement) ? saved.placement : (Array.isArray(state.machine.placement) ? [...state.machine.placement] : null); // older projects: the old global stock position
      state.ops = (saved.ops || []).map(op => ({ ...op, moves: null, status: 'pending', warnings: [] }));
      if (Array.isArray(saved.setups) && saved.setups.length) {
        state.setups = saved.setups.map(su => ({ ...su, ops: su.ops || [], liveOps: null }));
        const act = state.setups.find(su => su.id === saved.activeSetup) || state.setups[0];
        state.activeSetup = act.id;
        state.stock = { ...DEFAULT_STOCK(), ...(act.stock || {}) }; act.stock = state.stock;
        state.fixtures = act.fixtures || []; state.placement = Array.isArray(act.placement) ? act.placement : state.placement;
        state.ops = act.ops.map(op => ({ ...op, moves: null, status: 'pending', warnings: [] })); act.liveOps = state.ops;
        if (saved.part) saved.part = { ...saved.part, rotation: act.rotation || saved.part.rotation };
        state.selected = 'setup';
      }
      if (saved.part) {
        const pf = await store.get(partKey(id));
        if (pf) { await loadPartFile(new File([pf.blob], pf.name), { ...saved.part, silent: true }); regenerate = true; }
      }
    }
  }
  initSetups();
  renderProjectTabs(); renderChatLog();
  refreshScene(); select(opById(state.selected) ? state.selected : 'setup');
  viewer.fit(new THREE.Vector3(1, -1.2, 0.9));
  if (regenerate) ensureEarlier().then(freshPiece).then(() => { if (projects.active === id) generateOps(state.ops.filter(op => !op.moves), { noFix: true }); }); // quiet regenerate of saved work
  persist();
}

async function newProject(name, folder) {
  const id = uid(); let n = projects.list.length + 1;
  while (projects.list.some(p => p.name === `Project ${n}`)) n++;
  projects.list.push({ id, name: name || `Project ${n}`, at: Date.now(), ...(folder ? { folder } : {}) });
  await switchProject(id);
  return id;
}
// Closing a tab keeps the project: it stays in the projects panel.
async function closeProject(id) {
  const p = projects.list.find(x => x.id === id), tabs = projects.list.filter(isOpen), i = tabs.indexOf(p);
  if (!p || i < 0 || tabs.length < 2) return;
  if (projects.active === id) await switchProject((tabs[i - 1] || tabs[i + 1]).id);
  if (projects.active === id) return; // could not switch
  p.open = false; runtime.delete(id); renderProjectTabs(); persist();
}
async function duplicateProject(id) {
  const p = projects.list.find(x => x.id === id); if (!p) return;
  if (id === projects.active) persist();
  const copy = uid(), data = localStorage.getItem('datum.project.' + id), pf = await store.get(partKey(id)); let name = `${p.name.slice(0, 52)} copy`; for (let n = 2; projects.list.some(x => x.name === name); n++) name = `${p.name.slice(0, 50)} copy ${n}`;
  if (pf) await store.put(partKey(copy), pf);
  if (data) localStorage.setItem('datum.project.' + copy, data);
  projects.list.push({ id: copy, name, at: Date.now(), open: false, ...(p.folder ? { folder: p.folder } : {}) });
  persist(); projectPanel?.draw(); toast(`Made “${name}”`, 'ok');
}
async function deleteProject(id) {
  const p = projects.list.find(x => x.id === id);
  if (!p) return;
  const ok = await confirmDialog(`Delete “${p.name}”?`, 'This removes its part, stock and all toolpaths. This can’t be undone.', 'Delete project');
  if (!ok) return;
  const tabs = projects.list.filter(isOpen), i = tabs.indexOf(p), next = tabs[i - 1] || tabs[i + 1] || projects.list.find(x => x !== p);
  projects.list.splice(projects.list.indexOf(p), 1);
  localStorage.removeItem('datum.project.' + id);
  resetHistory(id);
  runtime.delete(id);
  await store.del(partKey(id)); await store.del('thumb:' + id);
  if (projects.active === id) {
    for (const op of state.ops) viewer.removeToolpath(op.id);
    state.ops = [];
    projects.active = null;
    if (next) await switchProject(next.id); else await newProject('Project 1');
  } else { renderProjectTabs(); persist(); }
  projectPanel?.draw();
  toast(`Deleted ${p.name}`, 'ok');
}

// ---- projects panel (projectpanel.js)
const panelShown = () => state.settings.projectsPanel ?? innerWidth >= 1600;
function showProjects(on = !panelShown()) {
  state.settings.projectsPanel = on; persistSoon(); $('#projectPanel').classList.toggle('hidden', !on);
  $('#btnProjects').classList.toggle('on', on); $('#btnProjects').setAttribute('aria-expanded', String(on)); projectPanel.draw();
}
// a picture of the part for the panel, kept with its file
async function saveThumb() {
  const id = projects.active, geo = state.part?.geometry; if (!id || !geo) return;
  const pos = geo.attributes.position.array, sign = `${pos.length}:${pos[0]}:${pos[pos.length >> 1]}:${pos[pos.length - 1]}`, old = await store.get('thumb:' + id);
  if (old?.sign === sign) return;
  const c = document.createElement('canvas'); c.width = 96; c.height = 72; c.getContext('2d').putImageData(new ImageData(drawThumb(pos), 96, 72), 0, 0);
  const url = c.toDataURL('image/png'); await store.put('thumb:' + id, { sign, url }); projectPanel?.thumbs.set(id, url); projectPanel?.draw();
}
function initProjectPanel() {
  projectPanel = new ProjectPanel({
    host: $('#projectPanel'), projects, icon, item: cmd, menu: (anchor, items) => groupMenu(anchor, { label: 'Project', items }), thumbOf: async id => (await store.get('thumb:' + id))?.url,
    partOf: id => { if (id === projects.active) return state.part?.name || ''; try { return JSON.parse(localStorage.getItem('datum.project.' + id) || '{}').part?.name || ''; } catch { return ''; } },
    on: { id: uid, save: persist, renamed: renderProjectTabs, open: id => switchProject(id), create: folder => newProject(undefined, folder), openFile: () => $('#btnOpenProject').click(), hide: () => showProjects(false), close: closeProject, duplicate: duplicateProject, remove: deleteProject, saveFile: async id => { await switchProject(id); $('#btnSaveProject').click(); } },
  });
  $('#btnProjects').onclick = () => showProjects(); showProjects(panelShown());
}

// Remove the part, stock settings and operations from the current project (keeps the tab).
async function clearSetup() {
  const ok = await confirmDialog('Delete this setup?', 'This removes the part, the stock settings and every operation in this project. This can’t be undone.', 'Delete setup');
  if (!ok) return;
  stopSim();
  for (const op of state.ops) viewer.removeToolpath(op.id);
  Object.assign(state, freshProject()); initSetups();
  resetHistory(projects.active);
  viewer.setPart(null);
  await store.del(partKey(projects.active));
  modelVersion++;
  refreshScene(); select('setup'); persist();
  toast('Setup deleted', 'ok');
}

// ------------------------------------------------------------------ setups (several work offsets / orientations in one project)
// The live fields (state.stock / fixtures / placement / ops / part.rotation / selected) always belong to the ACTIVE setup.
// Inactive setups keep their data in their entry: liveOps = cached operations incl. toolpaths, so switching back is instant.
const WORK_OFFSETS = ['G54', 'G55', 'G56', 'G57', 'G58', 'G59'];
const activeSetup = () => state.setups?.find(s => s.id === state.activeSetup);
function initSetups() {
  if (!Array.isArray(state.setups)) state.setups = [];
  if (!state.setups.length) {
    const su = { id: uid(), name: 'Setup 1', workOffset: 'G54', flipped: false, rotation: [...(state.part?.rotation || [0, 0, 0])], stock: state.stock, fixtures: state.fixtures, placement: state.placement, selected: 'setup', ops: [], liveOps: state.ops };
    state.setups.push(su); state.activeSetup = su.id;
  }
  if (!state.setups.some(s => s.id === state.activeSetup)) state.activeSetup = state.setups[0].id;
  syncCoolant(); // the machine's coolant can have changed since this job was saved
}
function snapshotActive() {
  const su = activeSetup(); if (!su) return;
  su.stock = state.stock; su.fixtures = state.fixtures; su.placement = state.placement; su.liveOps = state.ops; su.selected = state.selected;
  if (state.part) su.rotation = [...state.part.rotation];
}
const setupLabel = su => `${su.name} · ${su.workOffset || 'G54'}${su.flipped ? ' (flipped)' : ''}`;
function nextWorkOffset() { return WORK_OFFSETS.find(w => !state.setups.some(s => s.workOffset === w)) || WORK_OFFSETS[WORK_OFFSETS.length - 1]; }
function nextSetupName() { let n = state.setups.length + 1; while (state.setups.some(s => s.name === `Setup ${n}`)) n++; return `Setup ${n}`; }

// ---- one block of material for the whole job: a later setup has the block of the setup before it, turned with the part
const setupIndex = () => (state.setups || []).findIndex(s => s.id === state.activeSetup);
const rotationOf = su => su.id === state.activeSetup && state.part ? state.part.rotation : su.rotation || [0, 0, 0];
const stockOf = su => ({ ...DEFAULT_STOCK(), ...((su.id === state.activeSetup ? state.stock : su.stock) || {}) });
// How setup `from` maps to setup `to`, and the part's size in `to`. null when they are not a whole number of quarter turns apart.
function setupTurn(from, to) {
  const b = state.part.bounds, size = [b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin], here = state.part.rotation;
  const view = between(rotationOf(to), here, size), rel = view && between(rotationOf(from), rotationOf(to), view.partSize);
  return rel && { rel, size: view.partSize };
}
function blockOf(i) {
  const su = state.setups[i], s = stockOf(su); if (!i || !s.same) return s;
  const t = setupTurn(state.setups[i - 1], su);
  return t ? { ...s, ...turnStock(blockOf(i - 1), t.rel, t.size, s.only ? s.piece : null) } : s;
}
// "Only the part and what is attached to it": works out which piece of the block that is. It is kept in the coordinates of the
// setup before, so it turns with the part. Returns 'gone' (loose stock was left out), 'attached' (nothing is loose) or null.
async function findPiece() {
  const i = setupIndex(), su = activeSetup(); if (i < 1 || !state.part || !state.stock.same || !state.stock.only) return null;
  const had = state.stock.piece; state.stock.piece = null; syncBlock();
  const full = stockBox(), c = carried(), t = setupTurn(su, state.setups[i - 1]); su.pieceKey = c.key;
  if (!c.setups.length || !t) { state.stock.piece = c.setups.length ? null : had; syncBlock(); return null; }
  const { box } = await workOn(0, 'pieceBox', { stock: full, carry: c.setups }); if (activeSetup() !== su || !state.stock.only) return null;
  if (box) { // the same box seen from the setup before
    const s = turnStock({}, t.rel, t.size, snapBox(box, state.part.bounds, full)), [w, l, h] = s.fixed, z1 = s.top + t.size[2];
    state.stock.piece = { xmin: -s.at[0], ymin: -s.at[1], zmin: z1 - h, xmax: w - s.at[0], ymax: l - s.at[1], zmax: z1 };
  }
  syncBlock(); su.pieceKey = carried().key;
  const now = stockBox(); return now.xmax - now.xmin < full.xmax - full.xmin - 0.5 || now.ymax - now.ymin < full.ymax - full.ymin - 0.5 ? 'gone' : 'attached';
}
// The outline of the part from above, for telling which stock hangs on to it
let shadowOf = { v: -1, loops: [] };
function partShadow() {
  if (shadowOf.v !== modelVersion) shadowOf = { v: modelVersion, loops: outersOnly(sliceAbove(state.part.geometry.attributes.position.array, state.part.bounds.zmin + 1e-3)).map(toMM).filter(l => l.length > 2).map(l => l.map(p => [+(p[0] ?? p.x).toFixed(3), +(p[1] ?? p.y).toFixed(3)])) };
  return shadowOf.loops;
}
const boxKeys = s => JSON.stringify(s.mode === 'fixed' ? [s.fixed, s.top, s.at] : [s.side, s.sides, s.top, s.bottom]);
// Setups made before this existed: the same block when the settings were just copied, or the sizes are the same
function looksSame(i) {
  const s = stockOf(state.setups[i]), p = blockOf(i - 1), t = setupTurn(state.setups[i - 1], state.setups[i]); if (!t) return false;
  if (s.mode === p.mode && boxKeys(s) === boxKeys(p)) return true;
  const [x, y, z] = t.size, a = stockAround({ xmin: 0, ymin: 0, zmin: 0, xmax: x, ymax: y, zmax: z }, s), f = turnStock(p, t.rel, t.size).fixed;
  return [a.xmax - a.xmin, a.ymax - a.ymin, a.zmax - a.zmin].every((v, k) => Math.abs(v - f[k]) < 0.02);
}
// Puts the block of the setup before into the active setup. Returns true when that changed anything.
function syncBlock() {
  const i = setupIndex(); if (i < 1 || !state.part) return false;
  if (state.stock.same === undefined) state.stock.same = looksSame(i);
  if (!state.stock.same) return false;
  const now = blockOf(i), changed = state.stock.mode !== 'fixed' || boxKeys(now) !== boxKeys(state.stock);
  Object.assign(state.stock, now);
  return changed;
}
// What the toolpaths of the active setup were made from: the block, and what the setups before it cut
const madeFrom = () => setupIndex() < 1 ? '' : JSON.stringify([stockBox(), carried().key]);
// Toolpaths that start from something that has changed since are made again: their rapids go where material was thought to be gone.
function dropStale() {
  if (setupIndex() < 1) return;
  const key = madeFrom();
  for (const op of state.ops) if (op.moves?.length && !toolless(op) && op._from !== key) { op.moves = null; op.status = 'pending'; viewer.removeToolpath(op.id); }
}
// The piece again, when the setups before it changed since
async function freshPiece() {
  if (setupIndex() < 1 || !state.stock.only || activeSetup().pieceKey === carried().key) return;
  try { const was = boxKeys(state.stock); await findPiece(); if (boxKeys(state.stock) !== was) { dropStale(); renderTree(); renderProps(); } refreshScene(); } catch (e) { console.warn('could not tell which stock is loose', e); }
}
// Works out the toolpaths of the setups before the active one, so this one starts from what they really leave (after opening a project).
let earlierRun = null;
function ensureEarlier() {
  if (earlierRun) return earlierRun;
  const lacks = o => o.visible !== false && !toolless(o) && toolById(o.toolId) && !o.moves && o.status !== 'error';
  const at = setupIndex(), todo = state.part && at > 0 ? state.setups.slice(0, at).filter(su => (su.liveOps || su.ops || []).some(lacks)) : [];
  if (!todo.length) return Promise.resolve();
  const pid = projects.active, origin = state.activeSetup;
  return earlierRun = (async () => {
    try {
      for (const su of todo) {
        if (projects.active !== pid) return;
        busy(`Working out what ${su.name} cuts…`);
        await switchSetup(su.id, { regen: false });
        await generateOps(state.ops.filter(lacks), { noFix: true });
      }
    } finally { busy(null); if (projects.active === pid && state.setups.some(s => s.id === origin)) await switchSetup(origin, { regen: false }); earlierRun = null; if (projects.active === pid) refreshScene(); } // (now it can tell where a zero on the part is)
  })();
}

// Rebuilds the part for the target orientation and swaps in the target setup's operations and toolpaths.
async function switchSetup(id, { regen = true } = {}) {
  const target = state.setups.find(s => s.id === id);
  if (!target || id === state.activeSetup) return;
  stopSim(); stopPick(); closeMenus(); if (movePartOn) setMovePart(false); setupEdit?.reset();
  snapshotActive();
  for (const op of state.ops) viewer.removeToolpath(op.id);
  state.activeSetup = id;
  state.stock = target.stock = { ...DEFAULT_STOCK(), ...(target.stock || {}) };
  state.fixtures = target.fixtures = target.fixtures || [];
  state.placement = Array.isArray(target.placement) ? target.placement : null;
  if (!target.liveOps) target.liveOps = (target.ops || []).map(op => ({ ...op, moves: null, status: 'pending', warnings: [] }));
  state.ops = target.liveOps;
  state.selected = opById(target.selected) ? target.selected : 'setup';
  const rot = target.rotation || [0, 0, 0];
  if (state.part && JSON.stringify(rot) !== JSON.stringify(state.part.rotation)) { state.part.rotation = [...rot]; applyPartTransform({ keepOps: true }); }
  else if (state.part) { syncBlock(); state.summary = null; analyzePart(); }
  dropStale();
  refreshScene();
  for (const op of state.ops) if (op.moves) viewer.setToolpath(op.id, op.moves, { visible: op.visible !== false });
  select(state.selected);
  persistSoon();
  if (!regen) return;
  await ensureEarlier(); if (state.activeSetup !== id) return;
  await freshPiece(); if (state.activeSetup !== id) return;
  findLeft().catch(e => console.warn('could not tell how high the stock is', e)); // where a zero on the part is
  generateOps(state.ops.filter(op => op.status === 'pending' && !op.moves), { noFix: true });
}
function addSetup({ flipped = false, rotation, stock, fixtures, name } = {}) {
  snapshotActive();
  const cur = activeSetup();
  const su = { id: uid(), name: name || nextSetupName(), workOffset: nextWorkOffset(), flipped, vise: flipped ? null : structuredClone(cur?.vise || null), rotation: rotation || [...(state.part?.rotation || cur?.rotation || [0, 0, 0])],
    stock: { ...(stock || structuredClone(state.stock)), same: true, only: undefined, piece: undefined }, fixtures: fixtures || structuredClone(state.fixtures || []), placement: Array.isArray(state.placement) ? [...state.placement] : null, coolant: cur?.coolant || null, selected: 'setup', ops: [], liveOps: [] };
  state.setups.push(su);
  return su;
}
async function deleteSetup(id) {
  if (state.setups.length < 2) return toast('A project needs at least one setup', 'warn');
  const su = state.setups.find(s => s.id === id); if (!su) return;
  if (!(await confirmDialog(`Delete “${su.name}”?`, `This removes the setup and its ${(su.liveOps || su.ops || []).length} operation(s). This can’t be undone.`, 'Delete setup'))) return;
  if (id === state.activeSetup) await switchSetup((state.setups[state.setups.indexOf(su) + 1] || state.setups[state.setups.indexOf(su) - 1]).id);
  state.setups.splice(state.setups.indexOf(su), 1);
  renderTree(); renderProps(); persist();
  toast(`Deleted ${su.name}`, 'ok');
}
function renameSetup(span, su) {
  span.contentEditable = 'true'; span.focus(); document.getSelection().selectAllChildren(span);
  let done = false;
  const fin = keep => { if (done) return; done = true; span.contentEditable = 'false'; if (keep) su.name = span.textContent.trim() || su.name; renderTree(); persist(); };
  span.onblur = () => fin(true); span.onclick = e => e.stopPropagation();
  span.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); fin(true); } if (e.key === 'Escape') fin(false); };
}
// Cycle time per setup from the cached toolpaths ("—" when a setup has nothing generated).
function allSetupsTime() {
  snapshotActive();
  const per = state.setups.map(su => {
    const done = (su.liveOps || []).filter(o => o.status === 'ok' && o.stats);
    return { su, seconds: done.length ? done.reduce((a, o) => a + o.stats.seconds, 0) : null };
  });
  return { per, seconds: per.reduce((a, x) => a + (x.seconds || 0), 0), any: per.some(x => x.seconds != null) };
}
// Switches through every setup (generating whatever is pending) and collects what the post processor needs; then returns to the original setup.
// each: also called for every setup while it is the active one; its answer is `more`
async function gatherSetups(each) {
  const origin = state.activeSetup, out = [];
  try {
    for (const [i, su] of state.setups.entries()) {
      busy(`Preparing ${su.name}… (${i + 1}/${state.setups.length})`);
      await switchSetup(su.id, { regen: false });
      const ops = state.ops.filter(o => o.visible !== false);
      for (const o of ops) if (o.status !== 'ok' && (toolless(o) || toolById(o.toolId))) await generateOp(o, { noFix: true });
      await findLeft(); // where Z zero on the part is
      const sb = stockBox();
      let entries;
      try { entries = completeEntries(ops); } catch (e) { throw new Error(`${su.name}: ${e.message}`); }
      out.push({ name: su.name, workOffset: su.workOffset || 'G54', wcs: wcsPoint(), zeroIssues: zeroIssues(), safeZ: programSafeZ(), entries, ...(each ? { more: await each(entries, i) } : {}) });
    }
  } finally { busy(null); await switchSetup(origin, { regen: false }); }
  return out;
}

function renderProjectTabs() {
  const el = $('#projTabs');
  const tabs = projects.list.filter(isOpen); projectPanel?.draw();
  el.innerHTML = tabs.map(p => `<div class="ptab ${p.id === projects.active ? 'on' : ''}" data-id="${esc(p.id)}" title="${esc(p.name)} — double-click to rename"><span class="pname">${esc(p.name)}</span><button class="px" data-x="${esc(p.id)}" title="Close (the project stays in the projects panel)">${icon('close', 12)}</button></div>`).join('')
    + `<button class="ptab-add" id="ptabAdd" title="New project">${icon('plus', 16)}</button>`;
  el.querySelectorAll('.ptab').forEach(t => {
    t.onclick = e => { if (!e.target.closest('.px')) switchProject(t.dataset.id); };
    t.ondblclick = () => renameProject(t);
  });
  el.querySelectorAll('.px').forEach(b => { b.classList.toggle('hidden', tabs.length < 2); b.onclick = e => { e.stopPropagation(); closeProject(b.dataset.x); }; });
  $('#ptabAdd').onclick = () => newProject();
}
function renameProject(tab) {
  const p = projects.list.find(x => x.id === tab.dataset.id);
  const span = tab.querySelector('.pname');
  span.contentEditable = 'true'; span.focus();
  document.getSelection().selectAllChildren(span);
  let finished = false;
  const done = keep => { if (finished) return; finished = true; span.contentEditable = 'false'; if (keep) p.name = span.textContent.trim() || p.name; renderProjectTabs(); persist(); };
  span.onblur = () => done(true);
  span.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); done(true); } if (e.key === 'Escape') done(false); };
}
function renderChatLog() {
  $('#chatLog').innerHTML = '';
  const msgs = state.chat; state.chat = [];
  for (const m of msgs) addChat(m.role, m.text, m.extra);
}
function confirmDialog(title, text, okLabel = 'OK') {
  return new Promise(resolve => {
    const dlg = modal({ title, iconName: 'warn', narrow: true, body: `<p class="muted-p" style="font-size:13.5px">${esc(text)}</p>`, foot: `<button id="cNo">Cancel</button><button class="danger" id="cYes">${esc(okLabel)}</button>` });
    dlg.querySelector('#cNo').onclick = () => { closeModal(); resolve(false); };
    dlg.querySelector('#cYes').onclick = () => { closeModal(); resolve(true); };
    dlg.querySelector('#mClose').onclick = () => { closeModal(); resolve(false); };
  });
}

// ------------------------------------------------------------------ ribbon
// Ribbon: tabs, each with groups of buttons (like Fusion). A group shows its most used commands as buttons; its name opens a
// list with all of them. What doesn't fit the window stays in those lists, so the ribbon never has to scroll.
// pins: how many items get a button when there is room
const cmd = (icon, text, act, small = '', ai = false) => ({ icon, text, act, small, ai });
const SHORT = { adaptive: 'Adaptive', steepShallow: 'Steep/Shallow' };
const opItems = (group, first = []) => [...first, ...Object.keys(OPS).filter(k => OPS[k].group === group && !first.includes(k))].map(k => ({ icon: OPS[k].icon, text: SHORT[k] || OPS[k].name, name: OPS[k].name, small: OPS[k].desc, act: () => addOp(k) }));
const RIBBON_TABS = {
  Setup: [
    { label: 'Machine', pins: 2, items: [cmd('machine', 'Machine', () => openMachineDialog(), 'Travel, limits, controller and 3D model'), cmd('tools', 'Tools', () => openToolDialog(), 'Your tool library')] },
    { label: 'Part', pins: 3, items: [cmd('part', 'Part', () => importPart(), 'Import a STEP, STL or other 3D file'), cmd('check', 'Can I make it?', () => openPartCheck(), 'What your cutters can and can’t reach'), cmd('flip', 'Plan the sides', () => openSides(), 'The fewest sides to cut it from'), cmd('flip', 'Flipped setup', () => openFlipJob(), 'Turn the part over and cut the other side'), cmd('nest', 'Nest', () => openNesting(), 'Several copies on one sheet')] },
    { label: 'Stock & zero', pins: 4, items: [cmd('setup', 'Stock', () => select('setup'), 'Material and stock size'), cmd('ruler', 'Thickness', () => openThicknessDialog(), 'Type the thickness you measured'), cmd('pick', 'Zero', () => openZeroWizard(), 'Where X0 Y0 Z0 is, on the stock or the part'), cmd('clamp', 'Clamps', () => addFixture(), 'Clamps and areas to keep out of')] },
    { label: 'Drawings', pins: 2, items: [cmd('upload', 'Import SVG/DXF', () => pickFile('.svg,.dxf', f => openImport2D(f)), 'Cut or engrave a 2D drawing'), cmd('engrave', 'Inlay wizard', () => openInlayWizard(), 'A pocket and the piece that fits in it')] },
  ],
  Milling: [
    { label: 'AI', pins: 2, items: [cmd('ai', 'AI Toolpaths', () => openPlanDialog(), 'Plans the whole job', true), cmd('chat', 'Assistant', () => toggleChat(), 'Ask, or tell it what to change', true), cmd('spark', 'Instant plan', () => runInstant(), 'A whole plan in seconds, without AI'), cmd('ai', 'Compare plans', () => openPlanDialog(true), 'Three AI plans side by side', true)] },
    { label: '2D', pins: 4, items: opItems('2D', ['face', 'adaptive2d', 'pocket2d', 'contour2d']) },
    { label: '3D', pins: 5, items: opItems('3D', ['adaptive', 'contour', 'steepShallow', 'parallel', 'scallop']) },
    { label: 'Drilling', pins: 4, items: opItems('Drilling', ['drill', 'bore', 'thread', 'tap']) },
    { label: 'Actions', pins: 3, items: [cmd('generate', 'Generate', () => generateAll(), 'Work out every toolpath again'), cmd('simulate', 'Simulate All', () => startSim(), 'Watch the job being cut'), cmd('post', 'Post', () => openPostDialog(), 'Save the G-code'), cmd('check', 'Results', () => showResult(), 'The finished stock and any problems'), cmd('spark', 'Smart order', () => smartOrderNow(), 'Fewer tool changes, safer order'), ...opItems('Program')] },
  ],
  Manage: [
    { label: 'Library', pins: 1, items: [cmd('tools', 'Tools', () => openToolDialog(), 'Your tool library')] },
    { label: 'Templates', pins: 3, items: [cmd('save', 'Save as template…', () => openSaveTemplate(), 'Keep these operations for other parts'), cmd('copy', 'Apply template…', e => templateMenu(e?.currentTarget?.isConnected ? e.currentTarget : $('#ribbon .rgroup:nth-child(2) .rlabel')), 'Use saved operations here'), cmd('gear', 'Manage templates…', () => openManageTemplates(), 'Rename or delete them')] },
    { label: 'Project', pins: 4, items: [cmd('save', 'Save file', () => $('#btnSaveProject').click(), 'This project as one file'), cmd('folder', 'Projects', () => showProjects(true), 'Every project on this computer'), cmd('upload', 'Open file', () => $('#btnOpenProject').click(), 'Open a saved project'), cmd('download', 'Export all', () => exportAllProjects(), 'Every project, as a backup')] },
    { label: 'App', pins: 3, items: [cmd('gear', 'Settings', () => openSettings()), cmd('ai', 'Learned', () => openLearned(() => openSettings()), 'What the app learned from you'), cmd('chat', 'Shortcuts', () => showShortcuts(), 'Keyboard shortcuts')] },
  ],
};
let ribbonTab = 'Milling';
function buildRibbon() {
  const r = $('#ribbon');
  r.innerHTML = `<div class="ws-btn" title="Workspace">${icon('drill', 24)}<b>Manufacture</b><small>Workspace</small></div>
    <div class="rib-main"><div class="rib-tabs" role="tablist">${Object.keys(RIBBON_TABS).map(t => `<button class="rib-tab ${t === ribbonTab ? 'on' : ''}" role="tab" aria-selected="${t === ribbonTab}" data-t="${t}">${t}</button>`).join('')}</div><div class="rib-groups"></div></div>`;
  r.querySelectorAll('.rib-tab').forEach(t => t.onclick = () => { ribbonTab = t.dataset.t; buildRibbon(); });
  fitRibbon();
}
// As many buttons as fit; the fullest group gives one up first.
function fitRibbon() {
  const holder = $('#ribbon .rib-groups'); if (!holder) return;
  closeMenus(); holder.replaceChildren();
  const groups = RIBBON_TABS[ribbonTab].map(g => {
    const el = document.createElement('div'); el.className = 'rgroup';
    const btns = document.createElement('div'); btns.className = 'rbtns';
    for (const it of g.items.slice(0, g.pins)) {
      const b = document.createElement('button'); b.className = 'rbtn' + (it.ai ? ' ai' : ''); b.title = it.small || it.name || it.text;
      b.innerHTML = icon(it.icon, 21) + `<span>${esc(it.text)}</span>`; b.onclick = it.act; btns.appendChild(b);
    }
    const lab = document.createElement('button'); lab.className = 'rlabel'; lab.innerHTML = `<span>${esc(g.label)}</span>`; lab.title = `All of ${g.label}`; lab.setAttribute('aria-haspopup', 'menu');
    lab.onclick = e => { e.stopPropagation(); groupMenu(lab, g); };
    lab.onmouseenter = () => { const m = document.querySelector('.menu[data-group]'); if (m && m.dataset.group !== g.label) groupMenu(lab, g); }; // an open list follows the mouse along the ribbon
    el.append(btns, lab); holder.appendChild(el);
    return { g, el, btns, lab };
  });
  const mark = x => x.lab.classList.toggle('drop', x.g.items.length > x.btns.children.length);
  for (let i = 0; i < 40 && holder.scrollWidth > holder.clientWidth + 1; i++) {
    const x = groups.reduce((a, b) => b.btns.children.length >= a.btns.children.length ? b : a); if (x.btns.children.length <= 1) break;
    x.btns.lastElementChild.remove();
  }
  for (const x of groups) { mark(x); if (!x.lab.classList.contains('drop')) { x.lab.disabled = true; x.lab.title = ''; } }
}
{ let w = 0; const fit = () => { const n = $('#ribbon').clientWidth; if (n !== w) { w = n; fitRibbon(); } }; new ResizeObserver(fit).observe($('#ribbon')); addEventListener('resize', fit); }
function groupMenu(anchor, g) {
  closeMenus();
  const m = document.createElement('div'); m.className = 'menu'; m.dataset.group = g.label; m.setAttribute('role', 'menu'); m.setAttribute('aria-label', g.label);
  for (const it of g.items) {
    const b = document.createElement('button'); b.className = 'mi'; b.setAttribute('role', 'menuitem');
    b.innerHTML = `${icon(it.icon, 20)}<div><b>${esc(it.name || it.text)}</b><small>${esc(it.small || '')}</small></div>`;
    b.onclick = e => { e.stopPropagation(); closeMenus(); it.act(); }; m.appendChild(b);
  }
  m.onkeydown = e => {
    const all = [...m.children], i = all.indexOf(document.activeElement), go = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (e.key === 'Escape') { e.stopPropagation(); closeMenus(); anchor.focus(); } else if (go !== undefined) { e.preventDefault(); all[(go + all.length) % all.length].focus(); }
  };
  document.body.appendChild(m); anchor.setAttribute('aria-expanded', 'true');
  const r = (anchor.closest('.rgroup') || anchor).getBoundingClientRect();
  m.style.left = Math.max(4, Math.min(r.left, innerWidth - m.offsetWidth - 8)) + 'px'; m.style.top = Math.max(4, Math.min(r.bottom + 2, innerHeight - m.offsetHeight - 8)) + 'px';
  m.firstElementChild.focus({ preventScroll: true });
  setTimeout(() => document.addEventListener('click', closeMenus, { once: true }), 0);
}
function closeMenus() { document.querySelectorAll('.menu').forEach(m => m.remove()); document.querySelectorAll('.rlabel[aria-expanded]').forEach(l => l.removeAttribute('aria-expanded')); }

// Feeds & speeds: material + machine stiffness + "safe first cut" + what the user reported from real cuts.
const cutKey = (tool, material = state.material) => `${tool.type}|${(+tool.diameter).toFixed(2)}|${material}`;
function feedsFor(type, tool, ae) {
  return { ...calcFeeds(type, tool, state.material, state.machine.limits, { rigidity: state.machine.rigidity, safe: state.settings.safeMode, log: state.cutLog[cutKey(tool)], ...(ae > 0 ? { ae } : {}) }), coolant: coolantOf() };
}
const autoFeeds = (op, tool) => ({ ...feedsFor(op.type, tool), coolant: op.feeds?.coolant ?? coolantOf() });

// ---- coolant and tabs: the machine has a preference, a setup can differ, and so can a single operation (coolantOwn)
const COOLANT_NAMES = { off: 'Off', air: 'Air blast', mist: 'Mist', flood: 'Flood' };
const coolantOf = (su = activeSetup()) => COOLANTS.includes(su?.coolant) ? su.coolant : state.machine.coolant || 'off';
function syncCoolant() {
  for (const su of state.setups || []) {
    const c = coolantOf(su);
    for (const op of su.id === state.activeSetup ? state.ops : su.liveOps || su.ops || []) if (!op.coolantOwn && !toolless(op)) op.feeds = { ...op.feeds, coolant: c };
  }
}
function setCoolant(v, setups = [activeSetup()]) { // null = as the machine
  for (const su of setups) if (su) su.coolant = COOLANTS.includes(v) ? v : null;
  syncCoolant(); renderTree(); persistSoon();
}
const tabSize = () => cleanMachinePrefs(state.machine).tabs;
// A new tab size also goes to the cuts that still had the old one, not to those the user gave their own.
function setTabSize(width, height) {
  const was = tabSize(), now = state.machine.tabs = cleanMachinePrefs({ tabs: { width, height } }).tabs; if (was.width === now.width && was.height === now.height) return;
  for (const op of (state.setups || []).flatMap(su => su.id === state.activeSetup ? state.ops : su.liveOps || su.ops || [])) {
    if (op.type !== 'contour2d' || Number(op.params.tabWidth) !== was.width || Number(op.params.tabHeight) !== was.height) continue;
    op.params = { ...op.params, tabWidth: now.width, tabHeight: now.height }; if (op.params.tabs && op.status === 'ok') op.status = 'pending';
  }
}
// What the toolpaths window starts with: what was chosen last time, else tabs when the stock leaves room for them
function tabWish() {
  const s = state.settings.planTabs, m = stockMargins();
  return { on: s ? !!s.on : !!m && Object.values(m).filter(v => v >= 8).length > 1, count: Math.max(1, Math.min(40, Math.round(Number(s?.count) || 4))) };
}
function stockMargins() {
  const b = state.part?.bounds, s = b && stockBox(); if (!s) return null;
  return { left: b.xmin - s.xmin, right: s.xmax - b.xmax, front: b.ymin - s.ymin, back: s.ymax - b.ymax };
}
const planTabs = t => ({ ...(t || tabWish()), ...tabSize() });
// How a plan's 2D contours finish the wall: at every depth, for a fine finish in one pass over the whole wall
const wallFinishFor = quality => /roughing only/i.test(quality) ? 'off' : /fine|surface/i.test(quality) ? 'once at full depth' : 'at every depth';

// ------------------------------------------------------------------ operations timeline (bottom bar)
function renderTimeline() {
  const el = $('#timeline'); if (!el) return;
  el.innerHTML = state.ops.map((o, i) => `<div class="tl-chip ${state.selected === o.id ? 'sel' : ''} ${failed(o) ? 'err' : ''} ${o.visible === false ? 'off' : ''}" data-id="${esc(o.id)}" title="${esc(o.name)}${o.stats ? ' · ' + fmtTime(o.stats.seconds) : ''} — click to select, double-click to simulate">${icon(OPS[o.type]?.icon, 13)}<span class="tl-n">${i + 1}</span><span>${esc(o.name)}</span></div>`).join('');
  el.querySelectorAll('.tl-chip').forEach(c => { c.onclick = () => select(c.dataset.id); c.ondblclick = () => { const op = opById(c.dataset.id); if (op) startSim([op]); }; });
  el.querySelector('.tl-chip.sel')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const cnt = $('#browserCount'); if (cnt) cnt.textContent = state.ops.length ? `${state.ops.length} ops` : '';
}
$('#browserHead').onclick = () => $('#browserPanel').classList.toggle('collapsed');
$('#tlPlay').onclick = () => startSim();
// mouse wheel scrolls the timeline sideways; arrows page through it
$('#timeline').addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); $('#timeline').scrollLeft += e.deltaY; } }, { passive: false });
$('#tlLeft').onclick = () => { $('#timeline').scrollLeft -= 300; };
$('#tlRight').onclick = () => { $('#timeline').scrollLeft += 300; };

// ------------------------------------------------------------------ browser tree
function renderTree() {
  renderTimeline();
  const t = $('#tree'); t.innerHTML = '';
  const node = (html, d, sel, onclick, cls = '') => {
    const n = document.createElement('div'); n.className = `node ${cls} ${sel ? 'sel' : ''}`; n.style.setProperty('--d', d);
    n.innerHTML = html; n.onclick = onclick; t.appendChild(n); return n;
  };
  t.insertAdjacentHTML('beforeend', '<div class="section">MACHINE</div>');
  const lim = state.machine.limits;
  const mn = node(`${icon('machine')}<span class="nm">${esc(state.machine.name)}</span><span class="meta">${esc(lim.controller)}</span><span class="acts"><button class="ghost" data-a="eye" title="Show/hide machine model">${icon(state.view.machine ? 'eye' : 'eyeOff', 15)}</button></span>`, 0, state.selected === 'machine', () => select('machine'));
  mn.querySelector('[data-a=eye]').onclick = e => { e.stopPropagation(); toggleView('machine'); };
  t.insertAdjacentHTML('beforeend', `<div class="section">${state.setups?.length > 1 ? 'SETUPS' : 'SETUP'}</div>`);
  const multi = (state.setups?.length || 0) > 1;
  for (const su of state.setups || []) {
    const act = su.id === state.activeSetup;
    const sn = node(`${icon('setup')}<span class="nm" title="Double-click to rename">${esc(su.name)}</span><span class="meta">${esc(su.workOffset || 'G54')}${su.flipped ? ' · flipped' : ''}${multi ? '' : ' · ' + esc(state.material)}</span><span class="acts"><button class="ghost" data-a="clear" title="${multi ? 'Delete this setup' : 'Clear this setup (part + operations)'}">${icon('trash', 15)}</button></span>`, 0, act && state.selected === 'setup', () => act ? select('setup') : switchSetup(su.id), act ? 'active-setup' : 'inactive-setup');
    sn.querySelector('[data-a=clear]').onclick = e => { e.stopPropagation(); multi ? deleteSetup(su.id) : clearSetup(); };
    sn.querySelector('.nm').ondblclick = e => { e.stopPropagation(); renameSetup(e.currentTarget, su); };
    if (!act) continue;
    if (state.part) {
      const s = stockBox();
      node(`${icon('part', 16)}<span class="nm">${esc(state.part.name)}</span>`, 1, false, () => select('setup'));
      node(`${icon('cube', 16)}<span class="nm">Stock</span><span class="meta">${(s.xmax - s.xmin).toFixed(1)}×${(s.ymax - s.ymin).toFixed(1)}×${(s.zmax - s.zmin).toFixed(1)}</span>`, 1, false, () => select('setup'));
      node(`${icon('pick', 16)}<span class="nm">WCS</span><span class="meta">${esc(state.stock.wcs)}${onPart() ? ' of part' : ''}</span>`, 1, false, () => select('setup'));
  } else {
    const b = document.createElement('button'); b.className = 'primary cta'; b.innerHTML = icon('upload') + 'Import part (STL, STEP, OBJ…)'; b.onclick = importPart; t.appendChild(b);
    const d = document.createElement('button'); d.className = 'cta'; d.innerHTML = icon('part') + 'Try the demo part'; t.appendChild(d);
    d.onclick = async () => {
      // made by scripts/make-test-part.mjs --demo
      const name = 'demo-bracket.stl', r = await fetch('/assets/demo/bracket.stl');
      if (!r.ok) return toast('Demo part missing', 'warn');
      await loadPartFile(new File([await r.blob()], name), { units: 'mm' });
    };
  }
  }
  if (state.part) {
    const row = document.createElement('div'); row.className = 'setup-btns';
    row.innerHTML = `<button data-a="add" title="New setup with the same stock and zero, no operations">${icon('plus', 14)}Add setup</button><button data-a="flip" title="Turn the part over and machine the other side, with or without pins">${icon('flip', 14)}Add flipped setup</button>`;
    row.querySelector('[data-a=add]').onclick = () => { const su = addSetup(); switchSetup(su.id); };
    row.querySelector('[data-a=flip]').onclick = () => openFlipJob();
    t.appendChild(row);
  }
  const tot = totalTime();
  t.insertAdjacentHTML('beforeend', `<div class="section ops-head"><span>OPERATIONS${multi ? ' · ' + esc(activeSetup()?.name || '') : ''} (${state.ops.length})</span>${tot.ops ? `<span class="ct" title="Total machining time for all operations">⏱ ${fmtTime(tot.seconds)}</span>` : ''}</div>`);
  if (tot.ops) {
    const cta = (ic, text, title, act) => { const b = document.createElement('button'); b.className = 'cta'; b.innerHTML = icon(ic, 15) + text; b.title = title; b.onclick = act; t.appendChild(b); };
    cta('check', 'See the finished result', 'The finished stock and any problems, without playing the simulation (R)', () => showResult());
    cta('simulate', 'Simulate all operations', 'Watch the job being cut (S)', () => startSim());
  }
  if (!state.ops.length) t.insertAdjacentHTML('beforeend', '<div class="empty">Add toolpaths from the ribbon, or let AI Plan build them.</div>');
  state.ops.forEach((op, i) => {
    const tool = toolById(op.toolId);
    const st = op.status === 'ok' ? (!op.moves?.length ? 'err' : op.warnings?.length ? 'warn' : 'ok') : (op.status === 'running' || op.status === 'fixing') ? 'run' : op.status === 'error' ? 'err' : '';
    const n = node(`<i class="state ${st}"></i>${icon(OPS[op.type]?.icon, 16, 'type')}<span class="nm" title="${esc(op.name)}">${esc(op.name)}</span><span class="meta">${toolless(op) ? '' : 'T' + esc(tool?.number ?? '?')}</span>
      <span class="acts"><button class="ghost" data-a="eye" title="Show/hide">${icon(op.visible === false ? 'eyeOff' : 'eye', 15)}</button><button class="ghost" data-a="up" title="Move up">${icon('up', 15)}</button><button class="ghost" data-a="down" title="Move down">${icon('down', 15)}</button><button class="ghost" data-a="dup" title="Duplicate">${icon('copy', 15)}</button><button class="ghost" data-a="del" title="Delete">${icon('trash', 15)}</button></span>`,
    1, state.selected === op.id, () => select(op.id), 'op');
    n.querySelectorAll('[data-a]').forEach(b => b.onclick = e => {
      e.stopPropagation();
      const a = b.dataset.a;
      if (a === 'eye') { op.visible = op.visible === false; viewer.setToolpathVisible(op.id, op.visible); }
      if (a === 'up' && i > 0) [state.ops[i - 1], state.ops[i]] = [state.ops[i], state.ops[i - 1]];
      if (a === 'down' && i < state.ops.length - 1) [state.ops[i + 1], state.ops[i]] = [state.ops[i], state.ops[i + 1]];
      if (a === 'dup') { const c = { ...structuredClone({ ...op, moves: null }), id: uid(), name: op.name + ' (copy)', status: 'pending', moves: null }; state.ops.splice(i + 1, 0, c); select(c.id); }
      if (a === 'del') deleteOp(op.id);
      renderTree(); persistSoon(); updateTotals();
    });
  });
}

function select(id) {
  state.selected = id;
  if (movePartOn && id !== 'setup') setMovePart(false);
  if (id !== 'setup') setupEdit?.reset();
  if (state.picking && state.picking.opId !== id) stopPick();
  viewer.highlight(opById(id) ? id : null);
  const op = opById(id);
  if (op) { if (!toolless(op)) viewer.setTool(toolById(op.toolId), spindleOf()); viewer.hideTool(); }
  renderTree(); renderProps(); renderMarkers();
}

// ------------------------------------------------------------------ properties panel
let propTab = {};
function field(p, value, onchange) {
  const id = 'f_' + p.key;
  let input;
  if (p.type === 'select') input = `<select id="${id}">${p.options.map(o => `<option ${o === value ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  else if (p.type === 'text') input = `<textarea id="${id}" class="wide-text" rows="5" spellcheck="false" style="grid-column:1/-1;width:100%;box-sizing:border-box;font-family:ui-monospace,Consolas,monospace;font-size:12px">${esc(value == null ? '' : value)}</textarea>`;
  else if (p.type === 'bool') input = `<input type="checkbox" id="${id}" ${value ? 'checked' : ''} style="justify-self:start" />`;
  else input = `<div class="unit"><input id="${id}" value="${value == null ? '' : esc(value)}" placeholder="${p.def === 'auto' || p.def === null ? 'auto' : ''}" />${p.unit ? `<span>${p.unit}</span>` : ''}</div>`;
  const html = `<label for="${id}">${esc(p.label)}${p.help ? `<small>${esc(p.help)}</small>` : ''}</label>${input}`;
  return { html, bind: root => {
    const el = root.querySelector('#' + id);
    el.onchange = () => onchange(p.type === 'bool' ? el.checked : (p.type === 'select' || p.type === 'text') ? el.value : (el.value.trim() === '' ? null : (el.value.trim() === 'auto' ? 'auto' : Number(el.value))));
  } };
}

function renderProps() {
  const P = $('#propsPanel');
  const op = opById(state.selected);
  if (op) return renderOpProps(P, op);
  if (state.selected === 'machine') return renderMachineProps(P);
  return renderSetupProps(P);
}

function renderOpProps(P, op) {
  const def = OPS[op.type];
  const tool = toolById(op.toolId);
  const noTool = toolless(op);
  const tabs = [...(noTool ? [] : ['Tool']), ...new Set(def.params.map(p => p.tab))];
  const tab = (propTab[op.id] && tabs.includes(propTab[op.id])) ? propTab[op.id] : tabs[0];
  let body = '';
  const binds = [];
  if (tab === 'Tool' && !noTool) {
    const compatible = state.tools.filter(t => def.tools.includes(t.type));
    const others = state.tools.filter(t => !def.tools.includes(t.type));
    body += `<div class="fields"><label>Tool</label><select id="f_tool" class="wide" style="grid-column:1/-1">${[...compatible, ...others].map(t => `<option value="${esc(t.id)}" ${t.id === op.toolId ? 'selected' : ''}>${esc(toolLabel(t))} — ${esc(t.name || '')}${def.tools.includes(t.type) ? '' : ' (not typical)'}</option>`).join('')}</select></div>`;
    if (tool) body += `<div class="box tool-card">${icon('tools', 22)}<div><b>${esc(tool.name || toolLabel(tool))}</b><div class="meta" style="color:var(--muted);font-size:12px">${TOOL_TYPES[tool.type]} · Ø${esc(tool.diameter)} · ${esc(tool.flutes || '?')} flutes · flute ${esc(tool.fluteLength || '?')} mm</div></div></div>`;
    const f = op.feeds || {};
    const fp = [
      { key: 'rpm', label: 'Spindle speed', unit: 'rpm' }, { key: 'feed', label: 'Cutting feed', unit: 'mm/min' },
      { key: 'plunge', label: 'Plunge feed', unit: 'mm/min' }, { key: 'ramp', label: 'Ramp / lead feed', unit: 'mm/min' },
    ];
    const jobCoolant = `as the setup (${coolantOf()})`;
    body += `<div class="fields">${fp.map(p => { const x = field(p, f[p.key], v => { op.feeds = { ...op.feeds, [p.key]: v }; op.feedsAuto = false; invalidate(op); }); binds.push(x.bind); return x.html; }).join('')}${(x => { binds.push(x.bind); return x.html; })(field({ key: 'coolant', label: 'Coolant', type: 'select', options: [jobCoolant, ...COOLANTS] }, op.coolantOwn ? f.coolant || 'off' : jobCoolant, v => { op.coolantOwn = COOLANTS.includes(v); op.feeds = { ...op.feeds, coolant: op.coolantOwn ? v : coolantOf() }; persistSoon(); renderProps(); }))}</div>`;
    body += `<div style="padding:0 10px;display:flex;gap:6px;flex-wrap:wrap;align-items:center"><button id="calcFeeds">${icon('spark', 15)}Calculate feeds for ${esc(state.material)}</button><span class="conf">Confidence: ${esc((tool ? feedsFor(op.type, tool).confidence : '') || 'starting point')}</span></div>
      <div style="padding:8px 10px 0"><button id="rateCut">${icon('tools', 15)}Rate this cut</button> <span class="muted-p">Tell me how it went — future feeds adjust.</span></div>`;
  } else {
    const ps = def.params.filter(p => p.tab === tab);
    body += '<div class="fields">';
    for (const p of ps) {
      if (p.type === 'points') {
        const pts = op.params[p.key] || [];
        body += `<label class="wide">${esc(p.label)}<small>One point per line: X, Y (mm). Type exact values or pick them in the 3D view.</small></label><div class="wide">
          <textarea class="pts-edit" data-ptkey="${p.key}" rows="${Math.min(6, Math.max(2, pts.length + 1))}" placeholder="e.g. 10, 20">${pts.map(q => `${(+q[0]).toFixed(3)}, ${(+q[1]).toFixed(3)}`).join('\n')}</textarea>
          <div style="display:flex;gap:6px;margin-top:6px"><button data-pick="${p.key}">${icon('pick', 15)}Pick in viewport</button><button data-pickclr="${p.key}">Clear</button></div></div>`;
        continue;
      }
      const x = field(p, op.params[p.key], v => { op.params = { ...op.params, [p.key]: v }; invalidate(op); if (op.type === 'tap' && p.key === 'tapMode') renderProps(); });
      binds.push(x.bind); body += x.html;
    }
    body += '</div>';
  }
  if (noTool) body = `<div class="box" style="margin:8px 10px"><p class="muted-p" style="margin:0">Inserted into the G-code between operations. Pause = M0 (the machine stops until you press Resume), Optional stop = M1 (only stops if the controller's optional-stop switch is on), Message = shown on the controller screen, Custom code = your own lines, exactly as typed. It cuts nothing and uses no tool.</p></div>` + body;
  let tapWarn = op.type === 'tap' && op.params.tapMode === 'Rigid' && POSTS[state.post.post] && POSTS[state.post.post].cycles === false
    ? `<div class="warns"><div class="warn-line">${icon('warn', 14)}<span>Your controller can't do rigid tapping (no synchronized spindle). Switch to "Floating holder" with a tension/compression tap holder, or use a thread mill.</span></div></div>` : '';
  // Taps need a slow spindle (feed = rpm × pitch). Most router spindles can't turn slow enough.
  if (op.type === 'tap' && tool) {
    const L = state.machine.limits || {}, pitch = Number(tool.pitch) || 1, D = Number(tool.diameter) || 6;
    const ideal = Math.round((8 * 1000) / (Math.PI * D)), rpm = Number(op.feeds?.rpm) || 0, feed = rpm * pitch;
    const maxZ = Number(L.maxFeedZ) || Infinity;
    if ((L.minRPM && L.minRPM > ideal * 2) || feed > maxZ)
      tapWarn += `<div class="warns"><div class="warn-line">${icon('warn', 14)}<span>Your spindle can't turn slow enough to tap: this tap wants about ${ideal} rpm, but the slowest speed is ${L.minRPM || rpm} rpm${feed > maxZ ? `, which would need a ${Math.round(feed)} mm/min feed (machine max ${maxZ})` : ''}. Use <b>Thread mill</b> on a router, or a machine with a slow spindle.</span></div></div>`;
  }
  const needS = Number(op.stickoutNeeded) || 0, haveS = tool ? holderGeom(tool).stickout : 0;
  const stickBtn = tool && needS > haveS + 1e-6
    ? `<div class="warns"><div class="warn-line">${icon('warn', 14)}<span>This cut needs about ${Math.ceil(needS + 2)} mm of tool sticking out of the holder (now ${haveS.toFixed(0)} mm).</span></div><div style="padding:4px 0"><button class="primary" id="setStick">Set stickout to ${Math.ceil(needS + 2)} mm</button></div></div>` : '';
  const st = op.stats;
  const info = noTool ? '' : op.status === 'ok' && st ? `<div class="box"><h4>TOOLPATH</h4>
      <div class="stat"><span>Moves</span><span>${st.moves.toLocaleString()}</span></div>
      <div class="stat"><span>Cutting length</span><span>${(st.cutLength / 1000).toFixed(2)} m</span></div>
      <div class="stat"><span>Est. machining time</span><span>${fmtTime(st.seconds)}</span></div>
      <div class="stat"><span>Stepover / stepdown used</span><span>${st.resolved.stepover.toFixed(2)} / ${st.resolved.stepdown.toFixed(2)} mm</span></div>
      <div class="stat"><span>Z range</span><span>${st.bounds.min[2].toFixed(2)} → ${st.bounds.max[2].toFixed(2)}</span></div>
      <div class="stat"><span>Computed in</span><span>${st.ms} ms @ ${st.resolved.resolution.toFixed(3)} mm grid</span></div></div>`
    : op.status === 'error' ? `<div class="box"><div class="err-line">${esc(op.error)}</div></div>`
      : op.status === 'running' ? '<div class="box">Generating…</div>' : '<div class="box" style="color:var(--muted)">Not generated yet.</div>';
  const warns = (op.warnings || []).length ? `<div class="warns">${op.warnings.map(w => `<div class="warn-line">${icon('warn', 14)}<span>${esc(w)}</span></div>`).join('')}</div>` : '';
  const reason = op.reason ? `<div class="reason"><b>AI:</b> ${esc(op.reason)}</div>` : '';
  const help = HELP[op.type] ? `<details class="help"><summary>${icon('chat', 13)}What is ${esc(def.name)}?</summary><p>${esc(HELP[op.type])}</p></details>` : '';
  P.innerHTML = `<div class="panel-head">OPERATION · ${esc(def.group)}</div>
    <div class="props-title">${icon(def.icon, 20)}<input id="opName" value="${esc(op.name)}" /></div>
    <div class="tabs">${tabs.map(t => `<div class="tab ${t === tab ? 'on' : ''}" data-t="${t}">${t}</div>`).join('')}</div>
    <div class="props-body">${help}${body}${reason}${info}${warns}${tapWarn}${stickBtn}</div>
    <div class="props-actions">${noTool ? '' : `<button class="primary" id="genOne">${icon('generate', 15)}Generate</button>`}${noTool ? '' : `<button id="simOne" title="Simulates this operation starting from the stock left by the operations before it">${icon('simulate', 15)}Simulate this</button><button id="aiOne" title="Ask AI to review and tune this operation">${icon('ai', 15)}AI tune</button>`}</div>`;
  binds.forEach(b => b(P));
  P.querySelectorAll('.tab').forEach(t => t.onclick = () => { propTab[op.id] = t.dataset.t; renderProps(); });
  P.querySelector('#opName').onchange = e => { op.name = e.target.value; renderTree(); persistSoon(); };
  const ss_ = P.querySelector('#setStick'); if (ss_) ss_.onclick = () => setStickout(tool, Math.ceil(needS + 2));
  if (P.querySelector('#genOne')) P.querySelector('#genOne').onclick = async () => {
    const b = P.querySelector('#genOne'); b.disabled = true; b.innerHTML = '<span class="spinner"></span>Generating…';
    await generateOp(op);
    if (state.ops.every(o => o.visible === false || usableForPost(o))) autoResult();
    if (op.status === 'ok' && op.stats) toast(`✓ ${op.name} regenerated · ${op.stats.moves.toLocaleString()} moves · ${fmtTime(op.stats.seconds)}`, 'ok');
  };
  if (P.querySelector('#simOne')) P.querySelector('#simOne').onclick = () => startSim([op]);
  if (P.querySelector('#aiOne')) P.querySelector('#aiOne').onclick = () => { toggleChat(true); sendChat(`Review the operation "${op.name}" (id ${op.id}) for my machine and material and tune its parameters/feeds if it would improve it. Explain briefly.`); };
  const ft = P.querySelector('#f_tool');
  if (ft) ft.onchange = () => { op.toolId = ft.value; op.feeds = autoFeeds(op, toolById(op.toolId)); op.feedsAuto = true; invalidate(op); viewer.setTool(toolById(op.toolId), spindleOf()); renderProps(); renderTree(); };
  const cf = P.querySelector('#calcFeeds');
  if (cf) cf.onclick = () => { op.feeds = autoFeeds(op, tool); op.feedsAuto = true; invalidate(op); renderProps(); };
  P.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => startPick(op, b.dataset.pick));
  P.querySelectorAll('[data-pickclr]').forEach(b => b.onclick = () => { op.params[b.dataset.pickclr] = []; invalidate(op); renderProps(); renderMarkers(); });
  P.querySelectorAll('.pts-edit').forEach(ta => ta.onchange = () => {
    const sb = stockBox();
    const pts = ta.value.split(/\n+/).map(l => l.split(/[,;\s]+/).filter(Boolean).map(Number)).filter(v => v.length >= 2 && v.every(isFinite)).map(v => [v[0], v[1], v[2] ?? sb?.zmax ?? 0]);
    op.params[ta.dataset.ptkey] = pts; invalidate(op); renderMarkers();
  });
  const rc = P.querySelector('#rateCut'); if (rc) rc.onclick = () => openRateCut(op);
}

function invalidate(op) {
  op.status = 'pending'; persistSoon();
  clearTimeout(op._t);
  if (op.moves) op._t = setTimeout(() => generateOp(op), 350); // live regenerate like Fusion's "OK"
}

const lenIn = (id, v, extra = '') => `<div class="unit"><input id="${id}" value="${esc(v === null || v === undefined ? '' : posFmt(v))}" inputmode="text" title="In mm. You can also type 12 in or 1/2&quot;" ${extra}/><span>mm</span></div>`;
// The outline of the part from above, for the map (worked out once per part)
let outlineOf = { v: -1, loops: null };
function partOutline() {
  if (outlineOf.v !== modelVersion) { let loops = null; try { const g = state.part.geometry.attributes.position.array; loops = sliceAbove(g, state.part.bounds.zmin + 1e-3).map(toMM).filter(l => l.length > 2); if (loops.reduce((n, l) => n + l.length, 0) > 6000) loops = null; } catch { /* the box will do */ } outlineOf = { v: modelVersion, loops }; }
  return outlineOf.loops;
}
const fitNote = () => {
  const s = state.stock, b = state.part?.bounds; if (!b || s.mode !== 'fixed') return '';
  const [fx, fy] = freeRoom(b, s), h = Number(s.fixed[2]) - (b.zmax - b.zmin) - (Number(s.top) || 0), out = [];
  if (fx < -0.01 || fy < -0.01) { const turned = s.fixed[0] - (b.ymax - b.ymin) >= 0 && s.fixed[1] - (b.xmax - b.xmin) >= 0; out.push(`The part is ${[fx < -0.01 ? `${posFmt(-fx)} mm too long in X` : '', fy < -0.01 ? `${posFmt(-fy)} mm too long in Y` : ''].filter(Boolean).join(' and ')} for this stock.${turned ? ' It fits when you turn it 90°.' : ''}`); }
  if (h < -0.01) out.push(`The stock is ${posFmt(-h)} mm too thin.`);
  return out.join(' ');
};
const stockSection = () => {
  const s = state.stock, b = state.part?.bounds, m = stockMargins(), fixed = s.mode === 'fixed', where = fixed && b ? anchorOf(b, s) : null, below = m ? b.zmin - stockBox().zmin : 0, gap = Number(state.settings.edgeGap ?? 5), note = fitNote();
  const thk = b ? `<div class="fields" style="padding:6px 0 0"><label>Real thickness<small>Measured — updates every operation</small></label><div style="display:flex;gap:4px"><div class="unit" style="flex:1"><input id="sThk" value="${stockThickness().toFixed(2)}" /><span>mm</span></div><button id="sThkGo" title="Apply and regenerate">${icon('check', 14)}</button></div></div>` : '';
  const material = `<div class="fields" style="padding:0 0 6px"><label>Material</label><select id="sMat">${Object.keys(MATERIALS).map(m => `<option ${m === state.material ? 'selected' : ''}>${m}</option>`).join('')}</select></div>`;
  if (b && setupIndex() > 0 && s.same) { // the block of the setup before: nothing to fill in again
    const sb = stockBox(), before = state.setups[setupIndex() - 1].name;
    return `<div class="box"><h4>2 · STOCK</h4>${material}
      <div class="same-block">${icon('check', 16)}<div><b>The same block as ${esc(before)}</b><small>It turns over with the part, and what the earlier setups cut is already gone.</small></div></div>
      <div class="stat"><span>Block</span><span>${posFmt(sb.xmax - sb.xmin)} × ${posFmt(sb.ymax - sb.ymin)} × ${posFmt(sb.zmax - sb.zmin)} mm</span></div>
      <div class="stat"><span>Above / below the part</span><span>${posFmt(s.top)} / ${posFmt(below)} mm</span></div>
      ${zeroAbove() ? `<p class="warn-line">The top here is already cut ${posFmt(zeroAbove())} mm lower than the block was, but Z zero is still the block’s original top. Zeroing on the part now would make the tool go ${posFmt(zeroAbove())} mm too deep.</p><button class="primary" id="zeroPart">Put the zero on the part</button>` : ''}
      <label class="only-piece"><input type="checkbox" id="sOnly" ${s.only ? 'checked' : ''} /><span><b>I removed the tabs and loose stock</b><small>For when the part was cut out of a bigger piece. Leaves just the part and anything still attached to it. This only changes the picture and the toolpaths: cut the tabs and take the loose stock off the machine yourself.</small></span></label>
      <button class="ghost link" id="sOwn">Use different stock for this setup</button></div>`;
  }
  return `<div class="box"><h4>2 · STOCK</h4>${material}
    <div class="seg wide-seg" role="group" aria-label="Stock"><button type="button" data-mode="fixed" class="${fixed ? 'on' : ''}" aria-pressed="${fixed}">My plate or block</button><button type="button" data-mode="offset" class="${fixed ? '' : 'on'}" aria-pressed="${!fixed}">A bit around the part</button></div>
    ${fixed ? `<div class="dims"><label>X${lenIn('sW', s.fixed[0])}</label><label>Y${lenIn('sL', s.fixed[1])}</label><label>Thick${lenIn('sH', s.fixed[2])}</label><button class="ghost" id="sSwap" title="Turn the stock 90° (swap X and Y)">${icon('flip', 15)}</button></div>`
      : Array.isArray(s.sides) ? `<div class="dims four">${['Left', 'Right', 'Front', 'Back'].map((n, i) => `<label>${n}${lenIn('sS' + i, s.sides[i])}</label>`).join('')}</div><button class="ghost link" id="sSame">The same on every side</button>`
        : `<div class="dims"><label>Every side${lenIn('sSide', s.side)}</label><button class="ghost link" id="sDiff">Different per side</button></div>`}
    ${b ? `<div class="dims"><label>Above the part${lenIn('sTop', s.top)}</label><label>Below the part${lenIn('sBot', below)}</label></div>` : ''}
    ${b ? `<div id="plateMap" class="plate-host"></div>` : ''}
    ${fixed && b ? `<div class="where"><div class="nine" role="group" aria-label="Where the part sits in the stock">${['back', 'center', 'front'].map(y => ['left', 'center', 'right'].map(x => `<button type="button" data-at="${x},${y}" class="${where[0] === x && where[1] === y ? 'on' : ''}" title="${[y === 'center' ? '' : y, x === 'center' ? '' : x].filter(Boolean).join(' ') || 'middle'}" aria-label="${[y, x].join(' ')}"></button>`).join('')).join('')}</div>
      <div class="where-r"><b>Part in the stock</b><small>Click a spot, drag the part on the map, or type the distances.</small><label class="gap">Kept from the edge${lenIn('sGap', gap)}</label></div></div>
      <div class="dims four">${['left', 'right', 'front', 'back'].map(k => `<label>${k[0].toUpperCase() + k.slice(1)}${lenIn('m_' + k, m[k], `data-m="${k}"`)}</label>`).join('')}</div>
      <div class="row-btns"><button id="partDrag" class="${setupEdit?.partMode ? 'primary' : ''}" aria-pressed="${!!setupEdit?.partMode}">${icon('pick', 14)}Drag in 3D</button></div>` : ''}
    ${thk}<p class="bad-txt fit-note" id="fitNote" ${note ? '' : 'hidden'}>${esc(note)}</p></div>`;
};
// The vise of this setup: which one, how it grips, and whether that works
const VISE_FIELDS = [['grip', 'Holds the stock', 'mm of its height'], ['shift', 'Moved along the jaws', '0 = in the middle'], ['base', 'Table to vise bed', 'measure your vise']], VISE_SIZE = [['jawWidth', 'Jaw width'], ['jawHeight', 'Jaw height'], ['jawDepth', 'Jaw thickness'], ['opening', 'Opens up to']];
function viseState() {
  const v = activeSetup()?.vise, sb = v && stockBox(), b = state.part?.bounds; if (!sb || !b) return null;
  const cutter = cutterNow(), room = cutter + (Number(state.settings.fixtureClearance) || 3), m = stockMargins(), sides = v.axis === 'x' ? [m.left, m.right] : [m.front, m.back];
  // stock has to come off beside the part, close enough to a jaw for the cutter to get there
  const near = !leftNow()?.outside && sides.some(d => d > 0.05 && d < room);
  return checkVise(v, { stock: sb, part: b, lowestSideCut: near ? b.zmin : null, throughBottom: (state.summary?.holes || []).some(h => h.through) && state.ops.some(o => (o.type === 'drill' ? b.zmin - sb.zmin < 2 : ['bore', 'circular'].includes(o.type) && b.zmin - sb.zmin < 0.3) && !o.params?.spotOnly), cutter });
}
function viseCard() {
  const v = activeSetup()?.vise; if (!v) return '';
  const st = viseState(), field = ([k, t, h]) => `<label>${t}${h ? `<small>${h}</small>` : ''}</label><div class="unit"><input data-vise="${k}" value="${esc(posFmt(+v[k]))}" /><span>mm</span></div>`;
  return `<div class="fx-card sel"><div class="fx-top"><i class="fx-dot vise"></i><b style="flex:1">Vise</b><button class="ghost" id="viseDel" title="Remove the vise">${icon('trash', 14)}</button></div>
    <div class="fields" style="padding:6px 0 0"><select data-vise="size" aria-label="Which vise" style="grid-column:1/-1">${Object.entries(VISES).map(([k, x]) => `<option value="${k}" ${k === v.size ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}<option value="custom" ${v.size === 'custom' ? 'selected' : ''}>My own sizes</option></select>
      <label>Jaws press on the</label><select data-vise="axis"><option value="y" ${v.axis === 'y' ? 'selected' : ''}>front and back</option><option value="x" ${v.axis === 'x' ? 'selected' : ''}>left and right</option></select>
      ${[...VISE_FIELDS, ...(v.size === 'custom' ? VISE_SIZE : [])].map(field).join('')}</div>
    ${(st?.items || []).map(i => `<div class="chk-line ${i.kind}">${i.kind === 'ok' ? '✓' : i.kind === 'warn' ? '⚠' : '✗'} ${esc(i.text)}</div>`).join('')}</div>`;
}
const fixtureSection = () => {
  const list = state.fixtures || [], sel = setupEdit?.sel ?? null, zone = f => f.kind === 'keep-out';
  return `<div class="box"><h4>5 · VISE, CLAMPS AND KEEP-OUT ZONES</h4>
    <div class="row-btns">${Object.entries(PRESETS).map(([k, p]) => `<button data-add="${k}">${icon('plus', 13)}${p.label}</button>`).join('')}${activeSetup()?.vise ? '' : `<button data-add="vise">${icon('plus', 13)}Vise</button>`}<button id="fxDraw" class="${setupEdit?.draw ? 'primary' : ''}" title="Then drag a rectangle on the stock in the 3D view">${icon('edit', 13)}Draw keep-out</button></div>
    ${viseCard()}
    ${list.map((f, i) => { const c = setupEdit?.clash(f); return `<div class="fx-card ${i === sel ? 'sel' : ''} ${f.enabled === false ? 'off' : ''}"><div class="fx-top" data-fxsel="${i}"><i class="fx-dot ${zone(f) ? 'zone' : ''}"></i><input data-fx="${i}" data-k="name" value="${esc(f.name)}" aria-label="Name" />
        <span class="fx-clash ${c ? 'bad-txt' : ''}" data-clash="${i}">${c === 'part' ? 'on the part' : c ? 'in the way' : ''}</span><button class="ghost" data-fxeye="${i}" title="${f.enabled === false ? 'Use it again' : 'Switch it off'}">${icon(f.enabled === false ? 'eyeOff' : 'eye', 14)}</button><button class="ghost" data-fxcopy="${i}" title="Copy (Ctrl + D)">${icon('copy', 14)}</button><button class="ghost" data-fxdel="${i}" title="Remove (Delete)">${icon('trash', 14)}</button></div>
      ${i === sel ? `<div class="dims five">${['x', 'y', 'w', 'l', ...(zone(f) ? [] : ['h'])].map(k => `<label>${{ x: 'X', y: 'Y', w: 'Width', l: 'Depth', h: 'Height' }[k]}<input data-fx="${i}" data-k="${k}" value="${esc(posFmt(+f[k]))}" /></label>`).join('')}</div>
        <div class="row-btns"><button class="ghost link" data-fxturn="${i}">Turn 90°</button><button class="ghost link" data-fxkind="${i}">Make it a ${zone(f) ? 'clamp' : 'keep-out zone'}</button></div>` : ''}</div>`; }).join('') || (activeSetup()?.vise ? '' : '<p class="muted-p" style="margin-top:8px">None yet. Add a vise, or a clamp and drag it where it really sits: every toolpath stays clear of it.</p>')}
    <label class="only-piece"><input type="checkbox" id="sHeld" ${activeSetup()?.held ? 'checked' : ''} /><span><b>The part itself is held down</b><small>With tape, glue, screws or vacuum under it. Then you get no warning when it is cut out of the stock.</small></span></label>
    ${list.length ? '<p class="muted-p" style="margin:8px 0 0">Drag them in the 3D view or on the map. Pull the white dots to change the size. Arrow keys move by 1 mm, and Shift gives finer steps.</p>' : ''}</div>`;
};
const jobToolsSection = () => {
  const t = pickedTools(), r = state.rules, line = [t ? `Only ${[...t].map(id => toolById(id)).filter(Boolean).map(x => `T${x.number}`).join(', ')}` : 'Any tool in your library', r.spotLast ? 'spotting last' : '', r.keepOrder ? 'your own order' : ''].filter(Boolean).join(' · ');
  return `<div class="box job-rules"><h4>RULES FOR THIS JOB</h4><div class="stat"><span>${esc(line)}</span>${t || r.spotLast || r.keepOrder ? '<button class="ghost link" id="rulesClear">Clear</button>' : ''}</div></div>`;
};
// Numbers that change while something is dragged; the panel itself is drawn again when the mouse is let go
function liveSetup() {
  const m = stockMargins(), put = (el, v) => { if (el && document.activeElement !== el) el.value = posFmt(v); };
  if (m) for (const k of Object.keys(m)) put($('#m_' + k), m[k]);
  document.querySelectorAll('[data-fx]').forEach(el => { const f = state.fixtures[+el.dataset.fx], k = el.dataset.k; if (f && k !== 'name') put(el, +f[k]); });
  document.querySelectorAll('[data-clash]').forEach(el => { const f = state.fixtures[+el.dataset.clash], c = f && setupEdit.clash(f); el.textContent = c === 'part' ? 'on the part' : c ? 'in the way' : ''; el.classList.toggle('bad-txt', !!c); });
  setupEdit.redrawMap?.();
}
function renderSetupProps(P) {
  const s = state.stock, b = state.part?.bounds, sb = stockBox(), scroll = P.querySelector('.props-body')?.scrollTop || 0;
  const sum = state.summary;
  P.innerHTML = `<div class="panel-head">SETUP</div><div class="props-body setup-body">
    ${state.part ? `<div class="box"><h4>1 · PART</h4>
      <div class="part-line"><b title="${esc(state.part.name)}">${esc(state.part.name)}</b><span>${posFmt(b.xmax - b.xmin)} × ${posFmt(b.ymax - b.ymin)} × ${posFmt(b.zmax - b.zmin)} mm</span></div>
      <div class="big-btns"><button data-turn="z,90" title="Turn it a quarter on the table (around Z)">${icon('generate', 15)}Turn 90°</button><button data-turn="y,180" title="Turn it over, left to right (around Y)">${icon('flip', 15)}Flip over</button><button data-turn="x,90" title="Tip it a quarter towards the back or front (around X)">Tip X 90°</button><button data-turn="y,90" title="Tip it a quarter sideways (around Y)">Tip Y 90°</button></div></div>`
      : `<div class="box">No part loaded. <button id="impBtn" class="primary" style="margin-top:8px">${icon('upload', 15)}Import part</button></div>`}
    ${stockSection()}
    ${positionBoxHtml()}
    <div class="box"><h4>4 · ZERO POINT</h4><div class="fields" style="padding:0">
      <label>Work origin is on<small>${onPart() ? topNow() !== null && zeroOnTop() ? 'Zero on that corner of the part, and on its top as it is now' : 'Zero where that corner of the finished part should be' : 'Zero on a corner or the centre of the stock'}</small></label>${originToggle()}
      <label>Work origin</label><div style="display:flex;gap:4px"><select id="sWcs" style="flex:1;min-width:0">${Object.keys(ZERO_SPOTS).map(w => `<option value="${w}" ${w === s.wcs ? 'selected' : ''}>${ZERO_SPOTS[w].label}</option>`).join('')}</select><button id="zeroBtn" title="Zero-point wizard">${icon('pick', 14)}</button></div>
      <label>Work offset<small>Which G54–G59 this setup uses</small></label><select id="sOffset">${WORK_OFFSETS.map(w => `<option ${w === (activeSetup()?.workOffset || 'G54') ? 'selected' : ''}>${w}</option>`).join('')}</select>
    </div></div>
    ${state.part ? fixtureSection() : ''}
    <details class="box more" ${state._setupMore ? 'open' : ''}><summary>More: coolant, job rules, file units, times</summary>
    <div class="fields" style="padding:6px 0">
      <label>Coolant<small>For every operation without its own</small></label><select id="sCool"><option value="">As the machine (${esc(state.machine.coolant || 'off')})</option>${COOLANTS.map(c => `<option value="${c}" ${c === activeSetup()?.coolant ? 'selected' : ''}>${COOLANT_NAMES[c]}</option>`).join('')}</select>
    </div>
    ${state.part ? jobToolsSection() : ''}
    ${state.part ? `<div class="box"><h4>PART FILE</h4>
      <div class="stat"><span>Stock</span><span>${(sb.xmax - sb.xmin).toFixed(2)} × ${(sb.ymax - sb.ymin).toFixed(2)} × ${(sb.zmax - sb.zmin).toFixed(2)} mm</span></div>
      <div class="stat"><span>Triangles</span><span>${(state.part.geometry.attributes.position.count / 3).toLocaleString()}</span></div>
      <div class="fields" style="padding:8px 0 0">
        <label>File units</label><select id="pUnits">${Object.keys(UNIT_SCALE).map(u => `<option ${u === state.part.units ? 'selected' : ''}>${u}</option>`).join('')}</select>
        <label>File up axis</label><select id="pUp"><option ${state.part.upAxis === 'Z' ? 'selected' : ''}>Z</option><option ${state.part.upAxis === 'Y' ? 'selected' : ''}>Y</option></select>
      </div>
    </div>
    <div class="box"><h4>FEATURE RECOGNITION</h4>${sum ? `
      <div class="stat"><span>Holes</span><span>${sum.holes.length ? sum.holes.map(h => 'Ø' + h.diameter).slice(0, 8).join(', ') + (sum.holes.length > 8 ? '…' : '') : 'none'}</span></div>
      <div class="stat"><span>Flat levels (Z)</span><span>${sum.flatLevels.map(f => f.z).slice(0, 6).join(', ') || 'none'}</span></div>
      <div class="stat"><span>Enclosed pockets</span><span>${sum.enclosedPockets.length}</span></div>
      <div class="stat"><span>Steep / freeform area</span><span>${sum.steepAreaPercent}% / ${sum.freeformAreaPercent}%</span></div>
      <div class="stat"><span>Material to remove</span><span>${(sum.approxRemovalVolume_mm3 / 1000).toFixed(1)} cm³</span></div>` : '<div style="color:var(--muted)">Analysing…</div>'}
    </div>` : ''}
  ${(() => { const t = totalTime(), all = state.setups?.length > 1 ? allSetupsTime() : null; return t.ops || all?.any ? `<div class="box" ><h4>PROGRAM</h4><div class="stat"><span>${all ? 'This setup' : 'Total cycle time'}</span><b class="ct">${t.ops ? fmtTime(t.seconds) : '—'}</b></div>${all ? `<div class="stat"><span>All setups</span><b class="ct">${Math.round(all.seconds / 60)} min</b></div>${all.per.map(x => `<div class="stat"><span>${esc(x.su.name)}</span><span>${x.seconds == null ? '—' : fmtTime(x.seconds)}</span></div>`).join('')}` : ''}<div class="stat"><span>Operations</span><span>${t.ops}</span></div><div class="stat"><span>Tool changes</span><span>${t.toolChanges}</span></div><button id="simAllBtn" style="margin-top:8px;width:100%;justify-content:center">${icon('simulate', 15)}Simulate all</button></div>` : ''; })()}
    </details>
  </div>
  <div class="props-actions"><button class="primary" id="planBtn">${icon('ai', 15)}Generate AI toolpaths</button>${state.part ? `<button class="danger-ghost" id="clearBtn" title="Delete this setup">${icon('trash', 15)}</button>` : ''}</div>`;
  P.querySelector('.props-body').scrollTop = scroll;
  // a length: mm, inches or a fraction. What can't be read puts the old value back
  const len = (id, fn, min = 0) => { const el = P.querySelector(id); if (el) el.onchange = () => { const v = parseLen(el.value); if (v === null || v < min) { toast(v === null ? 'Type a size like 25, 12 in or 1/2"' : `It has to be at least ${min} mm`, 'warn'); return renderProps(); } fn(v); setupChanged(true); }; };
  const on = (id, fn) => { const el = P.querySelector(id); if (el) el.onchange = () => { fn(el.value); setupChanged(true); }; };
  on('#sMat', v => { state.material = v; });
  P.querySelectorAll('[data-mode]').forEach(x => x.onclick = () => {
    if (s.mode === x.dataset.mode) return;
    if (x.dataset.mode === 'fixed' && sb && b) { s.fixed = [sb.xmax - sb.xmin, sb.ymax - sb.ymin, sb.zmax - sb.zmin].map(v => +v.toFixed(2)); const m = stockMargins(); s.at = [m.left, m.front]; } // starts as what is there now
    s.mode = x.dataset.mode; setupChanged(true);
  });
  len('#sSide', v => { s.side = v; }); for (const i of [0, 1, 2, 3]) len('#sS' + i, v => { s.sides[i] = v; });
  const act = (id, fn) => { const el = P.querySelector(id); if (el) el.onclick = fn; };
  act('#sDiff', () => { s.sides = [0, 0, 0, 0].fill(Number(s.side) || 0); renderProps(); }); act('#sSame', () => { s.side = Math.max(...s.sides); s.sides = null; setupChanged(true); });
  const size = (id, i) => len(id, v => { const w = i < 2 && b ? anchorOf(b, s)[i] : null, m = stockMargins(); s.fixed[i] = v; if (i < 2 && s.at && b) { const free = freeRoom(b, s)[i], hi = i ? m?.back : m?.right; s.at = s.at.map((a, k) => k !== i ? a : w === 'center' || free < 0 ? null : w === 'right' || w === 'back' ? Math.max(0, free - hi) : Math.min(a ?? free / 2, free)); if (s.at.every(a => a === null)) s.at = null; } }, 0.1);
  size('#sW', 0); size('#sL', 1); size('#sH', 2);
  act('#sSwap', () => { s.fixed = [s.fixed[1], s.fixed[0], s.fixed[2]]; s.at = null; setupChanged(true); });
  len('#sTop', v => { s.top = v; }, -1e6); len('#sBot', v => { if (s.mode === 'fixed') s.top = +(s.fixed[2] - (b.zmax - b.zmin) - v).toFixed(3); else s.bottom = v; });
  len('#sGap', v => { state.settings.edgeGap = v; if (b) { const w = anchorOf(b, s); if (w.some(x => x !== 'center')) s.at = anchorAt(b, s, ...w, v); } });
  P.querySelectorAll('[data-at]').forEach(x => x.onclick = () => { s.at = anchorAt(b, s, ...x.dataset.at.split(','), Number(state.settings.edgeGap ?? 5)); setupChanged(true); });
  P.querySelectorAll('[data-m]').forEach(el => el.onchange = () => {
    const v = parseLen(el.value); if (v === null) return renderProps();
    const k = el.dataset.m, i = k === 'left' || k === 'right' ? 0 : 1, free = freeRoom(b, s), at = [s.at?.[0] ?? free[0] / 2, s.at?.[1] ?? free[1] / 2]; at[i] = k === 'left' || k === 'front' ? v : free[i] - v;
    if (at[i] < 0 || at[i] > free[i] + 1e-6) toast(`There is only ${posFmt(Math.max(0, free[i]))} mm of room in ${i ? 'Y' : 'X'}`, 'warn'); at[i] = Math.max(0, Math.min(Math.max(0, free[i]), at[i])); s.at = at; setupChanged(true);
  });
  act('#partDrag', () => { const on = !setupEdit.partMode; if (movePartOn) setMovePart(false); setupEdit.draw = false; setupEdit.partMode = on; renderProps(); });
  { const only = P.querySelector('#sOnly'); if (only) only.onchange = async () => {
    const st = state.stock, su = activeSetup(); st.only = only.checked; if (!st.only) { delete st.only; delete st.piece; syncBlock(); return setupChanged(true); }
    let r = null; busy('Looking for loose stock…');
    try { await ensureEarlier(); if (activeSetup() === su) r = await findPiece(); } catch (e) { console.warn(e); } finally { busy(null); }
    if (r === 'gone') { toast(`Left out the tabs and loose stock. The stock is now ${posFmt(st.fixed[0])} × ${posFmt(st.fixed[1])} × ${posFmt(st.fixed[2])} mm, and the zero point is on that piece`, 'ok'); return setupChanged(true); }
    delete st.only; delete st.piece; syncBlock(); refreshScene(); renderProps();
    toast(r ? 'Nothing is loose: more than tabs still holds the part to the block. Cut all the way round it in the setup before, then try again' : 'The setups before this one have no toolpaths yet, so nothing is loose', 'warn');
  }; }
  act('#sOwn', () => { state.stock.same = false; delete state.stock.only; delete state.stock.piece; setupChanged(); });
  { const more = P.querySelector('details.more'); if (more) more.ontoggle = () => { state._setupMore = more.open; }; }
  act('#rulesClear', () => { state.rules = NO_RULES(); persistSoon(); renderProps(); });
  const map = P.querySelector('#plateMap'); if (map) setupEdit.bindMap(map, partOutline());
  P.querySelectorAll('[data-add]').forEach(x => x.onclick = () => addFixture(x.dataset.add));
  act('#fxDraw', () => { if (movePartOn) setMovePart(false); setupEdit.partMode = false; setupEdit.draw = !setupEdit.draw; renderProps(); if (setupEdit.draw) toast('Drag a rectangle on the stock in the 3D view'); });
  P.querySelectorAll('[data-fxsel]').forEach(x => x.onclick = e => { if (!e.target.closest('input, button')) setupEdit.pick(setupEdit.sel === +x.dataset.fxsel ? null : +x.dataset.fxsel); });
  P.querySelectorAll('[data-fxeye]').forEach(x => x.onclick = () => { const f = state.fixtures[+x.dataset.fxeye]; f.enabled = f.enabled === false; fixturesChanged(true); });
  P.querySelectorAll('[data-fxcopy]').forEach(x => x.onclick = () => setupEdit.copy(+x.dataset.fxcopy));
  P.querySelectorAll('[data-fxturn]').forEach(x => x.onclick = () => { const f = state.fixtures[+x.dataset.fxturn], cx = +f.x + f.w / 2, cy = +f.y + f.l / 2; [f.w, f.l] = [f.l, f.w]; f.x = +(cx - f.w / 2).toFixed(2); f.y = +(cy - f.l / 2).toFixed(2); fixturesChanged(true); });
  P.querySelector('#viseDel')?.addEventListener('click', () => { activeSetup().vise = null; fixturesChanged(true); });
  P.querySelectorAll('[data-vise]').forEach(el => el.onchange = () => {
    const v = activeSetup().vise, k = el.dataset.vise; if (!v) return;
    if (k === 'size') { const { label, ...dims } = VISES[el.value] || {}; Object.assign(v, dims, { size: el.value }); }
    else if (k === 'axis') v.axis = el.value;
    else { const n = Number(String(el.value).replace(',', '.')); if (!Number.isFinite(n)) return renderProps(); v[k] = n; }
    activeSetup().vise = cleanVise(v) || v; fixturesChanged(true);
  });
  P.querySelector('#sHeld')?.addEventListener('change', e => setHeld(e.target.checked));
  P.querySelectorAll('[data-fxkind]').forEach(x => x.onclick = () => { const f = state.fixtures[+x.dataset.fxkind]; f.kind = f.kind === 'keep-out' ? 'clamp' : 'keep-out'; if (f.kind === 'clamp' && !(f.h > 0)) f.h = 12; fixturesChanged(true); });
  on('#sWcs', v => { s.wcs = v; });
  bindOriginToggle(P, renderProps);
  P.querySelector('#zeroPart')?.addEventListener('click', () => P.querySelector('.seg [data-on=part]').click());
  { const so = P.querySelector('#sOffset'); if (so) so.onchange = () => {
    const su = activeSetup(); if (!su) return;
    const clash = state.setups.find(x => x !== su && x.workOffset === so.value);
    su.workOffset = so.value; persistSoon(); renderTree();
    if (clash) toast(`${clash.name} also uses ${so.value} — give each setup its own work offset`, 'warn');
  }; }
  P.querySelector('#sCool').onchange = e => setCoolant(e.target.value);
  const zb = P.querySelector('#zeroBtn'); if (zb) zb.onclick = openZeroWizard;
  const tg = P.querySelector('#sThkGo'); if (tg) tg.onclick = async () => {
    const t = parseLen(P.querySelector('#sThk').value), partH = state.part.bounds.zmax - state.part.bounds.zmin;
    if (!(t >= partH - 1e-6)) return toast(`Stock must be at least the part height (${partH.toFixed(2)} mm)`, 'warn');
    applyThickness(t); await generateAll();
  };
  P.querySelectorAll('[data-fx]').forEach(el => el.onchange = () => {
    const fx = state.fixtures[+el.dataset.fx], k = el.dataset.k; if (!fx) return;
    if (k === 'name') { fx.name = cleanName(el.value, 40) || fx.name; return persistSoon(); }
    const v = parseLen(el.value); if (v === null || (k !== 'x' && k !== 'y' && v <= 0)) { toast('Type a size like 25, 1 in or 1/2"', 'warn'); return renderProps(); }
    fx[k] = v; fixturesChanged(true);
  });
  P.querySelectorAll('[data-fxdel]').forEach(b => b.onclick = () => { state.fixtures.splice(+b.dataset.fxdel, 1); setupEdit.sel = null; fixturesChanged(true); });
  const pu = P.querySelector('#pUnits'); if (pu) pu.onchange = () => reorientPart({ units: pu.value });
  const pup = P.querySelector('#pUp'); if (pup) pup.onchange = () => reorientPart({ upAxis: pup.value });
  P.querySelectorAll('[data-turn]').forEach(b => b.onclick = () => { const [axis, deg] = b.dataset.turn.split(','); reorientPart({ rotation: turned(state.part.rotation, axis, Number(deg)) }); });
  const ib = P.querySelector('#impBtn'); if (ib) ib.onclick = importPart;
  P.querySelector('#planBtn').onclick = openPlanDialog;
  const cb = P.querySelector('#clearBtn'); if (cb) cb.onclick = clearSetup;
  const sm = P.querySelector('#simAllBtn'); if (sm) sm.onclick = () => startSim();
  bindPositionBox(P);
}

// ---- position of the stock on the machine bed (per project)
const posFmt = v => String(Math.round(v * 100) / 100);
function positionBoxHtml() {
  if (!state.part) return '';
  const p = placementOf();
  return `<div class="box"><h4>3 · ON THE MACHINE</h4>
    <div class="big-btns"><button id="posCenter">${icon('pick', 15)}Center on the bed</button><button id="posMove" class="${movePartOn ? 'primary' : ''}" title="Drag the part on the bed in the 3D view">Drag it in 3D</button><button id="posCorner">Front-left corner</button></div>
    <div class="fields" style="padding:0">
      <label>X from front-left</label><div class="unit"><input id="posX" value="${posFmt(p[0])}" /><span>mm</span></div>
      <label>Y from front-left</label><div class="unit"><input id="posY" value="${posFmt(p[1])}" /><span>mm</span></div>
    </div>
    <p class="bad-txt" id="posWarn" style="margin:6px 0 0;font-size:12px">${esc(positionWarning())}</p>
    <p class="muted-p" style="margin:6px 0 0">Distance from the front-left corner of the machine’s travel to the stock’s front-left corner. Hold Shift while dragging for fine steps.</p></div>`;
}
function positionWarning() {
  const s = stockBox(); if (!s) return '';
  const e = state.machine.envelope, p = placementOf(), out = [];
  const w = s.xmax - s.xmin, l = s.ymax - s.ymin, tx = e.max[0] - e.min[0], ty = e.max[1] - e.min[1];
  if (p[0] < -1e-6 || p[0] + w > tx + 1e-6) out.push(`X (stock ${w.toFixed(0)} mm, travel ${tx.toFixed(0)} mm)`);
  if (p[1] < -1e-6 || p[1] + l > ty + 1e-6) out.push(`Y (stock ${l.toFixed(0)} mm, travel ${ty.toFixed(0)} mm)`);
  return out.length ? `The stock goes outside the machine’s travel in ${out.join(' and ')}.` : '';
}
function clampPlacement(x, y) {
  const s = stockBox(), e = state.machine.envelope; if (!s) return [x, y];
  const mx = Math.max(0, (e.max[0] - e.min[0]) - (s.xmax - s.xmin)), my = Math.max(0, (e.max[1] - e.min[1]) - (s.ymax - s.ymin));
  return [Math.min(Math.max(0, x), mx), Math.min(Math.max(0, y), my)];
}
function posUiRefresh() {
  const p = placementOf(), X = $('#posX'), Y = $('#posY'), W = $('#posWarn');
  if (X && document.activeElement !== X) X.value = posFmt(p[0]);
  if (Y && document.activeElement !== Y) Y.value = posFmt(p[1]);
  if (W) W.textContent = positionWarning();
}
function placementChanged() { posUiRefresh(); refreshScene(); persistSoon(); } // toolpaths are in part coordinates: only the machine moves, nothing to regenerate
function bindPositionBox(P) {
  const X = P.querySelector('#posX'), Y = P.querySelector('#posY'); if (!X) return;
  const apply = () => { const p = placementOf(); p[0] = Number(X.value) || 0; p[1] = Number(Y.value) || 0; placementChanged(); };
  X.onchange = Y.onchange = apply;
  P.querySelector('#posCenter').onclick = () => {
    const s = stockBox(), e = state.machine.envelope;
    state.placement = [Math.max(0, ((e.max[0] - e.min[0]) - (s.xmax - s.xmin)) / 2), Math.max(0, ((e.max[1] - e.min[1]) - (s.ymax - s.ymin)) / 2)];
    placementChanged();
  };
  P.querySelector('#posCorner').onclick = () => { state.placement = [0, 0]; placementChanged(); };
  P.querySelector('#posMove').onclick = () => { setMovePart(!movePartOn); renderProps(); };
}
function setMovePart(on) {
  if (on && setupEdit) { setupEdit.partMode = setupEdit.draw = false; setupEdit.pick(null); }
  movePartOn = !!(on && state.part);
  viewer.disableDrag();
  if (!movePartOn) return;
  if (!state.view.machine) { state.view.machine = true; refreshScene(); }
  const sb = stockBox();
  let p0 = null, start = null, raf = 0;
  viewer.enableDrag({
    planeZ: sb.zmin,
    hitTest(ray) {
      const b = stockBox(); if (!b) return false;
      viewer.setupGroup.updateWorldMatrix(true, false);
      const r = ray.ray.clone().applyMatrix4(viewer.setupGroup.matrixWorld.clone().invert());
      return !!r.intersectBox(new THREE.Box3(new THREE.Vector3(b.xmin, b.ymin, b.zmin), new THREE.Vector3(b.xmax, b.ymax, b.zmax)), new THREE.Vector3());
    },
    // The part stays put in the scene and the machine moves under it. To make it feel like the part is being
    // dragged across the bed, the camera moves with the machine: the bed looks still and the part follows the
    // mouse. The cursor is tracked in machine coordinates (scene point minus the machine's offset).
    onStart(p) { const o = machineOffset(); start = { x: p.x - o.x, y: p.y - o.y }; p0 = [...placementOf()]; },
    onMove(p, ev) {
      if (!start) return;
      const o1 = machineOffset(), mx = p.x - o1.x, my = p.y - o1.y;
      const q = ev.shiftKey ? 10 : 1;
      const [x, y] = clampPlacement(Math.round((p0[0] + (mx - start.x)) * q) / q, Math.round((p0[1] + (my - start.y)) * q) / q);
      state.placement = [x, y];
      const o2 = machineOffset(), dx = o2.x - o1.x, dy = o2.y - o1.y;
      viewer.camera.position.x += dx; viewer.camera.position.y += dy;
      viewer.controls.target.x += dx; viewer.controls.target.y += dy;
      viewer.setMachineOffset(o2);
      posUiRefresh();
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; refreshScene(); });
    },
    onEnd() { start = null; persist(); },
  });
}

function renderMachineProps(P) {
  const m = state.machine, l = m.limits, e = m.envelope;
  P.innerHTML = `<div class="panel-head">MACHINE</div><div class="props-body">
    <div class="props-title">${icon('machine', 20)}<b>${esc(m.name)}</b></div>
    <div class="box"><h4>WORK ENVELOPE</h4>
      <div class="stat"><span>Travel X / Y / Z</span><span>${(e.max[0] - e.min[0]).toFixed(0)} / ${(e.max[1] - e.min[1]).toFixed(0)} / ${(e.max[2] - e.min[2]).toFixed(0)} mm</span></div>
      <div class="stat"><span>Model</span><span>${esc(m.modelName || 'none')}</span></div>
    </div>
    <div class="box"><h4>LIMITS USED FOR TOOLPATHS</h4>
      ${[['Max feed XY', l.maxFeedXY, 'mm/min'], ['Max feed Z', l.maxFeedZ, 'mm/min'], ['Rapid', l.rapid, 'mm/min'], ['Spindle', `${l.minRPM}–${l.maxRPM}`, 'rpm'], ['Max depth of cut', `${l.maxDOC} mm / ${l.maxDOCxD}×D`, ''], ['Max width of cut', l.maxWOC, 'mm'], ['Max slotting depth', `${l.maxSlotDepth} mm / ${l.maxSlotDepthxD}×D`, ''], ['Max tool Ø', l.maxToolDiameter, 'mm'], ['Controller', POSTS[l.controller]?.name || l.controller, ''], ['Coolant', COOLANT_NAMES[m.coolant] || 'Off', ''], ['Holding tabs', `${tabSize().width} × ${tabSize().height}`, 'mm']]
        .map(([a, b, c]) => `<div class="stat"><span>${a}</span><span>${esc(b)} ${c}</span></div>`).join('')}
    </div>
    ${m.ai ? `<div class="reason"><b>AI (${esc(m.ai.provider)}):</b> ${esc(m.ai.notes || '')}</div>` : ''}
  </div><div class="props-actions"><button class="primary" id="mEdit">${icon('machine', 15)}Machine setup…</button></div>`;
  P.querySelector('#mEdit').onclick = openMachineDialog;
}

// ------------------------------------------------------------------ clamps & keep-out zones (dragging: setupedit.js)
const newName = kind => { const word = kind === 'keep-out' ? 'Keep-out' : 'Clamp'; let n = 1; while (state.fixtures.some(f => f.name === `${word} ${n}`)) n++; return `${word} ${n}`; };
const cutterNow = () => Math.max(3, ...state.ops.map(o => toolById(o.toolId)).filter(t => ['flat', 'bull'].includes(t?.type)).map(t => t.diameter), state.ops.length ? 0 : 6);
function addFixture(preset = 'toe') {
  if (!state.part) return toast('Import a part first', 'warn');
  state.fixtures = state.fixtures || [];
  if (preset === 'clamp') preset = 'toe';
  const sb = stockBox(), o = { b: state.part.bounds, box: sb, others: state.fixtures, cutter: cutterNow(), clearance: Number(state.settings.fixtureClearance) || 3 };
  if (preset === 'vise') { activeSetup().vise = defaultVise(sb, state.part.bounds); select('setup'); return fixturesChanged(true); }
  if (preset === 'keep-out') state.fixtures.push({ kind: 'keep-out', name: newName('keep-out'), ...placeFixture('toe', o), h: 0 });
  else state.fixtures.push({ kind: 'clamp', name: newName('clamp'), ...placeFixture(preset, o) });
  select('setup'); setupEdit.sel = state.fixtures.length - 1;
  fixturesChanged(true);
}
let fxT = null;
function fixturesChanged(rerender) {
  refreshScene(); persistSoon();
  if (rerender) renderProps();
  for (const op of state.ops) if (op.moves) op.status = 'ok';
  clearTimeout(fxT);
  if (state.ops.some(o => o.moves)) fxT = setTimeout(() => generateAll(), 700);
}

let setupT = null;
function setupChanged(again = false) {
  if (movePartOn) setMovePart(false);
  if (state.part && setupIndex() > 0 && state.stock.same && boxKeys(blockOf(setupIndex())) !== boxKeys(state.stock)) { // changed by hand: a block of its own from now on
    state.stock.same = false; toast(`${activeSetup().name} now has its own stock, so it no longer starts from the block of the setup before`, 'warn');
  }
  for (const op of state.ops) op.status = 'pending';
  state.summary = null;
  refreshScene(); renderTree(); renderProps(); persistSoon();
  analyzePart();
  clearTimeout(setupT); if (again && state.ops.some(o => o.moves)) { const pid = projects.active; setupT = setTimeout(() => { if (projects.active === pid && !document.querySelector('.aitask') && !setupEdit.drag) generateAll(); }, 900); } // toolpaths follow by themselves
}

// ------------------------------------------------------------------ scene
// In a later setup the stock is drawn as the setups before left it, see-through so the part inside stays visible.
const stillClient = new SimClient(), still = { key: '', view: null, t: null };
function showStill() {
  clearTimeout(still.t);
  if (sim) return; // the simulation draws the stock itself
  const c = state.part && state.view.stock && setupIndex() > 0 && !planInProgress ? carried() : null;
  if (!c?.setups.length) { if (viewer.simMesh) viewer.setSimMesh(null); return; }
  const job = { stock: stockBox(), entries: [], before: [], rapid: 5000, fixtures: [], spindle: spindleOf(), maxCells: 800000, carry: c.setups }, key = JSON.stringify([job.stock, c.key]);
  job.carryKey = key;
  if (still.key === key && still.view) { if (viewer.simMesh !== still.view.group) viewer.setSimMesh(still.view.group); return; }
  if (viewer.simMesh) viewer.setSimMesh(null);
  still.t = setTimeout(async () => { // (a moment later: several changes often come together)
    try {
      stillClient.onPatch = p => {
        const view = new StockView(job.stock, { ghost: true }); view.apply(p);
        const old = still.view; Object.assign(still, { key, view }); if (!sim) viewer.setSimMesh(null); old?.dispose(); showStill();
      };
      await stillClient.run(job, state.part.geometry.attributes.position.array, modelVersion, { view: true });
    } catch (e) { if (!e.cancelled) console.warn('no picture of the earlier cuts', e); }
  }, 250);
}
function refreshScene() {
  const sb = stockBox(); showStill();
  viewer.setStock(sb, state.view.stock && !sim); // the sim mesh replaces the stock box while simulating (no coplanar see-through fill)
  viewer.setWCS(wcsPoint());
  if (state.part && setupIndex() > 0 && !earlierRun && !planInProgress && !leftNow()) findLeft().catch(e => console.warn('could not tell how high the stock is', e)); // moves the zero when it is known
  viewer.setFixtures([...fixtureBoxes(), ...(stockBox() ? viseParts(activeSetup()?.vise, stockBox()) : [])]); setupEdit?.show();
  viewer.setMachineOffset(machineOffset());
  viewer.setMachineVisible(state.view.machine);
  const env = state.machine.envelope, bed = Number(state.machine.tableZ) || 0; // the work area is drawn down to the bed: the tool may reach lower, but not usefully
  viewer.setFloor(env.min, env.max, bed);
  viewer.setEnvelope([env.min[0], env.min[1], Math.min(Math.max(env.min[2], bed), env.max[2])], env.max, state.view.machine);
  viewer.setPartVisible(state.view.part);
  viewer.setAllToolpathsVisible(state.view.paths);
  renderViewToggles();
  updateTotals();
}
function renderViewToggles() {
  const v = $('#viewToggles');
  v.innerHTML = ['machine', 'part', 'stock', 'paths'].map(k => `<button data-k="${k}" class="${state.view[k] ? '' : 'off'}">${icon(state.view[k] ? 'eye' : 'eyeOff', 14)}${k[0].toUpperCase() + k.slice(1)}</button>`).join('');
  v.querySelectorAll('button').forEach(b => b.onclick = () => toggleView(b.dataset.k));
  if (!useCadModel()) return;
  for (const [id, look] of Object.entries(state.machine.cad.look)) { // on/off buttons for machine parts (Panels, Table…)
    const n = look.button && machineCad.nodes.find(x => x.id === id); if (!n) continue;
    const off = !!state.view.machineHidden?.[id], b = document.createElement('button');
    b.className = 'machine-part' + (off ? ' off' : ''); b.title = `Show / hide ${n.name} (part of your machine)`;
    b.innerHTML = icon(off ? 'eyeOff' : 'eye', 14) + esc(n.name);
    b.onclick = () => { state.view.machineHidden = { ...state.view.machineHidden, [id]: !off }; viewer.machineRig?.refresh?.(state.machine.cad, state.view.machineHidden); renderViewToggles(); persistSoon(); };
    v.appendChild(b);
  }
}
function toggleView(k) { state.view[k] = !state.view[k]; refreshScene(); renderTree(); persistSoon(); }

function renderMarkers() {
  markers.clear();
  const op = opById(state.selected);
  if (!op) return;
  const pts = [...(op.params?.path || []), ...(op.params?.tabPoints || [])];
  const mat = new THREE.MeshBasicMaterial({ color: 0x3d9bff, depthTest: false });
  const sb = stockBox();
  pts.forEach(p => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.9, 12, 8), mat); m.position.set(p[0], p[1], p[2] ?? sb?.zmax ?? 0); m.renderOrder = 20; markers.add(m); });
  if (pts.length > 1) {
    const g = new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(p[0], p[1], (p[2] ?? sb?.zmax ?? 0) + 0.05)));
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x3d9bff, depthTest: false })); l.renderOrder = 20; markers.add(l);
  }
}

// ------------------------------------------------------------------ picking
function startPick(op, key = 'path') {
  state.picking = { opId: op.id, key };
  $('#pickbar').classList.remove('hidden');
  $('#pickText').textContent = `Picking points for ${op.name} — click on the model`;
  viewer.enablePick(p => { op.params[key] = [...(op.params[key] || []), p]; invalidate(op); renderMarkers(); renderProps(); });
}
function stopPick() { state.picking = null; $('#pickbar').classList.add('hidden'); viewer.enablePick(null); }
$('#pickDone').onclick = () => { const op = opById(state.picking?.opId); stopPick(); if (op) generateOp(op); };
$('#pickUndo').onclick = () => { const op = opById(state.picking?.opId); if (op) { op.params.path = (op.params.path || []).slice(0, -1); renderMarkers(); renderProps(); } };
$('#pickClear').onclick = () => { const op = opById(state.picking?.opId); if (op) { op.params.path = []; renderMarkers(); renderProps(); } };

// ------------------------------------------------------------------ part import
function importPart() {
  const fi = $('#fileInput'); fi.accept = ACCEPT + ',.svg,.dxf'; fi.value = '';
  fi.onchange = () => fi.files[0] && loadPartFile(fi.files[0]);
  fi.click();
}
async function loadPartFile(file, opts = {}) {
  if (/.(svg|dxf)$/i.test(file.name) && !opts.silent) return openImport2D(file);
  busy(`Loading ${file.name}`);
  try {
    const obj = await loadModelFile(file);
    const raw = flatten(obj);
    const units = opts.units || guessUnits(raw);
    state.part = { name: file.name, raw, units, upAxis: opts.upAxis || 'Z', rotation: opts.rotation || [0, 0, 0] };
    applyPartTransform();
    if (!opts.silent) { resetHistory(projects.active); await store.put(partKey(projects.active), { name: file.name, blob: file }); persistSoon(); } // undo can't cross a part change
    if (!opts.silent) toast(`Loaded ${file.name}`, 'ok');
    select('setup');
    viewer.fit(new THREE.Vector3(1, -1.2, 0.9));
  } catch (e) { toast(`Could not load part: ${e.message}`, 'err'); console.error(e); }
  busy(null);
}
function guessUnits(geo) {
  geo.computeBoundingBox();
  const s = geo.boundingBox.getSize(new THREE.Vector3());
  const m = Math.max(s.x, s.y, s.z);
  return m < 0.5 ? 'm' : 'mm'; // tiny models are almost always metres; inch must be chosen by the user
}
function applyPartTransform({ keepOps = false } = {}) {
  const p = state.part;
  p.geometry = prepareGeometry(p.raw, { units: p.units, upAxis: p.upAxis, rotation: p.rotation });
  const st = geometryStats(p.geometry);
  p.bounds = { xmin: st.min[0], ymin: st.min[1], zmin: st.min[2], xmax: st.max[0], ymax: st.max[1], zmax: st.max[2] };
  viewer.setPart(p.geometry);
  modelVersion++;
  syncBlock();
  if (!keepOps) for (const op of state.ops) { op.status = 'pending'; op.moves = null; viewer.removeToolpath(op.id); }
  state.summary = null;
  refreshScene(); renderTree(); renderProps();
  analyzePart();
}
async function reorientPart(changes) {
  const keep = state.part && !(setupIndex() > 0 && state.stock.same) && state.stock.mode === 'fixed' && state.stock.at ? anchorOf(state.part.bounds, state.stock) : null, m = keep && stockMargins();
  Object.assign(state.part, changes);
  applyPartTransform();
  if (keep) { state.stock.at = anchorAt(state.part.bounds, state.stock, ...keep, Math.min(m.left, m.right, m.front, m.back)); setupChanged(); } // turned: stays at the same edge
  persistSoon();
  viewer.fit();
}
async function analyzePart() {
  if (!state.part) return null;
  try {
    await ensureWorkerModel();
    const r = await work('analyze', { stock: stockBox() });
    state.summary = r.summary; saveThumb().catch(e => console.warn('no picture for the projects panel', e));
    if (state.selected === 'setup') renderProps();
    return r.summary;
  } catch (e) { console.warn(e); return null; }
}

// ------------------------------------------------------------------ operations
function bestTool(type) {
  if (pickedTools()?.strict && !state.tools.some(t => pickedTools().has(t.id) && OPS[type].tools.includes(t.type))) return null; // none of the tools for this job suits it
  const kinds = OPS[type].tools;
  for (const k of kinds) {
    const c = state.tools.filter(t => t.type === k && (!pickedTools()?.strict || pickedTools().has(t.id)) && (!state.machine.limits.maxToolDiameter || t.diameter <= state.machine.limits.maxToolDiameter));
    if (c.length) {
      if (type === 'face') return c.sort((a, b) => b.diameter - a.diameter)[0];
      if (type === 'tap' && state.summary?.holes?.length) {
        const h = Math.min(...state.summary.holes.map(x => x.diameter));
        const fit = c.filter(t => t.diameter <= h + 1.5).sort((a, b) => b.diameter - a.diameter);
        if (fit.length) return fit[0];
        return c[0];
      }
      if (type === 'thread' && state.summary?.holes?.length) { // the largest cutter that fits the smallest hole drilled for a thread
        const th = state.summary.holes.filter(x => threadForHole(x.diameter));
        if (th.length) {
          const h = Math.min(...th.map(x => x.diameter));
          const fit = c.filter(t => t.diameter <= h - 0.2 && !(Number(t.pitch) > 0 && Number(t.pitch) !== threadForHole(h).pitch)).sort((a, b) => b.diameter - a.diameter);
          if (fit.length) return fit[0];
        }
      }
      if (['drill', 'bore', 'circular', 'thread'].includes(type) && state.summary?.holes?.length) {
        const h = Math.min(...state.summary.holes.map(x => x.diameter));
        const fit = c.filter(t => t.diameter <= h + 0.01).sort((a, b) => b.diameter - a.diameter);
        if (fit.length) return fit[0];
      }
      return c.find(t => Math.abs(t.diameter - 6) < 0.6) || c[0];
    }
  }
  return state.tools[0];
}
// Sets a tool's stickout and regenerates every operation that uses it.
function setStickout(tool, mm) {
  if (!tool) return;
  tool.stickout = mm;
  for (const o of state.ops) if (o.toolId === tool.id && !toolless(o)) { o.status = 'pending'; generateOp(o); }
  persistSoon(); renderProps(); renderTree();
  toast(`Stickout of ${toolLabel(tool)} set to ${mm} mm — regenerating`, 'ok');
}
function addOp(type, init = {}) {
  if (!state.part) { toast('Import a part first', 'warn'); importPart(); return null; }
  const noTool = !OPS[type].tools.length;
  const tool = noTool ? null : (init.toolId && toolById(init.toolId)) || bestTool(type);
  if (!noTool && !tool && pickedTools()?.strict) toast(`None of the tools picked for this job suits ${OPS[type].name}. Pick one in the operation.`, 'warn');
  const count = state.ops.filter(o => o.type === type).length + 1;
  const op = {
    id: uid(), type, name: cleanName(init.name) || `${OPS[type].name}${count > 1 ? ' ' + count : ''}`, toolId: tool ? tool.id : null,
    params: { ...opDefaults(type), ...(type === 'contour2d' ? { tabWidth: tabSize().width, tabHeight: tabSize().height } : {}), ...(init.params || {}) },
    feeds: tool ? { ...feedsFor(type, tool), ...(init.feeds || {}), coolant: COOLANTS.includes(init.feeds?.coolant) ? init.feeds.coolant : coolantOf() } : {}, feedsAuto: !Object.keys(init.feeds || {}).some(k => k !== 'coolant'), coolantOwn: !noTool && COOLANTS.includes(init.feeds?.coolant),
    reason: cleanName(init.reason, 600), status: 'pending', visible: true, moves: null, warnings: [],
  };
  const idx = init.after ? state.ops.findIndex(o => o.id === init.after) + 1 : state.ops.length;
  state.ops.splice(idx || state.ops.length, 0, op);
  if (!init.noSelect) { propTab[op.id] = 'Tool'; select(op.id); }
  persistSoon();
  if (!init.noGenerate) generateOp(op);
  return op;
}
function deleteOp(id) {
  state.ops = state.ops.filter(o => o.id !== id);
  viewer.removeToolpath(id);
  if (state.selected === id) select('setup'); else renderTree();
  persistSoon(); updateTotals();
}

let genChain = Promise.resolve();
function generateOp(op, opts) {
  genChain = genChain.then(() => doGenerate(op, opts)).catch(() => {});
  return genChain;
}
// Several operations at once: the other workers already work out the toolpaths that are still waiting for their turn. Worker 0
// then goes through them in order, for everything that depends on the stock (doGenerate picks up what is ready).
const ahead = new Map(); // operation -> { key, run }
function generateOps(ops, opts) {
  ahead.clear();
  const list = ops.filter(o => !toolless(o) && !o.params?.restOnly && toolById(o.toolId)).slice(1), go = async wi => {
    for (let op; (op = list.shift());) {
      if (!state.ops.includes(op) || op.status === 'running' || op.moves) continue;
      const req = genRequest(op, toolById(op.toolId)), run = ensureModel(wi).then(() => workOn(wi, 'generate', req)); run.catch(() => {});
      ahead.set(op, { key: JSON.stringify([modelVersion, req]), run }); await run.catch(() => {});
    }
  };
  if (state.part) for (let wi = 1; wi < pool.length; wi++) go(wi);
  return Promise.all(ops.map(o => generateOp(o, opts)));
}
// operations that need no tool (G-code / Pause): they cut nothing and always count as generated
const toolless = op => !(OPS[op?.type]?.tools?.length);
const failed = op => !toolless(op) && (op.status === 'error' || (op.status === 'ok' && !op.moves?.length && !op.already));
// what the post processor gets: generated cutting ops plus tool-less program ops, in order
const postable = o => o.status === 'ok' && (toolless(o) || o.moves?.length);
const toEntry = o => ({ op: o, tool: toolless(o) ? null : toolById(o.toolId), moves: o.moves || new Float32Array(0) });
// Every operation going into a program must have a toolpath and a tool; otherwise stop and name it (never drop it silently).
const usableForPost = o => postable(o) && (toolless(o) || !!toolById(o.toolId));
const completeEntries = ops => requireComplete(ops.filter(o => !(o.already && o.status === 'ok')), usableForPost).map(toEntry);
const DRILLY = new Set(['drill', 'bore', 'thread', 'circular']);
// only roughing-style operations are trimmed; finishing passes are never removed
const TRIMMABLE = new Set(['face', 'adaptive', 'adaptive2d', 'pocket', 'pocket2d', 'contour2d', 'contour', 'flat', 'bore', 'slot', 'circular']);
const trimFor = op => state.settings.trimAir !== false && TRIMMABLE.has(op.type);
// End mills can't cut straight down: these operations ramp into material instead (angle in degrees, 0 = leave as it is).
// Drills and taps go straight down by design, bores and threads have their own helix, and pointed cutters have a tip that can plunge.
const NO_RAMP = new Set(['drill', 'tap', 'bore', 'thread', 'chamfer2d', 'engrave', 'vcarve']);
const rampFor = op => NO_RAMP.has(op.type) || !['flat', 'bull', 'ball', 'face'].includes(toolById(op.toolId)?.type) ? 0 : Math.max(0.5, Number(op.params?.rampAngle) || 3);
// Cutter load along the path, and a lower feed in heavy spots (load.js). Not for tools it says nothing about.
const NO_LOAD = new Set(['drill', 'tap', 'thread', 'chamfer2d', 'engrave', 'vcarve']);
const loadFor = op => NO_LOAD.has(op.type) || !['flat', 'bull', 'ball', 'face'].includes(toolById(op.toolId)?.type) ? null
  : { feeds: op.feeds, material: state.material, spindle: spindleOf(), slow: state.settings.loadGuard !== false };
const seesStock = op => ['drill', 'bore', 'circular'].includes(op.type) || op.type === 'contour2d' && (!!op.params?.tabs || !/^off$/i.test(op.params?.wallFinish || 'off')); // tabs and wall finishing depend on what earlier operations left
const needsStock = op => seesStock(op) || trimFor(op) || !!op.params?.restOnly || rampFor(op) > 0 || !!loadFor(op);

// Clamps / keep-out zones as boxes in part coordinates (positions are entered from the stock's front-left corner).
function fixtureBoxes() {
  const sb = stockBox(); if (!sb) return [];
  return [...viseBoxes(activeSetup()?.vise, sb), ...(state.fixtures || []).filter(f => f.enabled !== false).map(f => ({
    xmin: sb.xmin + +f.x, ymin: sb.ymin + +f.y, xmax: sb.xmin + +f.x + +f.w, ymax: sb.ymin + +f.y + +f.l,
    ztop: f.kind === 'keep-out' ? sb.zmax + 0.5 : sb.zmax + +f.h, zbot: f.kind === 'keep-out' ? sb.zmin : sb.zmax, kind: f.kind, name: f.name,
  }))];
}
function genRequest(op, tool) {
  return {
    op: { type: op.type, params: op.params }, tool, stock: stockBox(), fixtures: fixtureBoxes(),
    machine: { ...state.machine.limits, travelTop: travelTop(), rigidity: state.machine.rigidity, safeMode: state.settings.safeMode, fixtureClearance: state.settings.fixtureClearance, spindle: spindleOf() },
  };
}
function dynamics() {
  const m = state.machine;
  return { accel: m.accel, junction: m.junction, factor: m.timeFactor || 1 };
}
function applyToolless(op) {
  op.moves = new Float32Array(0); op.warnings = []; op.error = null;
  op.stats = { moves: 0, seconds: 0, cutLength: 0, bounds: null, ms: 0 };
  op.status = 'ok';
}
function applyResult(op, r, fw) {
  op.moves = r.moves; op._from = state.ops.includes(op) ? madeFrom() : ''; op.caps = r.caps || null; op.trace = r.trace || null;
  op.cycle = r.cycle || null; op.stickoutNeeded = r.stickoutNeeded || 0;
  if (!r.load) refreshFeeds(op, r);
  const current = state.ops.includes(op); // the user may have switched project meanwhile
  finishResult(op, r, fw, current);
}
// chip thinning: once the real radial engagement is known, refresh automatic feeds for roughing
function refreshFeeds(op, r) {
  const so = Number(r.resolved?.stepover), tl = toolById(op.toolId);
  if (op.feedsAuto && so > 0 && tl && ROUGH_TYPES.has(op.type)) {
    try {
      const nf = feedsFor(op.type, tl, so);
      const { feeds } = clampFeeds({ ...op.feeds, ...nf, coolant: op.feeds?.coolant ?? nf.coolant }, state.machine.limits);
      op.feeds = feeds;
    } catch (e) { console.warn('feed refresh failed', e); }
  }
}
function finishResult(op, r, fw, current) {
  const est = estimateTime(r.moves, op.feeds, state.machine.limits.rapid, { ...dynamics(), caps: op.caps });
  op.stats = { moves: r.moves.length / 4, ...est, resolved: r.resolved, ms: r.ms, bounds: moveBounds(r.moves), trim: r.trim, travelSaved: r.travelSaved, load: r.load || null };
  op.warnings = [...fw, ...(r.warnings || [])];
  const heavy = loadNote(r.load, state.settings.loadGuard !== false); if (heavy) op.warnings.push(heavy);
  if (r.trim?.runs) op.warnings.push(`Skipped ${r.trim.runs} air-cut section(s) — saves about ${fmtTime(r.trim.saved / Math.max(1, op.feeds.feed) * 60)}`);
  op.already = !r.moves.length && !!r.trim?.runs && setupIndex() > 0; // the setups before this one cut all of it
  if (op.already) op.warnings.push('Nothing left to cut here: an earlier setup already did it. You can delete this operation');
  else if (!r.moves.length) op.warnings.push('No toolpath was produced — check heights, tool size and geometry');
  op.status = 'ok';
  if (current) viewer.setToolpath(op.id, r.moves, { visible: op.visible !== false, selected: state.selected === op.id });
}
const ROUGH_TYPES = new Set(['adaptive', 'adaptive2d', 'pocket', 'pocket2d', 'slot']);
// A question to worker 0 about the stock the earlier setups left. Their toolpaths are only sent when it doesn't know them yet.
async function askStock(cmd) {
  await ensureModel(0);
  const c = carried(), stock = stockBox(), note = () => { if (cmd === 'stockReset') stockLog = { key: stockKey(), cuts: [] }; };
  note(); if (!c.setups.length) return workOn(0, cmd, { stock });
  const carryKey = JSON.stringify([stock, c.key]), r = await workOn(0, cmd, { stock, carryKey }); if (!r.need) return r;
  note(); return workOn(0, cmd, { stock, carryKey, carry: c.setups });
}
const resetStock = () => askStock('stockReset');
const stockKey = () => JSON.stringify([modelVersion, stockBox(), carried().key]);
// Cuts an operation out of the remaining-stock map, and notes it down. (The note is made when the message goes out, so it is in
// the same order as the worker does things. Its moves are filled in from the answer: they can differ from the ones sent.)
async function cutStock(data) {
  const cut = { moves: null, tool: JSON.stringify(data.tool) }; stockLog?.cuts.push(cut);
  const t = await workOn(0, 'stockApply', data); cut.moves = data.trim || data.ramp || data.load ? t.moves : data.moves; return t;
}
// What is still to be cut from this side after the setups before (lefttocut.js); null in the first setup or when nothing is known
let leftAt = { key: '', left: null }, leftRun = null;
const leftNow = () => leftAt.left && leftAt.key === madeFrom() ? leftAt.left : null;
async function findLeft() {
  if (!state.part || setupIndex() < 1 || !carried().setups.length) return null;
  if (leftNow()) return leftAt.left;
  const key = madeFrom();
  if (leftRun?.key !== key) leftRun = { key, job: askStock('leftToCut') };
  const run = leftRun;
  try { const { left } = await run.job; if (leftAt.key !== key) { leftAt = { key, left }; if (leftNow()) { viewer.setWCS(wcsPoint()); if (state.selected === 'setup') renderProps(); } } } finally { if (leftRun === run) leftRun = null; }
  return leftNow();
}
// The side being planned: the one from "Plan the sides", or worked out from what the setups before left. order 0 = nothing special.
function planSide() {
  const su = activeSetup(), left = leftNow(), i = setupIndex(); if (i < 1) return su?.side || null;
  if (!left) return su.side || null;
  const before = state.setups.slice(0, i).map(s => s.name).join(', '), done = left.holes.filter(h => h.done).length;
  const floor = left.floor === null ? null : Math.round(left.floor * 1000) / 1000;
  const note = [`${before} already ran. The stock now is what it left, not a full block, and toolpaths start from that.`,
    left.top > 0.05 ? `${posFmt(left.top)} mm of raw stock is above the part: face it off.` : 'The top is already cut to size: do not face it.',
    left.outside ? 'The outside of the part is already cut: do not cut it again.' : 'The outside is not cut free yet.',
    done ? `${done} of ${left.holes.length} holes are already open: leave them.` : '',
    floor !== null ? `What is left goes down to Z${floor}: nothing except holes needs to go below that.` : left.outside ? 'There is nothing inside to clear from this side.' : ''].filter(Boolean).join(' ');
  return { ...(su.side || { id: 'bottom', of: state.setups.length, opposite: false }), order: i, left, outside: left.outside, floor, note };
}
// Replays the operations before `op` into the remaining-stock map on worker 0.
async function prepareStock(op) {
  const before = state.ops.slice(0, state.ops.indexOf(op)).filter(p => p.status === 'ok' && p.moves?.length && p.visible !== false);
  // already in there, from working out the operations before this one: only the ones that are missing
  const had = stockLog?.key === stockKey() ? stockLog.cuts : null;
  const from = had && had.length <= before.length && had.every((c, i) => c.moves === before[i].moves && c.tool === JSON.stringify(toolById(before[i].toolId))) ? had.length : 0;
  if (!from) await resetStock();
  for (const p of before.slice(from)) await cutStock({ moves: p.moves, tool: toolById(p.toolId), trim: false });
}
async function finishWithStock(op, tool, req, raw) {
  let r = raw;
  if (op.params?.restOnly) r = await workOn(0, 'generate', { ...req, useRemain: true });
  else if (seesStock(op)) r = await workOn(0, 'generate', { ...req, seeStock: true });
  refreshFeeds(op, r); // before the load is worked out, which depends on them
  const t = await cutStock({ moves: r.moves, tool, trim: trimFor(op), ramp: rampFor(op), load: loadFor(op) });
  r = { ...r, moves: t.moves, caps: t.caps, load: t.load, trace: t.trace, ...(trimFor(op) ? { trim: { saved: t.saved, runs: t.removedRuns } } : {}) };
  if (t.skipped) r.warnings = [...(r.warnings || []), `${t.skipped} spot(s) are too narrow to ramp into, so the cutter stays on top of them. Drill them first, or use a smaller cutter.`];
  // does this operation cut away tabs an earlier one left?
  for (const p of state.ops.slice(0, state.ops.indexOf(op))) {
    const at = p.status === 'ok' && p.visible !== false && p.params?.tabs ? p.stats?.resolved?.tabAt : null; if (!at?.length) continue;
    const { z } = await workOn(0, 'stockHeights', { points: at }), gone = z.filter(h => h !== null && h < p.stats.resolved.tabTop - 0.3).length;
    if (gone) r.warnings = [...(r.warnings || []), `Cuts away ${gone} of the ${at.length} tabs of “${p.name}”. Move this operation before it, or keep its bottom above the tabs.`];
  }
  return r;
}

// Smarter choice: the same area can be cut in several ways, and which is fastest depends on its shape. A planned clearing
// operation is worked out each way on the stock as it is at that moment, and the fastest that takes off as much is kept.
function waysToCut(op) {
  if (op.params?.restOnly) return null;
  if (op.type === 'adaptive' || op.type === 'pocket') return [op.type === 'adaptive' ? { type: 'pocket' } : { type: 'adaptive' }];
  if (op.type === 'face') return [{ params: { angle: (Number(op.params.angle) || 0) === 0 ? 90 : 0 } }];
  return null;
}
async function chooseWay(op, tool, first) {
  const ways = op._try; op._try = null; if (!ways?.length) return first;
  const trial = async (o, raw) => {
    const r = raw || await workOn(0, 'generate', { ...genRequest(o, tool), seeStock: true }), probe = { ...o, feeds: { ...o.feeds } }; refreshFeeds(probe, r); if (!r.moves.length) return null;
    const t = await workOn(0, 'stockApply', { moves: new Float32Array(r.moves), tool, trim: trimFor(o), ramp: rampFor(o), load: loadFor(probe), dry: true });
    return { r, removed: t.removed, bad: t.skipped || t.load?.over ? 1 : 0, seconds: estimateTime(t.moves, probe.feeds, state.machine.limits.rapid, { ...dynamics(), caps: t.caps }).seconds };
  };
  try {
    const now = await trial(op, first); let best = now && { ...now, op }; if (!best) return first;
    for (const w of ways) {
      const type = w.type || op.type, keys = new Set(OPS[type].params.map(p => p.key)), auto = new Set(type === op.type ? [] : ['stepover', 'stepdown', 'stayDown', 'stepUps']); // (a stepdown meant for one way does not suit the other)
      const params = { ...opDefaults(type), ...Object.fromEntries(Object.entries(op.params).filter(([k]) => keys.has(k) && !auto.has(k))), ...w.params }, o = { ...op, type, params, ...(op.feedsAuto ? { feeds: feedsFor(type, tool) } : {}) };
      const t = await trial(o); console.info(`[Ways to cut] ${op.name}: ${op.type} ${now.seconds.toFixed(0)} s ${now.removed.toFixed(0)} mm³${now.bad ? ' heavy' : ''}, ${type}${w.params ? ' ' + JSON.stringify(w.params) : ''} ${t ? `${t.seconds.toFixed(0)} s ${t.removed.toFixed(0)} mm³${t.bad ? ' heavy' : ''}` : 'nothing'}`); if (t && t.bad <= now.bad && t.removed >= now.removed * 0.97 && t.seconds < best.seconds * 0.93) best = { ...t, op: o };
    }
    if (best.op === op) return first;
    const saved = now.seconds - best.seconds, was = OPS[op.type].name, how = best.op.type === op.type ? `passes along ${Number(best.op.params.angle) ? 'Y' : 'X'}` : OPS[best.op.type].name;
    op.type = best.op.type; op.params = best.op.params; op.feeds = { ...best.op.feeds, coolant: op.feeds.coolant };
    op._chose = `“${op.name}”: ${how} is ${fmtTime(saved)} faster here than ${best.op.params.angle !== undefined ? 'the other direction' : was}.`; op.reason = `${op.reason ? op.reason + '. ' : ''}Measured on this part: ${how} saves ${fmtTime(saved)}.`;
    return best.r;
  } catch (e) { if (e.cancelled) throw e; console.warn('could not compare ways to cut', e); return first; }
}

async function doGenerate(op, { noFix = false } = {}) {
  if (!state.ops.includes(op)) return;
  if (toolless(op)) { applyToolless(op); renderTree(); if (state.selected === op.id) renderProps(); updateTotals(); persistSoon(); return; }
  const tool = toolById(op.toolId);
  if (!tool) { op.status = 'error'; op.error = 'Tool not found in library'; renderTree(); return; }
  op.status = 'running'; renderTree(); if (state.selected === op.id) renderProps();
  status(`Generating ${op.name}…`);
  try {
    const { feeds, warn: fw } = clampFeeds(op.feeds, state.machine.limits);
    op.feeds = feeds;
    const req = genRequest(op, tool);
    let r = null;
    const early = ahead.get(op); ahead.delete(op);
    if (early?.key === JSON.stringify([modelVersion, req])) r = await early.run;
    else if (!op.params?.restOnly) { const wi = pickWorker(); await ensureModel(wi); r = await workOn(wi, 'generate', req); }
    if (needsStock(op)) { await prepareStock(op); r = await finishWithStock(op, tool, req, r); }
    applyResult(op, r, fw);
    status(`${op.name}: ${op.stats.moves.toLocaleString()} moves, ${fmtTime(op.stats.seconds)}`);
  } catch (e) {
    if (e.cancelled) { op.status = 'pending'; renderTree(); return; }
    op.status = 'error'; op.error = e.message; console.error(e);
    status(`${op.name} failed`);
  }
  renderTree(); if (state.selected === op.id) renderProps();
  updateTotals(); persistSoon();
  if (!noFix && failed(op)) scheduleFix([op]);
}

// Generate every operation with a progress bar. Independent work runs in parallel on all
// workers; then one pass in order trims air cuts / rest-machines against the remaining stock.
// cache (Strategy Lab): Map of worker request -> raw result, so options that share an operation compute it once
async function generateAll(panel, { cache = null } = {}) {
  if (!state.part) return toast('Import a part first', 'warn');
  if (!state.ops.length) return toast('No operations yet — add some or use AI Plan', 'warn');
  stopSim(); await ensureEarlier();
  const own = !panel;
  panel = panel || new TaskPanel('Generating toolpaths', { cancel: true });
  const ops = state.ops.slice();
  const t0 = performance.now();
  panel.phase(`Calculating toolpaths on ${pool.length} worker${pool.length > 1 ? 's' : ''}`, { from: panel.pos, to: own ? 0.75 : 0.85, expectedMs: ops.length * 1200 });
  const raw = new Map(), errs = new Map(), fws = new Map();
  for (const op of ops) { if (toolless(op)) { applyToolless(op); continue; } op.status = 'running'; const { feeds, warn } = clampFeeds(op.feeds, state.machine.limits); op.feeds = feeds; fws.set(op, warn); }
  renderTree();
  let done = 0;
  const queue = ops.filter(o => !toolless(o) && !o.params?.restOnly && toolById(o.toolId));
  const runOne = async () => {
    while (queue.length && !panel.cancelled) {
      const op = queue.shift();
      const wi = pickWorker();
      try {
        const req = genRequest(op, toolById(op.toolId)), key = cache && JSON.stringify(req);
        // (copies: later steps hand the moves buffer to a worker, which empties it here)
        const copy = r => ({ ...r, moves: new Float32Array(r.moves), warnings: [...(r.warnings || [])], ...(r.cycle ? { cycle: structuredClone(r.cycle) } : {}) });
        if (cache?.has(key)) raw.set(op, copy(cache.get(key)));
        else { await ensureModel(wi); const r = await workOn(wi, 'generate', req); if (cache) cache.set(key, copy(r)); raw.set(op, r); }
      }
      catch (e) { if (!e.cancelled) errs.set(op, e); }
      done++;
      panel.setFraction(done / ops.length, ((performance.now() - t0) / done) * (ops.length - done) / pool.length);
      panel.status(`${errs.has(op) ? '✗' : '✓'} calculated ${op.name}`, errs.has(op) ? 'bad' : '');
    }
  };
  await Promise.all(pool.map(() => runOne()));
  if (!panel.cancelled) {
    const anyStock = ops.some(needsStock);
    panel.phase(anyStock ? 'Adding ramps, trimming air cuts & tracking leftover stock' : 'Finishing up', { from: panel.pos, to: own ? 0.9 : 0.92, expectedMs: ops.length * 400 });
    if (anyStock) await resetStock();
    for (const [i, op] of ops.entries()) {
      if (panel.cancelled) break;
      if (toolless(op)) { panel.setFraction((i + 1) / ops.length); continue; }
      const tool = toolById(op.toolId);
      try {
        if (!tool) throw new Error('Tool not found in library');
        if (errs.has(op)) throw errs.get(op);
        let r = raw.get(op);
        if (op._try && anyStock) { panel.status(`Comparing ways to cut “${op.name}”`); r = await chooseWay(op, tool, r); }
        if (anyStock) r = await finishWithStock(op, tool, genRequest(op, tool), r);
        applyResult(op, r, fws.get(op) || []);
        panel.status(`✓ ${op.name} — ${fmtTime(op.stats.seconds)}${op.stats.trim?.runs ? ` (skipped ${op.stats.trim.runs} air cuts)` : ''}`, 'ok');
      } catch (e) {
        if (e.cancelled) { op.status = 'pending'; continue; }
        op.status = 'error'; op.error = e.message; panel.status(`✗ ${op.name} failed`, 'bad');
      }
      panel.setFraction((i + 1) / ops.length);
      renderTree();
    }
  }
  for (const op of ops) if (op.status === 'running') op.status = 'pending';
  renderTree(); if (opById(state.selected)) renderProps(); updateTotals(); persistSoon();
  if (!panel.cancelled) {
    const bad = state.ops.filter(failed);
    if (!planInProgress && bad.length && state.autoFix !== false && state.settings.autoFix !== false) await runFixQueue(bad, panel);
  }
  const total = totalTime();
  if (own) {
    if (panel.cancelled) { panel.close(); toast('Stopped — some toolpaths were not generated', 'warn'); }
    else if (state.settings.autoResult === false) panel.finish(`All toolpaths ready · total cycle time ${fmtTime(total.seconds)}`, [['Simulate all', () => startSim()], ['See the result', () => showResult(), true]]);
    else { panel.close(); toast(`All toolpaths ready · total cycle time ${fmtTime(total.seconds)}`, 'ok'); autoResult(); }
  }
  return total;
}

function totalTime() {
  const done = state.ops.filter(o => o.status === 'ok' && o.stats && !toolless(o));
  let changes = 0, last = null;
  for (const o of done) { if (last !== null && o.toolId !== last) changes++; last = o.toolId; }
  return { seconds: done.reduce((a, o) => a + o.stats.seconds, 0), ops: done.length, toolChanges: changes, tools: new Set(done.map(o => o.toolId)).size };
}

// ---------------------------------------------------------------- AI auto-fix of failed operations
const fixQueue = new Set(); let fixing = false;
function scheduleFix(ops) {
  if (state.autoFix === false) return;
  ops.forEach(o => { if ((o._fixTries || 0) < 2) fixQueue.add(o); });
  if (!fixing && fixQueue.size) runFixQueue([], null);
}
async function runFixQueue(ops, panel) {
  ops.forEach(o => { if ((o._fixTries || 0) < 2) fixQueue.add(o); });
  if (!fixQueue.size) return;
  fixing = true;
  const pid = projects.active; // stop if the user switches to another project meanwhile
  const own = !panel;
  panel = panel || new TaskPanel('Datum CAM is fixing a failed toolpath', { cancel: true });
  while (fixQueue.size && !panel.cancelled && projects.active === pid) {
    const op = fixQueue.values().next().value; fixQueue.delete(op);
    if (!state.ops.includes(op) || !failed(op)) continue;
    while ((op._fixTries || 0) < 2 && failed(op) && !panel.cancelled && state.ops.includes(op) && projects.active === pid) {
      op._fixTries = (op._fixTries || 0) + 1;
      const problem = op.status === 'error' ? (op.error || 'error') : `Generated 0 moves. Warnings: ${(op.warnings || []).join('; ') || 'none'}`;
      op.status = 'fixing'; renderTree();
      panel.status(`AI is fixing “${op.name}” (attempt ${op._fixTries})`);
      try {
        const r = await runAI(panel, { kind: 'fix', title: `Fixing ${op.name}`, prompt: fixPrompt({ op: { id: op.id, type: op.type, name: op.name, toolId: op.toolId, tool: toolById(op.toolId), params: op.params, feeds: op.feeds }, problem, context: chatContext() }) });
        const j = r.json;
        if (!j) throw new Error('AI did not return JSON');
        const { done, touched } = applyActions(j.actions || [], { generate: false });
        panel.status(j.reply || done.join(', '), 'ai');
        for (const t of touched) await generateOp(t, { noFix: true });
        if (projects.active !== pid) { panel.status('Stopped — you switched project', 'bad'); break; }
        if (!state.ops.includes(op)) { panel.status(`Removed “${op.name}” (not needed)`, 'ok'); break; }
        if (!failed(op)) { op.reason = `Auto-fixed by AI: ${j.reply || ''}`; panel.status(`✓ ${op.name} fixed`, 'ok'); }
        else op.status = op.moves ? 'ok' : 'error';
      } catch (e) {
        if (e.cancelled || panel.cancelled) break;
        op.status = 'error'; panel.status(`Could not fix ${op.name}: ${e.message}`, 'bad');
      }
      renderTree(); if (state.selected === op.id) renderProps();
    }
    if (failed(op) && state.ops.includes(op)) { op.status = op.moves ? 'ok' : 'error'; renderTree(); }
  }
  fixing = false;
  if (projects.active !== pid) fixQueue.clear();
  if (own) {
    const still = state.ops.filter(failed);
    if (panel.cancelled) panel.close();
    else panel.finish(still.length ? `${still.length} operation(s) still need attention` : 'Fixed · total cycle time ' + fmtTime(totalTime().seconds));
  }
}

function updateTotals() {
  const done = state.ops.filter(o => o.status === 'ok' && o.stats && !toolless(o));
  const total = done.reduce((a, o) => a + o.stats.seconds, 0);
  $('#cycleTime').innerHTML = done.length ? `<b class="ct">Total cycle time ${fmtTime(total)}</b> · ${done.length}/${state.ops.filter(o => !toolless(o)).length} ops · ${totalTime().toolChanges} tool change(s)` : '';
  // envelope check
  const el = $('#envCheck');
  const gc = clearanceIssue(), gcHtml = gc ? `<span class="bad-txt">✗ Part is too tall to fit under the gantry by ${gc.overBy.toFixed(1)} mm</span>` : '';
  const tr = travelStatus();
  if (!tr) { el.innerHTML = gcHtml; return; }
  el.title = tr.bad.length ? `Caused by: ${tr.ops.join(', ')}` : '';
  el.innerHTML = tr.bad.length ? `<span class="bad-txt">✗ Outside machine envelope: ${tr.bad.join(', ')} mm</span>` : '<span class="ok-txt">✓ Toolpaths fit machine envelope</span>';
  if (tr.below) el.innerHTML += ` <span class="warn-txt">· cuts ${tr.below.toFixed(1)} mm below the stock</span>`;
  if (gcHtml) el.innerHTML += '<br>' + gcHtml;
}
// Highest point of stock/clamps in machine coords vs. the bottom of the gantry beam (simple or CAD machine).
function clearanceIssue() {
  const cad = useCadModel() ? state.machine.cad : null, space = cad && machineNumbers(cad).clearance;
  const spec = cad ? (space == null ? null : { bed: { z: state.machine.tableZ }, clearance: cad.beamZ - state.machine.tableZ }) : state.machine.simpleModel, sb = stockBox();
  if (!spec || !sb) return null;
  let top = sb.zmax;
  for (const f of fixtureBoxes()) top = Math.max(top, f.ztop);
  return gantryClearanceIssue(spec, top - machineOffset().z);
}

// ------------------------------------------------------------------ simulation
// The worker cuts the whole job first, so the finished stock and every problem are there straight away ("results").
// Playing it back is optional and only for looking: it never changes the findings.
let sim = null; // { key, only, entries, stamp, view, total, report, mode: 'result' | 'play', ready, … }
const simClient = new SimClient();
const loadGraph = new LoadGraph({ strip: $('#simLoad'), host: $('#simbar').parentElement, time: fmtTime, jump: t => { if (!sim?.ready) return; if (sim.mode !== 'play') { sim.mode = 'play'; setSimPaths(); } simJump(t); } });
const simUsable = o => o.status === 'ok' && o.moves?.length && o.visible !== false;
const simPaths = { result: false, play: true }; // toolpath lines hide the finished surface, so results start without them

// What the setups before this one left of the block, and what to tell the user about it.
function carried() {
  const setups = [], names = [], missing = [], odd = [], b = state.part?.bounds;
  const at = state.setups.findIndex(s => s.id === state.activeSetup);
  for (const su of b && at > 0 ? state.setups.slice(0, at) : []) {
    const cuts = (su.liveOps || su.ops || []).filter(o => o.visible !== false && !toolless(o)), done = cuts.filter(o => simUsable(o) && toolById(o.toolId));
    if (!cuts.length) continue;
    const rel = between(su.rotation || [0, 0, 0], state.part.rotation, [b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin]);
    if (!rel) { odd.push(su.name); continue; }
    if (done.length < cuts.length) missing.push(su.name);
    if (!done.length) continue;
    const [xmax, ymax, zmax] = rel.partSize, stock = stockAround({ xmin: 0, ymin: 0, zmin: 0, xmax, ymax, zmax }, blockOf(state.setups.indexOf(su)));
    names.push(su.name);
    setups.push({ stock, M: rel.M, t: rel.t, ops: done.map(o => ({ tool: toolById(o.toolId), moves: o.moves })) });
  }
  if (setups.length && state.setups.slice(1, at + 1).some(su => { const s = stockOf(su); return s.same && s.only; })) { // the loose stock is not on the machine any more
    let thin = 0.3;
    for (const su of state.setups.slice(0, at)) for (const o of su.liveOps || su.ops || []) if (o.type === 'contour2d' && o.visible !== false) {
      const side = !between(rotationOf(su), state.part.rotation, [1, 1, 1])?.M[2][2]; // stands on edge here: the width of a tab is upright
      thin = Math.max(thin, o.params?.tabs ? 0.4 + Math.max(Number(o.params.tabHeight) || 0, side ? Number(o.params.tabWidth) || 0 : 0) : 0, Number(o.params?.onionSkin) > 0 ? 0.3 + Number(o.params.onionSkin) : 0);
    }
    setups.push({ ops: [], only: { loops: partShadow(), thin } });
  }
  const notes = [];
  if (names.length) notes.push(`Starting from what ${names.join(', ')} left`);
  if (missing.length) notes.push(`${missing.join(', ')}: some operations have no toolpath, so some material may still be shown`);
  if (odd.length) notes.push(`${odd.join(', ')} can’t be carried over (not a quarter turn from this side), so that material is still shown`);
  return { setups, key: carryKey(setups), note: notes.join('. '), missing: missing.length > 0 };
}
// revision() of this setup's job, plus what it starts from
const jobStamp = ops => revision(state, ops) + carried().key + (activeSetup()?.held ? 'held' : '');

function simJob(list, extra = {}) {
  const entry = o => ({ op: { id: o.id, type: o.type, name: o.name, tabs: !!o.params?.tabs || Number(o.params?.onionSkin) > 0 }, tool: toolById(o.toolId), moves: o.moves, feeds: o.feeds, seconds: o.stats?.seconds });
  const job = { stock: stockBox(), entries: list.map(entry), rapid: state.machine.limits.rapid, fixtures: fixtureBoxes(), spindle: spindleOf(), ...extra }, c = carried();
  if (c.setups.length) Object.assign(job, { carry: c.setups, carryKey: JSON.stringify([job.stock, job.maxCells, c.key]) });
  if (state.part && !activeSetup()?.held) job.hold = { loops: partShadow(), thin: holdThin() }; // is the part still held? (cam/holding.js)
  return job;
}
// The operation in an earlier setup that went round the outside of the part, and whether it left tabs or a skin
function cutOutBefore() {
  for (const su of state.setups.slice(0, Math.max(0, setupIndex())).reverse()) { const op = (su.liveOps || su.ops || []).findLast(o => o.type === 'contour2d' && o.visible !== false && !/inner/i.test(o.params?.side || '')); if (op) return { su, op, tabs: !!op.params?.tabs || Number(op.params?.onionSkin) > 0 }; }
  return null;
}
// Up to this thick, what still joins the part to the stock counts as a tab or a skin
function holdThin() {
  const at = setupIndex(), cuts = state.setups.slice(0, at + 1).flatMap(su => su.id === state.activeSetup ? state.ops : su.liveOps || su.ops || []).filter(o => o.type === 'contour2d' && o.visible !== false);
  return Math.max(1, ...cuts.map(o => Math.max(o.params?.tabs ? 0.4 + (Number(o.params.tabHeight) || 0) : 0, Number(o.params?.onionSkin) > 0 ? 0.3 + Number(o.params.onionSkin) : 0)));
}
const simList = only => (only ? only.map(opById).filter(Boolean) : state.ops).filter(simUsable);
const simKey = only => JSON.stringify([only, jobStamp(visibleOps())]);

const startSim = only => openSim(only, 'play');
const showResult = only => openSim(only, 'result');

// only: simulate just these operations, starting from the stock left by the ones before them.
async function openSim(only, mode) {
  await ensureEarlier();
  const ids = only ? only.map(o => o.id) : null, list = simList(ids);
  if (!list.length) return toast('Generate toolpaths first', 'warn');
  if (movePartOn) setMovePart(false); setupEdit?.reset();
  const key = simKey(ids);
  if (sim?.key === key) { // already worked out (or on its way)
    sim.mode = mode;
    if (sim.ready) mode === 'play' ? playSim(0) : simResult();
    return;
  }
  const before = ids ? state.ops.slice(0, state.ops.indexOf(list[0])).filter(simUsable) : [];
  const memory = Math.min(8, navigator.deviceMemory || 4) * 24e6; // for checkpoints, which make scrubbing quick
  const job = simJob(list, { before: before.map(o => ({ tool: toolById(o.toolId), moves: o.moves })), maxCells: 2000000, memory });
  // the previous stock stays on screen until the new one is ready
  const mine = sim = {
    key, only: ids, entries: job.entries, stock: job.stock, mode, ready: false, view: sim?.view || null, raf: sim?.raf || 0,
    stamp: ids ? null : jobStamp(visibleOps()), carried: carried().note, names: list.map(o => o.name).join(', '), before: before.length,
    total: 0, playing: false, compare: true, queue: [], shown: { t: 0, seq: 0 }, ei: -1, n: 0,
  };
  $('#simbar').classList.add('on'); simBusy(0);
  if (!sim.view) { viewer.setTool(job.entries[0].tool, spindleOf()); viewer.warm(StockView.sample(), viewer.toolObj); }
  try {
    const r = await simClient.run(job, state.part.geometry.attributes.position.array, modelVersion, { view: true, compare: mode === 'result', progress: simBusy });
    if (sim !== mine) return;
    for (const h of r.report.holder) h.tool = toolById(h.tool.id) || h.tool;
    Object.assign(mine, { report: r.report, total: r.total, compare: mode === 'result' });
    saveReport(mine.stamp, r.report);
  } catch (e) {
    if (e.cancelled || sim !== mine) return;
    stopSim(); toast('The simulation failed: ' + e.message, 'err');
  }
}
function simBusy(fraction) { simBar(`${sim?.view ? 'Updating' : 'Working out'} the result… ${Math.round(fraction * 100)}%`, true); }
function simBar(title, busy) {
  $('#simTitle').textContent = title; $('#simTitle').title = title;
  $('#simbar').classList.toggle('busy', busy);
  $('#simbar').querySelectorAll('button:not(#simClose), input, select').forEach(e => { e.disabled = busy; });
}
simClient.onPatch = p => {
  if (!sim) return;
  if (!sim.ready) simReady(p);
  else if (p.n < sim.n) return; // asked for before the last jump
  else if (p.n > 0 && p.n === sim.jump?.n) simLanded(p);
  else { sim.asked--; sim.queue.push(p); }
};

// The finished stock arrived: swap it in for whatever was there.
function simReady(p) {
  const old = sim.view, first = !state._viewBefore;
  sim.view = new StockView(sim.stock); sim.view.apply(p);
  Object.assign(sim, { ready: true, shown: p, ei: -1 });
  if (first) state._viewBefore = { part: state.view.part, stock: state.view.stock, paths: state.view.paths };
  state.view.part = false; refreshScene();
  $('#simStock').checked = true;
  viewer.setSimMesh(sim.view.group); old?.dispose();
  simBar('', false); simFindings();
  loadGraph.set(loadSeries(sim.entries, new Timeline(sim.entries, state.machine.limits.rapid), e => { const o = opById(e.op.id); return o?.moves === e.moves ? o.trace : null; }));
  const from = [sim.carried, sim.before ? `Starting from the stock left by ${sim.before} earlier operation(s)` : ''].filter(Boolean).join('. ');
  if (from) toast(from);
  cancelAnimationFrame(sim.raf);
  let last = performance.now();
  const tick = now => { if (!sim) return; const dt = Math.min(0.1, Math.max(0, now - last) / 1000); last = now; if (sim.playing) simStep(dt); if (sim) sim.raf = requestAnimationFrame(tick); };
  sim.raf = requestAnimationFrame(tick);
  if (sim.mode === 'play') playSim(0); else simResult();
}

// ---- moving through time. Jumping (slider, results, start) shows one moment; playing asks the worker for the next few
// frames ahead of time, so an occasional slow one doesn't show.
function simJump(t, then) {
  sim.playing = false; sim.queue = []; sim.asked = 0;
  if (sim.jump) { sim.jump.t = t; sim.jump.then = then; return simChrome(); } // one at a time: goes on to the latest place asked for
  sim.jump = { t, then };
  simAsk(); simChrome();
}
function simAsk() {
  const j = sim.jump; j.n = ++sim.n; j.asked = j.t; j.compare = sim.compare;
  simClient.seek(j.t, { n: j.n, ms: 120, applied: sim.shown.seq, edges: 'now', compare: sim.compare });
}
function simLanded(p) {
  const j = sim.jump;
  simShow([p]);
  if (j.t !== j.asked || j.compare !== sim.compare || p.t < Math.min(j.t, sim.total) - 1e-6) return simAsk(); // not there yet, or a newer target
  sim.jump = null; simChrome(); j.then?.();
}
function simStep(dt) {
  const speed = Number($('#simSpeed').value), step = Math.max(1 / 60, Math.min(1 / 20, dt)) * speed;
  const reached = () => (sim.queue.at(-1) || sim.shown).t;
  while (sim.asked + sim.queue.length < 6 && (sim.target < sim.total || (!sim.asked && reached() < sim.total))) {
    sim.target = Math.min(sim.total, sim.target + step); sim.asked++;
    simClient.seek(sim.target, { n: sim.n, ms: 40, compare: sim.compare });
  }
  sim.clock = Math.min(sim.clock + dt * speed, reached());
  let n = 0;
  while (n < sim.queue.length && sim.queue[n].t <= sim.clock + 1e-9) n++;
  if (n) simShow(sim.queue.splice(0, n));
  viewer.animating();
  if (sim.shown.t >= sim.total - 1e-6) simFinished();
}
// Draw patches in order; of a chunk that is in several, only the last one matters.
function simShow(patches) {
  const last = patches.at(-1), chunks = new Map(); let walls = null, edges = null;
  for (const p of patches) { for (const c of p.chunks) chunks.set(`${c.a},${c.b}`, c); walls = p.walls || walls; edges = p.edges || edges; }
  sim.view.apply({ chunks: [...chunks.values()], walls, edges });
  sim.shown = { t: last.t, seq: last.seq, tool: last.tool };
  viewer.invalidate();
  const at = last.tool, e = sim.entries[at?.ei];
  if (e && (sim.mode === 'play')) {
    if (at.ei !== sim.ei) { sim.ei = at.ei; viewer.setTool(e.tool, spindleOf()); }
    simMove(at.p);
    status(`Simulating: ${e.op.name} · T${e.tool.number}`);
  }
  if (!sim.jump || !sim.dragging) $('#simSlider').value = Math.round(1000 * last.t / Math.max(1e-9, sim.total));
  $('#simTime').textContent = `${fmtTime(last.t)} / ${fmtTime(sim.total)}`;
  loadGraph.at(last.t, sim.mode === 'result');
}
function playSim(from) {
  Object.assign(sim, { mode: 'play', compare: from === 0 ? false : sim.compare });
  setSimPaths(); setCompareUi();
  simJump(from, () => { Object.assign(sim, { playing: true, clock: sim.shown.t, target: sim.shown.t, asked: 0 }); simChrome(); });
}
// Straight to the finished stock, coloured by how far it is from the part.
function simResult() {
  sim.mode = 'result'; sim.compare = true;
  setSimPaths(); setCompareUi();
  viewer.hideTool(); viewer.parkMachine(); sim.ei = -1;
  simJump(sim.total);
  status('Ready');
}
function simFinished() {
  const { gouges, leftover: l } = sim.report;
  const bad = gouges.size || l.walls.maxMm > 0.05 || l.floors.maxMm > 0.05;
  if (bad) { sim.compare = true; setCompareUi(); }
  simJump(sim.total);
  showSimReport(sim.report);
}
function simChrome() {
  if (!sim?.ready) return;
  $('#simPlay').innerHTML = icon(sim.playing ? 'pause' : 'simulate');
  $('#simResult').classList.toggle('on', sim.mode === 'result');
  const what = sim.only ? sim.names : 'all operations';
  simBar(sim.mode === 'result' ? `Result: ${what}` : `Simulating: ${what}`, false);
}
function setSimPaths() {
  const on = simPaths[sim.mode];
  $('#simPaths').checked = on; state.view.paths = on; viewer.setAllToolpathsVisible(on); renderViewToggles();
}
// How many problems there are, as a button that opens the report.
function simFindings() {
  const items = simProblems(sim.report), n = items.length, b = $('#simFound'), bad = items.some(i => i.kind === 'bad');
  b.textContent = !n ? 'No problems' : bad ? `${n} problem${n > 1 ? 's' : ''}` : `${n} to check`; // (such as material left by a job that isn't finished yet)
  b.className = !n ? 'ok' : bad ? 'bad' : 'warn';
}
function stopSim() {
  if (!sim) return;
  cancelAnimationFrame(sim.raf);
  const { view } = sim;
  sim = null; simClient.cancel();
  viewer.setSimMesh(null); view?.dispose(); viewer.hideTool(); viewer.parkMachine(); showStill();
  simBar('', false); // (closed while still working: the buttons were off)
  $('#simbar').classList.remove('on'); $('#cmpLegend')?.classList.add('hidden'); loadGraph.set(null);
  if (state._viewBefore) { Object.assign(state.view, state._viewBefore); state._viewBefore = null; refreshScene(); }
}
// The job changed while its result was on screen: work it out again, or close it if there is nothing left to show.
let simStaleT = null;
function simFollowEdits() {
  clearTimeout(simStaleT);
  if (!sim || planInProgress) return;
  simStaleT = setTimeout(() => {
    if (!sim || planInProgress || sim.key === simKey(sim.only)) return;
    if (state.ops.some(o => o.visible !== false && !toolless(o) && ['running', 'pending', 'fixing'].includes(o.status))) { // comes back here once generated
      if (sim.ready) { if (sim.playing) simJump(sim.clock); $('#simTitle').textContent = 'Out of date: toolpaths changed'; }
      return;
    }
    const list = simList(sim.only);
    if (list.length) openSim(sim.only ? list : null, 'result'); else stopSim();
  }, 300);
}
// After generating: show the finished stock without being asked (Settings → General can turn this off).
function autoResult() {
  if (state.settings.autoResult !== false && !planInProgress && !wizard && state.ops.some(simUsable)) showResult();
}
const spindleOf = () => { // the real collet nut and spindle of a CAD machine (null: use the tool's holder)
  if (!useCadModel()) return null;
  const c = state.machine.cad, k = `${c.spindle}|${c.R}|${c.nose}`;
  if (spindleCache.data !== machineCad || spindleCache.k !== k) spindleCache = { data: machineCad, k, shape: spindleShape(machineCad, c) };
  return spindleCache.shape;
};
let spindleCache = {};
// Tool tip in setup coords -> tool + (if there is a simple or CAD machine) the moving machine axes.
function simMove(p) {
  viewer.moveTool(p[0], p[1], p[2]);
  if (useSimpleModel() || useCadModel()) {
    const o = machineOffset(), tool = useCadModel() && sim?.entries[sim.ei]?.tool;
    viewer.poseMachine(p[0] - o.x, p[1] - o.y, p[2] - o.z, tool ? holderGeom(tool).stickout : undefined);
  }
}
// Keep a whole-job result for Job review, if the job is still the one that was simulated.
function saveReport(stamp, r) {
  if (!stamp || stamp !== jobStamp(visibleOps())) return;
  reports.set(state.activeSetup, {
    stamp, timing: r.timing, gouges: r.gouges.size, fixtures: r.clamps.length, holders: r.holder.length, shanks: r.shank.length,
    hold: r.hold ? r.hold.state : '', wall: r.leftover.walls.maxMm, floor: r.leftover.floors.maxMm, resolution: r.resolution,
    findings: [...r.gouges, ...r.clamps, ...r.shank, ...r.holder.map(({ tool, ...h }) => h)].slice(0, 30),
  });
  refreshReview();
}
$('#simPlay').onclick = () => {
  if (!sim) return startSim();
  if (!sim.ready) return;
  if (sim.playing) simJump(sim.clock); // stop exactly here
  else playSim(sim.mode === 'result' || sim.shown.t >= sim.total - 1e-6 ? 0 : sim.shown.t);
};
$('#simResult').onclick = () => { if (sim?.ready) simResult(); };
$('#simFound').onclick = () => { if (sim?.ready) showSimReport(sim.report); };
$('#simSlider').oninput = e => {
  if (!sim?.ready) return;
  if (sim.mode !== 'play') { sim.mode = 'play'; setSimPaths(); }
  sim.dragging = true; simJump(sim.total * e.target.value / 1000);
};
$('#simSlider').onchange = () => { if (sim) sim.dragging = false; };
$('#simClose').onclick = stopSim;
$('#simResume').onclick = () => { if (sim?.ready) { if (sim.playing) simJump(sim.clock); resumeFromSim(); } };
$('#simStock').onchange = e => { if (sim?.view) viewer.setSimMesh(e.target.checked ? sim.view.group : null); };
$('#simPaths').onchange = e => { if (sim) simPaths[sim.mode] = e.target.checked; state.view.paths = e.target.checked; viewer.setAllToolpathsVisible(e.target.checked); renderViewToggles(); };
{ // "Compare" checkbox: colour the stock by how far it is from the finished part, with a legend
  const lab = document.createElement('label'); lab.className = 'chk'; lab.title = 'Colour the stock by how much material is left (or over-cut) compared to the part';
  lab.innerHTML = '<input type="checkbox" id="simCmp" /> Compare';
  $('#simPaths').closest('label').after(lab);
  const lg = document.createElement('div'); lg.id = 'cmpLegend'; lg.className = 'cmp-legend hidden';
  lg.innerHTML = '<b>Stock vs part</b>' + COMPARE_LEGEND.map(l => `<span><i style="background:${l.color}"></i>${esc(l.label)}</span>`).join('');
  $('#simbar').appendChild(lg);
  $('#simCmp').onchange = e => { if (!sim?.ready) return; sim.compare = e.target.checked; setCompareUi(); if (!sim.playing) simJump(sim.jump ? sim.jump.t : sim.shown.t, sim.jump?.then); };
}
function setCompareUi() {
  $('#simCmp').checked = sim.compare;
  $('#cmpLegend').classList.toggle('hidden', !sim.compare);
}

// ------------------------------------------------------------------ modal helper
function modal({ title, iconName = 'cube', body, foot = '', narrow = false }) {
  const m = $('#modal');
  m.className = 'modal' + (narrow ? ' narrow' : '');
  m.innerHTML = `<div class="modal-head">${icon(iconName, 20)}<h3>${title}</h3><button class="ghost x" id="mClose">${icon('close')}</button></div><div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}`;
  $('#modalBack').classList.remove('hidden');
  m.querySelector('#mClose').onclick = closeModal;
  return m;
}
function closeModal() { $('#modalBack').classList.add('hidden'); $('#modal').innerHTML = ''; }
$('#modalBack').addEventListener('mousedown', e => { if (e.target.id === 'modalBack') closeModal(); });

// ------------------------------------------------------------------ machine dialog
// Any picture -> JPEG/PNG data URL, long side <= 1600 px.
async function imageToDataUrl(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('unsupported image')); i.src = url; });
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9);
  } finally { URL.revokeObjectURL(url); }
}
async function loadMachineFile(file, { keepSettings = false, silent = false } = {}) {
  busy(`Loading machine model ${file.name}`);
  try {
    const obj = await loadModelFile(file);
    machineRaw = obj;
    state.machine.modelName = file.name;
    buildMachineObject();
    if (!silent) await store.put('machineFile', { name: file.name, blob: file });
    if (!keepSettings && machineStats) {
      state.machine.envelope = { min: [0, 0, 0], max: machineStats.size.map(v => +v.toFixed(1)) };
      state.machine.name = file.name.replace(/\.[^.]+$/, '');
    }
    refreshScene();
  } catch (e) { toast(`Could not load machine model: ${e.message}`, 'err'); console.error(e); }
  busy(null);
}
const useCadModel = () => !!machineCad && state.machine.modelSource === 'cad' && validCadConfig(state.machine.cad) && state.machine.cad.key === machineCad.key;
const useSimpleModel = () => !!state.machine.simpleModel && (state.machine.modelSource === 'simple' || !state.machine.modelName);
// Shows either the simple moving machine or the loaded 3D model file (static).
function showMachineObject(outer) {
  if (useCadModel()) viewer.setMachineRig(buildCadRig(THREE, machineCad, state.machine.cad, state.view.machineHidden || {}));
  else if (useSimpleModel()) viewer.setMachineRig(buildMachine(THREE, state.machine.simpleModel));
  else viewer.setMachine(outer);
}
function buildMachineObject() {
  if (!machineRaw) { showMachineObject(null); machineStats = null; return; }
  const inner = new THREE.Group();
  if (machineRaw.parent) machineRaw.parent.remove(machineRaw);
  inner.add(machineRaw);
  const s = UNIT_SCALE[state.machine.units] || 1;
  inner.scale.setScalar(s);
  if (state.machine.upAxis === 'Y') inner.rotation.x = Math.PI / 2;
  const outer = new THREE.Group(); outer.add(inner);
  outer.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(inner);
  inner.position.sub(b.min);
  outer.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(inner);
  let tris = 0; machineRaw.traverse(o => { if (o.isMesh) { tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; o.material.transparent = true; o.material.opacity = 0.9; } });
  machineStats = { min: b2.min.toArray(), max: b2.max.toArray(), size: b2.getSize(new THREE.Vector3()).toArray(), triangles: Math.round(tris), surfaces: horizontalSurfaces(outer) };
  showMachineObject(outer);
}

// Large upward-facing flat surfaces (bed, spoilboard, rails, beam tops) with exact heights:
// gives the AI hard numbers to anchor what it sees in the renders.
function horizontalSurfaces(obj) {
  let geo;
  try { geo = flatten(obj); } catch { return []; }
  const p = geo.attributes.position.array, bins = new Map();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  for (let i = 0; i < p.length; i += 9) {
    a.set(p[i], p[i + 1], p[i + 2]); b.set(p[i + 3], p[i + 4], p[i + 5]); c.set(p[i + 6], p[i + 7], p[i + 8]);
    n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a));
    const area = n.length() / 2;
    if (area < 1e-6 || n.z / (2 * area) < 0.97) continue;
    const z = Math.round((a.z + b.z + c.z) / 3);
    const s = bins.get(z) || { z, area: 0, xmin: Infinity, ymin: Infinity, xmax: -Infinity, ymax: -Infinity };
    s.area += area;
    for (const v of [a, b, c]) { s.xmin = Math.min(s.xmin, v.x); s.xmax = Math.max(s.xmax, v.x); s.ymin = Math.min(s.ymin, v.y); s.ymax = Math.max(s.ymax, v.y); }
    bins.set(z, s);
  }
  geo.dispose();
  return [...bins.values()].sort((x, y) => y.area - x.area).slice(0, 10)
    .map(s => ({ z: s.z, area_mm2: Math.round(s.area), x: [Math.round(s.xmin), Math.round(s.xmax)], y: [Math.round(s.ymin), Math.round(s.ymax)] }));
}

// ---- Add Machine wizard (machinewizard.js): import a CAD machine with its part tree, motion and limits
function openMachineWizard(file = null) {
  if (planInProgress || TaskPanel.current) return toast('Wait for the current task to finish', 'warn');
  wizard?.close(); closeModal(); closeMenus(); stopSim(); stopPick(); if (movePartOn) setMovePart(false); setupEdit?.reset();
  const m = state.machine;
  wizard = openWizard({
    icon, esc, toast, viewer, controllers: POSTS, limits: m.limits, name: useCadModel() ? m.name : '', aiName,
    buildRig: (data, cfg, hidden) => buildCadRig(THREE, data, cfg, hidden),
    onOpen: () => { viewer.setupGroup.visible = viewer.grid.visible = false; viewer.setMachineVisible(true); viewer.setEnvelope(null); },
    onClose: () => { wizard = null; viewer.setupGroup.visible = viewer.grid.visible = true; buildMachineObject(); refreshScene(); state.part ? viewer.fit(new THREE.Vector3(1, -1.2, 0.9)) : viewer.fitMachine(); },
    pickFile: (accept, fn) => { const fi = $('#fileInput'); fi.accept = accept; fi.value = ''; fi.onchange = () => fi.files[0] && fn(fi.files[0]); fi.click(); },
    otherFile: async f => { m.modelSource = 'file'; await loadMachineFile(f); persist(); renderTree(); renderProps(); openMachineDialog(); viewer.fitMachine(); },
    ask: async ({ signal, onStatus, ...q }) => (await streamAI({
      provider: state.provider, model: state.models[state.provider] || undefined, prompt: machineWizardPrompt(q), signal,
      onEvent: ev => { if (ev.type === 'status') onStatus(ev.text); else if (ev.type === 'usage') renderUsage(ev.usage); },
    })).json,
    save: async ({ data, cfg, hidden, limits, name }) => {
      await store.put('machineCad', data); // first: the settings below are no use without the shapes
      await store.del('machineFile');
      const n = machineNumbers(cfg);
      machineCad = data; machineRaw = null;
      Object.assign(m, { cad: cfg, modelSource: 'cad', modelName: cfg.file, name: name || m.name, units: 'mm', upAxis: 'Z', envelope: n.envelope, tableZ: n.tableZ, ai: null, limits: { ...m.limits, ...limits } });
      state.post.post = m.limits.controller;
      state.view.machineHidden = hidden; state.view.machine = true;
      state.placement = null; for (const su of state.setups) su.placement = null; // centre the stock on the new bed
      for (const op of state.ops) if (op.moves) op.status = 'pending';
      persist(); renderTree(); renderProps();
    },
  }, { file, current: useCadModel() && !file ? { data: machineCad, cfg: m.cad, hidden: state.view.machineHidden || {} } : null });
}

function openMachineDialog() {
  const m = state.machine, l = m.limits;
  const fieldsHtml = (rows) => rows.map(([k, label, unit, val]) => `<label>${label}</label><div class="unit"><input data-k="${k}" value="${esc(val)}" />${unit ? `<span>${unit}</span>` : ''}</div>`).join('');
  const ai = m.ai;
  const sm = m.simpleModel;
  const simpleDef = sm ? { x: sm.travel.x, y: sm.travel.y, z: sm.travel.z, c: sm.clearance }
    : { x: +(m.envelope.max[0] - m.envelope.min[0]).toFixed(1), y: +(m.envelope.max[1] - m.envelope.min[1]).toFixed(1), z: +(m.envelope.max[2] - m.envelope.min[2]).toFixed(1), c: 150 };
  // heights of a CAD machine are shown from the top of its bed (the work plate), not from the floor
  const cad = useCadModel() ? m.cad : null, plate = cad ? cad.bedBase : 0, plateName = cad?.bedPart || 'bed in your model';
  const fromPlate = v => Math.round((Number(v) - plate) * 10) / 10;
  const dlg = modal({
    title: 'Machine setup', iconName: 'machine',
    body: `<div class="cols"><div>
      <div class="ai-card"><b>${icon('machine', 15)} ${useCadModel() ? 'Your machine: ' + esc(m.cad.file) : 'Have your machine in CAD?'}</b>
        <p>${useCadModel() ? 'Change how parts look, what moves, the travel or the bed.' : 'Add it from Fusion or a STEP file. It keeps your part names, stands itself upright and moves in the simulation.'}</p>
        <div style="display:flex;gap:8px;margin-top:8px"><button class="primary" id="mWizard">${icon('machine', 15)}${useCadModel() ? 'Edit my machine' : 'Add my machine'}</button>${useCadModel() ? `<button id="mCadRemove">${icon('trash', 15)}Remove</button>` : ''}</div></div>
      <div class="ai-card"><b>${icon('ai', 15)} Tell Datum CAM what your machine is</b>
        <textarea id="mDesc" rows="3" style="width:100%;margin:8px 0" placeholder="e.g. my machine is a PrintNC with 330x330mm and 150mm Z and I use grblHAL">${esc(m.description || '')}</textarea>
        <button class="primary" id="mDescribe">${icon('spark', 15)}Set up my machine</button>
        <p style="margin-top:8px">${aiName()} fills in the ${useCadModel() ? 'controller and safe cutting limits. Your travel and bed height stay as they are in your CAD machine.' : 'travel, controller and safe cutting limits.'} You can change anything on the right.</p></div>
      ${ai ? `<div class="ai-card"><p><b>${esc(ai.name || m.name)}</b> · ${esc(ai.machineType || '')} · confidence ${Math.round((ai.confidence || 0) * 100)}%</p>${ai.travel ? `<p>Travel ${esc(ai.travel.x)} × ${esc(ai.travel.y)} × ${esc(ai.travel.z)} mm</p>` : ''}${ai.toolChange ? `<p><b>Tool changes:</b> ${esc(ai.toolChange)}</p>` : ''}<p>${esc(ai.notes || '')}</p>
        ${ai.scaleLooksWrong ? `<p class="warn-txt">The AI thinks the model scale is wrong — try units: ${esc(ai.suggestedUnits)}</p>` : ''}${ai.upAxisLooksWrong ? '<p class="warn-txt">The AI thinks the up-axis is wrong — try switching Y/Z.</p>' : ''}</div>` : ''}
      <h5>SIMPLE MODEL FROM A PICTURE</h5>
      <div class="ai-card" id="mSimple">
        <div class="drop-zone" id="mPicDrop">${icon('upload', 22)}<div style="margin-top:4px"><b>Drop, paste (Ctrl+V) or click to add a picture of your machine</b></div><small>A screenshot of your CAD is fine · optional</small></div>
        <div id="mPicPrev" style="display:none;align-items:center;gap:8px;margin-top:8px"><img id="mPicImg" style="max-height:90px;max-width:160px;border-radius:6px" /><button id="mPicRemove">${icon('trash', 15)}Remove picture</button></div>
        <div class="fields" style="margin-top:10px">${fieldsHtml([['sm.x', 'X travel', 'mm', simpleDef.x], ['sm.y', 'Y travel', 'mm', simpleDef.y], ['sm.z', 'Z travel', 'mm', simpleDef.z], ['sm.c', 'Bed to bottom of gantry', 'mm', simpleDef.c]])}</div>
        <button class="primary" id="mBuildSimple" style="margin-top:8px">${icon('spark', 15)}Build model</button>
        ${m.simpleModel ? `<p class="ok-txt" style="margin-top:6px">A simple ${esc(m.simpleModel.type)} model is set up.${m.simpleModel.notes ? ' ' + esc(m.simpleModel.notes) : ''}</p>` : '<p style="margin-top:6px">Without a picture a default blocky machine is built from your numbers. The model moves with the tool in the simulation and warns if the part is too tall to fit under the gantry.</p>'}
        ${m.simpleModel && m.modelName ? `<div class="fields" style="margin-top:6px"><label>Show</label><select id="mSource"><option value="simple" ${m.modelSource !== 'file' ? 'selected' : ''}>Simple model</option><option value="file" ${m.modelSource === 'file' ? 'selected' : ''}>Loaded 3D model</option></select></div>` : ''}
      </div>
      <h5>OPTIONAL: 3D MODEL OF YOUR MACHINE</h5>
      <div class="drop-zone" id="mDrop">${icon('upload', 22)}<div style="margin-top:4px"><b>${m.modelName ? esc(m.modelName) : 'Drop a machine model here (optional)'}</b></div> <small>STL · STEP · OBJ · GLB · 3MF · IGES</small></div>
      <div class="fields" style="margin-top:10px">
        <label>Model units</label><select id="mUnits">${Object.keys(UNIT_SCALE).map(u => `<option ${u === m.units ? 'selected' : ''}>${u}</option>`).join('')}</select>
        <label>Model up axis</label><select id="mUp"><option ${m.upAxis === 'Z' ? 'selected' : ''}>Z</option><option ${m.upAxis === 'Y' ? 'selected' : ''}>Y</option></select>
      </div>
      <div style="display:flex;gap:8px;margin-top:8px"><button id="mAnalyze" ${machineRaw ? '' : 'disabled'}>${icon('spark', 15)}Read the 3D model with AI</button>${machineRaw ? `<button id="mRemove">${icon('trash', 15)}Remove model</button>` : ''}</div>
    </div><div>
      <div class="fields"><label>Machine name</label><input data-k="name" value="${esc(m.name)}" /></div>
      <h5>WORK ENVELOPE (MM)</h5>
      <div class="fields">${fieldsHtml([['env.min.0', 'Min X', 'mm', m.envelope.min[0]], ['env.max.0', 'Max X', 'mm', m.envelope.max[0]], ['env.min.1', 'Min Y', 'mm', m.envelope.min[1]], ['env.max.1', 'Max Y', 'mm', m.envelope.max[1]], ['env.min.2', cad ? 'Lowest tool tip' : 'Min Z (lowest tool tip)', 'mm', fromPlate(m.envelope.min[2])], ['env.max.2', cad ? 'Highest tool tip' : 'Max Z', 'mm', fromPlate(m.envelope.max[2])], ['tableZ', cad ? 'Spoilboard thickness' : 'Table / spoilboard Z', 'mm', fromPlate(m.tableZ)]])}</div>${cad ? `<p class="muted-p" style="margin:6px 0 0">These three heights are measured from the top of the <b>${esc(plateName)}</b>. Below it is negative. Enter 0 if there is no spoilboard.</p>` : ''}<p class="muted-p" style="margin:6px 0 0">Move the part on the bed in Setup → Position on machine.</p>
      <h5>CUTTING LIMITS — TOOLPATHS NEVER EXCEED THESE</h5>
      <div class="fields">${fieldsHtml([['maxFeedXY', 'Max feed XY', 'mm/min', l.maxFeedXY], ['maxFeedZ', 'Max feed Z', 'mm/min', l.maxFeedZ], ['rapid', 'Rapid rate', 'mm/min', l.rapid], ['minRPM', 'Min spindle', 'rpm', l.minRPM], ['maxRPM', 'Max spindle', 'rpm', l.maxRPM], ['maxDOC', 'Max depth of cut', 'mm', l.maxDOC], ['maxDOCxD', 'Max depth of cut', '×D', l.maxDOCxD], ['maxWOC', 'Max width of cut', 'mm', l.maxWOC], ['maxSlotDepth', 'Max full-width slot depth', 'mm', l.maxSlotDepth], ['maxSlotDepthxD', 'Max slot depth', '×D', l.maxSlotDepthxD], ['maxToolDiameter', 'Max tool diameter', 'mm', l.maxToolDiameter]])}
        <label>Controller</label><select data-k="controller">${Object.entries(POSTS).map(([k, p]) => `<option value="${k}" ${k === l.controller ? 'selected' : ''}>${p.name}</option>`).join('')}</select></div>
      <h5>YOUR PREFERENCES ON THIS MACHINE</h5>
      <div class="fields"><label>Coolant<small>A setup or a single operation can differ</small></label><select data-k="coolant">${COOLANTS.map(c => `<option value="${c}" ${c === (m.coolant || 'off') ? 'selected' : ''}>${COOLANT_NAMES[c]}</option>`).join('')}</select>
        ${fieldsHtml([['tabs.width', 'Tab width', 'mm', tabSize().width], ['tabs.height', 'Tab height', 'mm', tabSize().height]])}</div>
    </div></div>`,
    foot: `<button id="mFit">${icon('fit', 15)}View machine</button><button id="mFromMachine" title="Read the limits and travel straight from your controller through ncSender">${icon('machine', 15)}Get settings from machine</button><span style="flex:1"></span><button id="mCancel">Cancel</button><button class="primary" id="mSave">Save machine</button>`,
  });
  const drop = dlg.querySelector('#mDrop');
  dlg.querySelector('#mWizard').onclick = () => { readForm(); openMachineWizard(); };
  const cadRemove = dlg.querySelector('#mCadRemove');
  if (cadRemove) cadRemove.onclick = async () => {
    if (!(await confirmDialog('Remove this machine model?', 'Your travel and cutting limits stay as they are. To get the model back, import the file again.', 'Remove'))) return;
    machineCad = null; delete m.cad; m.modelName = null; m.modelSource = m.simpleModel ? 'simple' : undefined;
    await store.del('machineCad'); buildMachineObject(); refreshScene(); persist(); renderProps(); openMachineDialog();
  };
  const pickFile = async f => { readForm(); if (isWizardFile(f.name)) return openMachineWizard(f); if (useCadModel()) m.modelSource = 'file'; await loadMachineFile(f, { keepSettings: !!m.ai || !!m.simpleModel }); if (m.simpleModel) m.modelSource = 'file'; buildMachineObject(); refreshScene(); persist(); closeModal(); openMachineDialog(); viewer.fitMachine(); };
  drop.onclick = () => { const fi = $('#fileInput'); fi.accept = ACCEPT; fi.value = ''; fi.onchange = () => fi.files[0] && pickFile(fi.files[0]); fi.click(); };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) pickFile(e.dataTransfer.files[0]); };
  dlg.querySelector('#mUnits').onchange = e => { m.units = e.target.value; buildMachineObject(); refreshScene(); viewer.fitMachine(); };
  dlg.querySelector('#mUp').onchange = e => { m.upAxis = e.target.value; buildMachineObject(); refreshScene(); viewer.fitMachine(); };
  dlg.querySelector('#mFit').onclick = () => { state.view.machine = true; refreshScene(); viewer.fitMachine(); };
  dlg.querySelector('#mCancel').onclick = closeModal;
  dlg.querySelector('#mFromMachine').onclick = () => { readForm(); ncGetMachineSettings(() => openMachineDialog()); };
  const rm = dlg.querySelector('#mRemove');
  if (rm) rm.onclick = async () => { readForm(); machineRaw = null; m.modelName = null; buildMachineObject(); await store.del('machineFile'); refreshScene(); closeModal(); openMachineDialog(); };
  // ---- simple model from a picture
  let pic = null;
  const picDrop = dlg.querySelector('#mPicDrop'), picPrev = dlg.querySelector('#mPicPrev');
  const setPic = async f => {
    if (!f || !(f.type || '').startsWith('image/')) return toast('That is not a picture file', 'warn');
    try {
      pic = await imageToDataUrl(f);
      dlg.querySelector('#mPicImg').src = pic; picPrev.style.display = 'flex'; picDrop.style.display = 'none';
    } catch (e) { toast('Could not read that picture: ' + e.message, 'err'); }
  };
  picDrop.onclick = () => { const fi = $('#fileInput'); fi.accept = 'image/*'; fi.value = ''; fi.onchange = () => { setPic(fi.files[0]); fi.accept = ACCEPT; }; fi.click(); };
  picDrop.ondragover = e => { e.preventDefault(); picDrop.classList.add('over'); };
  picDrop.ondragleave = () => picDrop.classList.remove('over');
  picDrop.ondrop = e => { e.preventDefault(); picDrop.classList.remove('over'); setPic(e.dataTransfer.files[0]); };
  dlg.querySelector('#mPicRemove').onclick = () => { pic = null; picPrev.style.display = 'none'; picDrop.style.display = ''; };
  const onPaste = e => {
    if (!dlg.isConnected || !dlg.querySelector('#mPicDrop')) return document.removeEventListener('paste', onPaste);
    const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith('image/'));
    if (f) { e.preventDefault(); setPic(f); }
  };
  document.addEventListener('paste', onPaste);
  const src = dlg.querySelector('#mSource');
  if (src) src.onchange = () => { m.modelSource = src.value; buildMachineObject(); refreshScene(); persist(); };
  dlg.querySelector('#mBuildSimple').onclick = async () => {
    const val = k => Number(dlg.querySelector(`[data-k="sm.${k}"]`).value);
    const travel = { x: val('x'), y: val('y'), z: val('z') }, clearance = val('c');
    if (![travel.x, travel.y, travel.z, clearance].every(v => Number.isFinite(v) && v > 0)) return toast('Fill in X, Y, Z travel and the bed-to-gantry clearance (mm)', 'warn');
    readForm();
    const finish = (spec, msg, kind) => {
      const env = envelopeOf(spec);
      m.simpleModel = spec; m.modelSource = 'simple';
      m.envelope = { min: [...env.min], max: [...env.max] }; m.tableZ = env.tableZ;
      buildMachineObject(); persist(); refreshScene(); renderTree(); renderProps();
      for (const op of state.ops) if (op.moves) op.status = 'pending';
      state.view.machine = true; refreshScene(); viewer.fitMachine();
      toast(msg, kind);
    };
    if (!pic) { closeModal(); finish(specFromNumbers({ travel, clearance }), 'Simple machine model built from your numbers', 'ok'); openMachineDialog(); return; }
    closeModal();
    const panel = new TaskPanel('Datum CAM is reading your machine picture');
    try {
      const r = await runAI(panel, { kind: 'machinePhoto', images: [{ name: 'machine', data: pic }], label: `${aiName()} is looking at your machine`, prompt: machinePhotoPrompt({ travel, clearance, notes: m.description }) });
      const j = r.json;
      panel.close();
      if (j && typeof j === 'object' && (j.bed || j.beam || j.spindle || j.frame)) finish(normalizeSpec(j, { travel, clearance }), 'Simple machine model built from your picture', 'ok');
      else finish(specFromNumbers({ travel, clearance }), 'The AI did not return usable proportions — a default shape was used', 'warn');
    } catch (e) {
      panel.close();
      if (e.cancelled) { openMachineDialog(); return; }
      finish(specFromNumbers({ travel, clearance }), 'The AI could not read the picture (' + e.message + ') — a default shape was used', 'warn');
    }
    openMachineDialog();
  };
  const readForm = () => {
    m.description = dlg.querySelector('#mDesc').value;
    dlg.querySelectorAll('[data-k]').forEach(el => {
      const k = el.dataset.k, v = el.value;
      if (k.startsWith('sm.')) return;
      if (k === 'name') m.name = v;
      else if (k === 'controller') { l.controller = v; state.post.post = v; }
      else if (k === 'coolant') { m.coolant = COOLANTS.includes(v) ? v : 'off'; syncCoolant(); }
      else if (k === 'tabs.width') setTabSize(num(v), tabSize().height);
      else if (k === 'tabs.height') setTabSize(tabSize().width, num(v));
      else if (k.startsWith('env.')) { const [, mm, a] = k.split('.'), z = a === '2' ? plate : 0; if (num(v) != null) m.envelope[mm][+a] = Math.round((num(v) + z) * 1000) / 1000; }
      else if (k === 'tableZ') { if (num(v) != null && (!cad || num(v) >= 0)) { m.tableZ = Math.round((num(v) + plate) * 1000) / 1000; if (cad && (cad.spoilboard != null || num(v) > 0)) cad.spoilboard = num(v); } }
      else l[k] = num(v) ?? l[k];
    });
  };
  const applyLimits = j => {
    if (j.suggestedLimits) for (const [k, v] of Object.entries(j.suggestedLimits)) if (k in l && v != null) l[k] = k === 'controller' ? (POSTS[v] ? v : (String(v).toLowerCase().includes('hal') ? 'grblHAL' : l[k])) : Number(v);
    state.post.post = l.controller;
  };
  const afterAI = () => { persist(); refreshScene(); renderTree(); renderProps(); for (const op of state.ops) if (op.moves) op.status = 'pending'; openMachineDialog(); };
  dlg.querySelector('#mSave').onclick = () => {
    readForm(); closeModal(); refreshScene(); renderTree(); renderProps(); persist();
    for (const op of state.ops) if (op.moves) op.status = 'pending';
    toast('Machine saved — regenerate toolpaths to apply the new limits', 'ok');
  };
  dlg.querySelector('#mDescribe').onclick = async () => {
    readForm();
    if (!m.description.trim()) return toast('Type what your machine is first', 'warn');
    closeModal();
    const panel = new TaskPanel('Datum CAM is setting up your machine');
    try {
      const r = await runAI(panel, { kind: 'describe', label: `${aiName()} is looking up your machine`, prompt: machineDescribePrompt({ description: m.description }) });
      const j = r.json;
      if (!j) throw new Error('The AI did not return machine settings. Try again.');
      if (j.machineName) m.name = j.machineName;
      if (j.travel && !cad) { // a CAD machine's travel and bed are measured: only the limits change
        const o = machineRaw ? m.envelope.min : [0, 0, 0];
        m.envelope = { min: [...o], max: [o[0] + +j.travel.x, o[1] + +j.travel.y, o[2] + +j.travel.z] };
        if (!machineRaw) m.tableZ = 0;
      }
      applyLimits(j);
      m.ai = { provider: aiName(), name: j.machineName, machineType: j.machineType, confidence: j.confidence, travel: cad ? null : j.travel, toolChange: j.toolChange, notes: j.notes };
      panel.finish(`Machine set up: ${m.name}`, []);
      setTimeout(() => panel.close(), 1500);
      afterAI();
    } catch (e) { panel.close(); if (!e.cancelled) toast('Machine setup failed: ' + e.message, 'err'); openMachineDialog(); }
  };
  dlg.querySelector('#mAnalyze').onclick = async () => {
    readForm();
    closeModal();
    const panel = new TaskPanel('Datum CAM is reading your machine model');
    try {
      let j;
      for (let pass = 0; ; pass++) { // if the model came in on its side or at the wrong scale, put it right and read it once more
        panel.phase('Rendering 4 views of the machine', { from: 0, to: 0.05, expectedMs: 800 });
        const prevView = { ...state.view };
        state.view = { machine: true, part: false, stock: false, paths: false }; refreshScene();
        viewer.setEnvelope(null, null, false);
        const shots = viewer.screenshots(['iso', 'front', 'right', 'top'], viewer.machineGroup);
        state.view = prevView; refreshScene();
        panel.status(`Measured ${machineStats.surfaces?.length || 0} flat surfaces (bed, rails…)`);
        const r = await runAI(panel, { kind: 'machine', images: shots, label: `${aiName()} is reading your machine`, prompt: machinePrompt({ stats: machineStats, units: m.units, upAxis: m.upAxis, notes: m.description }) });
        j = r.json;
        if (!j) throw new Error('The AI did not return machine settings. Try again.');
        const up = j.upAxisLooksWrong, unit = j.scaleLooksWrong && UNIT_SCALE[j.suggestedUnits] && j.suggestedUnits !== m.units ? j.suggestedUnits : null;
        if (pass || !(up || unit)) break;
        if (up) m.upAxis = m.upAxis === 'Y' ? 'Z' : 'Y';
        if (unit) m.units = unit;
        buildMachineObject(); refreshScene();
        panel.status(`${up ? 'The model was on its side: turned it upright. ' : ''}${unit ? `Changed the units to ${unit}. ` : ''}Reading it again`);
      }
      if (j.workEnvelope?.min && j.workEnvelope?.max) m.envelope = { min: j.workEnvelope.min.map(Number), max: j.workEnvelope.max.map(Number) };
      if (j.tableTopZ != null) m.tableZ = Number(j.tableTopZ);
      if (j.machineName) m.name = j.machineName;
      applyLimits(j);
      m.ai = { provider: aiName(), name: j.machineName, machineType: j.machineType, confidence: j.confidence, travel: j.travel, notes: j.notes, scaleLooksWrong: j.scaleLooksWrong, suggestedUnits: j.suggestedUnits, upAxisLooksWrong: j.upAxisLooksWrong };
      panel.close();
      afterAI();
      viewer.fitMachine();
    } catch (e) { panel.close(); if (!e.cancelled) toast('Machine analysis failed: ' + e.message, 'err'); openMachineDialog(); }
  };
}

// ------------------------------------------------------------------ tool library
// Tool table cells for the holder columns: empty = default, shown as a placeholder.
const toolCell = (t, k) => k === 'holderD' ? (t.holder?.diameter ?? '') : k === 'holderL' ? (t.holder?.length ?? '') : (t[k] ?? '');
const toolPlaceholder = (t, k) => { const g = holderGeom(t); return k === 'stickout' ? String(g.stickout) : k === 'holderD' ? String(DEFAULT_HOLDER.diameter) : k === 'holderL' ? String(DEFAULT_HOLDER.length) : ''; };
function openToolDialog() {
  state.tools.sort((a, b) => (a.number || 0) - (b.number || 0));
  const numbers = new Map(state.tools.map(t => [t.id, t.number]));
  const cols = [['number', 'T#', 50], ['name', 'Name', 170], ['type', 'Type', 120], ['diameter', 'Ø mm', 70], ['flutes', 'Flutes', 55], ['fluteLength', 'Flute len', 70], ['cornerRadius', 'Corner R', 70], ['angle', 'Angle°', 60], ['shankDiameter', 'Shank Ø', 65], ['pitch', 'Pitch', 55], ['stickout', 'Stickout', 65], ['holderD', 'Holder Ø', 65], ['holderL', 'Holder len', 70], ['material', 'Material', 85]];
  const draw = (focus = -1) => {
    const at = $('#modal .modal-body')?.scrollTop || 0;
    const dlg = modal({
      title: 'Tool library', iconName: 'tools',
      body: `<p class="muted-p" style="margin:0 0 8px">Drag a tool by the dots on its left side to any place in the list. Moving or deleting a tool numbers the list 1, 2, 3 … from the top.</p><table class="grid tool-table"><tr><th></th>${cols.map(c => `<th style="width:${c[2]}px">${c[1]}</th>`).join('')}<th></th></tr>
        ${state.tools.map((t, i) => `<tr data-row="${i}"><td><button class="grip" data-grip="${i}" title="Drag to move this tool (or use the arrow keys)" aria-label="Move T${esc(t.number)} ${esc(t.name || '')}"></button></td>${cols.map(([k]) => `<td>${k === 'type' ? `<select data-i="${i}" data-k="${k}">${Object.entries(TOOL_TYPES).map(([v, n]) => `<option value="${v}" ${v === t.type ? 'selected' : ''}>${n}</option>`).join('')}</select>` : `<input data-i="${i}" data-k="${k}" value="${esc(toolCell(t, k))}" placeholder="${esc(toolPlaceholder(t, k))}" />`}</td>`).join('')}<td><button class="ghost" data-del="${i}">${icon('trash', 15)}</button></td></tr>`).join('')}
      </table>`,
      foot: `<button id="tAdd">${icon('plus', 15)}Add tool</button><button id="tNumber" title="Number the tools from the top of the list, without gaps">Number 1, 2, 3 …</button><button id="tReset">Reset to defaults</button><span style="flex:1"></span><button class="primary" id="tDone">Done</button>`,
    });
    dlg.querySelectorAll('[data-k]').forEach(el => el.onchange = () => {
      const t = state.tools[+el.dataset.i], k = el.dataset.k;
      if (k === 'holderD' || k === 'holderL') { const v = el.value.trim() === '' ? null : num(el.value); t.holder = { ...(t.holder || {}), [k === 'holderD' ? 'diameter' : 'length']: v }; if (t.holder.diameter == null && t.holder.length == null) delete t.holder; persistSoon(); return; }
      if (k === 'stickout' && el.value.trim() === '') { delete t.stickout; persistSoon(); return; }
      t[k] = ['name', 'type', 'material'].includes(k) ? el.value : num(el.value);
      if (k === 'number') t.id = t.id || 'T' + t.number;
      persistSoon();
    });
    dlg.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
      const t = state.tools[+b.dataset.del];
      if (state.ops.some(o => o.toolId === t.id)) return toast('Tool is used by an operation', 'warn');
      state.tools.splice(+b.dataset.del, 1); renumber(state.tools); persistSoon(); draw();
    });
    const body = dlg.querySelector('.modal-body'); body.scrollTop = at;
    const place = (from, to, keep) => { if (to < 0 || to >= state.tools.length || to === from) return draw(keep ? from : -1); state.tools = moveTool(state.tools, from, to); persistSoon(); draw(keep ? to : -1); };
    dlg.querySelectorAll('[data-grip]').forEach(g => {
      const from = +g.dataset.grip, row = g.closest('tr');
      g.onkeydown = e => { const d = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (d) { e.preventDefault(); place(from, from + d, true); } };
      g.onpointerdown = e => {
        if (e.button) return;
        e.preventDefault(); row.classList.add('moving');
        // listen on the window: moving the row in the page would end a pointer capture after the first step
        const stop = new AbortController(), on = (type, fn) => window.addEventListener(type, ev => { if (ev.pointerId === e.pointerId) fn(ev); }, { signal: stop.signal });
        const rows = () => [...row.parentElement.querySelectorAll('tr[data-row]')];
        const shown = rows().map(r => r.querySelector('[data-k=number]').value); let y = e.clientY, timer = 0;
        const follow = () => { // the row goes where the pointer is, and the numbers show what they will be
          for (const o of rows()) { if (o === row) continue; const b = o.getBoundingClientRect(), mid = b.top + b.height / 2, after = row.compareDocumentPosition(o) & Node.DOCUMENT_POSITION_FOLLOWING; if (after && y > mid) o.after(row); else if (!after && y < mid) { o.before(row); break; } }
          rows().forEach((r, i) => { r.querySelector('[data-k=number]').value = shown[i]; });
        };
        timer = setInterval(() => { if (!row.isConnected) { clearInterval(timer); stop.abort(); return; } const b = body.getBoundingClientRect(), d = y < b.top + 30 ? -12 : y > b.bottom - 30 ? 12 : 0; if (d) { body.scrollTop += d; follow(); } }, 30);
        const end = keep => { clearInterval(timer); stop.abort(); if (!row.isConnected) return; keep ? place(from, rows().indexOf(row)) : draw(); };
        let idle = 0; // one move without a button can be the browser itself after the list changed; three mean the release was missed
        on('pointermove', m => { if (m.buttons) idle = 0; else if (++idle > 2) return end(true); y = m.clientY; follow(); });
        on('pointerup', () => end(true)); on('pointercancel', () => end(false));
      };
    });
    if (focus >= 0) dlg.querySelector(`[data-grip="${focus}"]`)?.focus();
    dlg.querySelector('#tAdd').onclick = () => openAddTool();
    dlg.querySelector('#tNumber').onclick = () => { renumber(state.tools.sort((a, b) => (a.number || 0) - (b.number || 0))); persistSoon(); draw(); };
    dlg.querySelector('#tReset').onclick = () => { state.tools = structuredClone(DEFAULT_TOOLS); persistSoon(); draw(); };
    dlg.querySelector('#tDone').onclick = () => {
      closeModal(); renderProps(); renderTree();
      if (state.ops.some(o => { const t = toolById(o.toolId); return t && numbers.has(t.id) && numbers.get(t.id) !== t.number; })) toast('Tool numbers changed. Post your saved programs again, and match the numbers on the machine', 'warn');
    };
  };
  draw();
}

// ---- adding tools: from a shop link (the AI reads the specs, the user confirms them) or typed in
const FIELD_NAMES = { diameter: 'Ø mm', flutes: 'Flutes', fluteLength: 'Flute len', shankDiameter: 'Shank Ø', cornerRadius: 'Corner R', angle: 'Angle°', pitch: 'Pitch', stickout: 'Stickout' };
const typeOptions = cur => Object.entries(TOOL_TYPES).map(([v, n]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${n}</option>`).join('');
function openAddTool() {
  const dlg = modal({
    title: 'Add tools', iconName: 'tools', narrow: true,
    body: `<div class="add-ways">
        <button data-way="link">${icon('ai', 22)}<b>From a store link</b><small>Paste where you bought it. The AI reads the sizes, including every cutter in a set, and you check them before they’re added.</small></button>
        <button data-way="hand">${icon('plus', 22)}<b>Type it in</b><small>Enter one cutter’s sizes yourself.</small></button>
      </div>`,
    foot: '<button id="atBack">Back to the library</button>',
  });
  dlg.querySelector('#atBack').onclick = openToolDialog;
  dlg.querySelector('[data-way=link]').onclick = () => openToolLink();
  dlg.querySelector('[data-way=hand]').onclick = () => confirmTools([{ tool: { type: 'flat', name: '', diameter: '', flutes: 2, fluteLength: '', shankDiameter: '' }, guessed: [], listed: '', add: true }], { byHand: true });
}
function openToolLink({ links = '', pasted = '', problem = '' } = {}) {
  const dlg = modal({
    title: 'Add tools from a store link', iconName: 'ai', narrow: true,
    body: `${problem ? `<div class="err-line">${esc(problem)}</div>` : ''}
      <label class="muted-p" for="tlLinks">Link to the product page. For several products, put each link on its own line (up to 5).</label>
      <textarea id="tlLinks" rows="3" style="width:100%" placeholder="https://…" spellcheck="false">${esc(links)}</textarea>
      <details ${pasted || problem ? 'open' : ''} style="margin-top:8px"><summary>Or paste the product description</summary>
        <p class="muted-p">Some shops, such as Amazon, may block apps from reading their pages. Copy the title and size details from the page and paste them here.</p>
        <textarea id="tlText" rows="6" style="width:100%" spellcheck="false">${esc(pasted)}</textarea></details>
      <p class="muted-p">The page’s text is sent to ${aiName()}. Nothing is added until you confirm the sizes.</p>`,
    foot: `<button id="tlBack">Back</button><button class="primary" id="tlRead">${icon('ai', 15)}Read the specs</button>`,
  });
  dlg.querySelector('#tlBack').onclick = openAddTool;
  dlg.querySelector('#tlLinks').focus();
  dlg.querySelector('#tlRead').onclick = () => {
    const raw = dlg.querySelector('#tlLinks').value, text = dlg.querySelector('#tlText').value.trim();
    const list = [...new Set(raw.split(/\s+/).filter(Boolean))];
    if (!list.length && !text) return toast('Paste a link or the product description first', 'warn');
    if (list.length > 5) return toast('Up to 5 links at a time', 'warn');
    closeModal(); readTools(list, text, raw);
  };
}
async function readTools(links, pasted, raw) {
  const panel = new TaskPanel('Reading your tools'), rows = [], problems = [], types = Object.keys(TOOL_TYPES);
  const jobs = [...links.map(link => ({ link })), ...(pasted ? [{ text: pasted.slice(0, 40000) }] : [])];
  try {
    for (const job of jobs) {
      try {
        let page = job;
        if (job.link) {
          panel.pos = 0; panel.phase('Opening the shop page', { from: 0, to: 0.2, expectedMs: 8000 });
          page = await readToolPage(job.link, panel.ac.signal);
          panel.status(`Read ${page.host}: ${page.title || 'product page'}`.slice(0, 140), 'ok');
        }
        const r = await runAI(panel, { kind: 'tools', label: `${aiName()} is reading the specs`, prompt: toolPagePrompt({ ...page, types }) });
        const found = toolRows(r.json, { types, library: [...state.tools, ...rows.map(x => x.tool)] });
        if (!found.length) throw new Error(cleanName(r.json?.note, 200) || 'No cutting tools found on that page.');
        rows.push(...found); panel.status(`Found ${found.length} cutter${found.length > 1 ? 's' : ''}`, 'ok');
        if (r.json.note) problems.push(cleanName(r.json.note, 300));
      } catch (e) {
        if (e.cancelled || e.name === 'AbortError' || panel.cancelled) throw Object.assign(e, { cancelled: true });
        problems.push(`${job.link ? cleanName(job.link, 60) + ': ' : ''}${e.message}`); panel.status(e.message, 'bad');
      }
    }
  } catch { panel.close(); return openToolLink({ links: raw, pasted }); }
  panel.close();
  if (!rows.length) return openToolLink({ links: raw, pasted, problem: problems.join(' ') });
  confirmTools(rows, { problems, back: () => openToolLink({ links: raw, pasted }) });
}
// The user checks (and can correct) every size here. Only "Add" changes the library.
function confirmTools(rows, { problems = [], byHand = false, back = openAddTool } = {}) {
  const has = k => rows.some(r => r.tool[k] !== undefined && r.tool[k] !== null || r.guessed.includes(k));
  const keys = byHand ? TOOL_FIELDS : ['diameter', 'flutes', 'fluteLength', 'shankDiameter', ...['cornerRadius', 'angle', 'pitch'].filter(has)];
  const cell = (r, i, k) => `<input data-i="${i}" data-k="${k}" inputmode="decimal" value="${esc(r.tool[k] ?? '')}" ${r.guessed.includes(k) ? 'class="guess" title="Not on the page: check this one"' : ''} />`;
  const type = (r, i) => `<select data-i="${i}" data-k="type">${typeOptions(r.tool.type)}</select>`;
  const help = { fluteLength: 'Length of the cutting edge', stickout: 'How far it sticks out of the holder. Blank = flute length + 10', cornerRadius: 'Bull nose only', angle: 'V-bit, chamfer, spot and drill: full tip angle', pitch: 'Taps and thread mills', shankDiameter: 'Blank = same as the cutter' };
  const dlg = modal({
    title: byHand ? 'Type in a tool' : `Check the sizes: ${rows.length} cutter${rows.length > 1 ? 's' : ''} found`, iconName: 'tools', narrow: byHand || rows.length < 1,
    body: byHand ? `<div class="fields">
        <label>Name</label><input data-i="0" data-k="name" placeholder="e.g. 1/4&quot; 2-flute up-cut" />
        <label>Type</label>${type(rows[0], 0)}
        ${keys.map(k => `<label>${{ diameter: 'Cutting diameter', fluteLength: 'Flute length', shankDiameter: 'Shank diameter', cornerRadius: 'Corner radius', angle: 'Tip angle' }[k] || FIELD_NAMES[k]}${help[k] ? `<small>${help[k]}</small>` : ''}</label><div class="unit">${cell(rows[0], 0, k)}<span>${k === 'angle' ? '°' : k === 'flutes' ? '' : 'mm'}</span></div>`).join('')}
      </div>`
      : `${problems.map(p => `<div class="warn-line">${icon('warn', 14)}<span>${esc(p)}</span></div>`).join('')}
      <p class="muted-p">Compare these with the shop page or your cutters, and correct anything that is wrong. <span class="guess-key">Yellow</span> was not on the page, so it is an estimate.</p>
      <table class="grid tool-check"><tr><th></th><th style="width:30%">Name</th><th>Type</th>${keys.map(k => `<th title="${esc(help[k] || '')}">${FIELD_NAMES[k]}</th>`).join('')}</tr>
      ${rows.map((r, i) => `<tr><td><input type="checkbox" data-add="${i}" ${r.add ? 'checked' : ''} /></td><td><input data-i="${i}" data-k="name" value="${esc(r.tool.name)}" /><small>${r.owned ? '<b>Already in your library.</b> ' : ''}${r.listed ? `Listed as: ${esc(r.listed)}` : ''}</small></td><td>${type(r, i)}</td>${keys.map(k => `<td>${cell(r, i, k)}</td>`).join('')}</tr>`).join('')}</table>`,
    foot: `<button id="tcBack">Back</button><button class="primary" id="tcAdd">Add</button>`,
  });
  const chosen = () => rows.filter((_, i) => byHand || dlg.querySelector(`[data-add="${i}"]`).checked).map(r => r.tool);
  const label = () => { const n = chosen().length, b = dlg.querySelector('#tcAdd'); b.textContent = byHand ? 'Add tool' : n ? `These are right: add ${n} tool${n > 1 ? 's' : ''}` : 'Add'; b.disabled = !n; };
  dlg.querySelectorAll('[data-k]').forEach(el => el.oninput = () => { rows[+el.dataset.i].tool[el.dataset.k] = ['name', 'type'].includes(el.dataset.k) ? el.value : el.value.trim().replace(',', '.'); el.classList.remove('guess'); });
  dlg.querySelectorAll('[data-add]').forEach(el => el.onchange = label); label();
  dlg.querySelector('#tcBack').onclick = back;
  dlg.querySelector('#tcAdd').onclick = () => {
    let list;
    try { list = toolsToAdd(chosen().map(t => ({ ...t, name: t.name || (byHand && t.diameter ? `${t.diameter} mm ${TOOL_TYPES[t.type].toLowerCase()}` : t.name) })), state.tools, () => 'T' + uid()); }
    catch (e) { return toast(e.message, 'warn'); }
    state.tools.push(...cleanTools(list, Object.keys(TOOL_TYPES), () => 'T' + uid())); persistSoon();
    toast(`Added ${list.length} tool${list.length > 1 ? 's' : ''} to your library`, 'ok');
    openToolDialog(); $('#modal .modal-body').scrollTop = 1e6;
  };
}

// ------------------------------------------------------------------ AI task panel (progress bar, live status, cancel)
const DEFAULT_MS = { plan: 120000, machine: 50000, machinePhoto: 60000, describe: 35000, chat: 35000, fix: 45000, tools: 25000 };
const EXPECTED_CHARS = { plan: 7000, machine: 1600, machinePhoto: 900, describe: 1600, chat: 900, fix: 700, tools: 1500 };
function expectedMs(kind) {
  const d = JSON.parse(localStorage.getItem('vanguard.durations') || '{}');
  return d[`${kind}:${state.provider}`] || DEFAULT_MS[kind] || 60000;
}
function recordMs(kind, ms) {
  const d = JSON.parse(localStorage.getItem('vanguard.durations') || '{}');
  const k = `${kind}:${state.provider}`;
  d[k] = d[k] ? Math.round(d[k] * 0.6 + ms * 0.4) : ms;
  localStorage.setItem('vanguard.durations', JSON.stringify(d));
}
const aiName = () => AI_NAMES[state.provider] || 'Claude';
const fmtLeft = ms => { const s = Math.ceil(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`; };

class TaskPanel {
  constructor(title, { cancel = true } = {}) {
    TaskPanel.current?.close();
    TaskPanel.current = this;
    this.ac = new AbortController(); this.cancelled = false; this.pos = 0; this.t0 = performance.now();
    const el = document.createElement('div'); el.className = 'aitask';
    el.innerHTML = `<div class="aitask-card">
      <div class="aitask-head">${icon('ai', 20)}<div><b>${esc(title)}</b><small>Using your ${aiName()} subscription · no API costs</small></div></div>
      <div class="aitask-phase">Starting…</div>
      <div class="bar"><div class="bar-fill"></div></div>
      <div class="aitask-time"><span class="tk-pct">0%</span><span class="tk-left">estimating time…</span></div>
      <div class="aitask-log"></div>
      <div class="aitask-foot">${cancel ? `<button class="tk-cancel">${icon('close', 15)}Cancel</button>` : ''}</div></div>`;
    document.body.appendChild(el); this.el = el;
    el.querySelector('.tk-cancel')?.addEventListener('click', () => this.cancel());
    this.timer = setInterval(() => this.tick(), 250);
    this.phase('Starting', { from: 0, to: 0.02, expectedMs: 1000 });
  }
  phase(label, { from = this.pos, to = 1, expectedMs = 10000, chars = 0 } = {}) {
    this.ph = { label, from, to, expectedMs, t0: performance.now(), chars, got: 0, tFirst: 0, frac: 0, left: null };
    this.el.querySelector('.aitask-phase').textContent = label;
    this.tick();
  }
  setFraction(f, leftMs) { this.ph.frac = Math.max(this.ph.frac, Math.min(1, f)); if (leftMs != null) this.ph.left = leftMs; this.tick(); }
  chars(n) { if (!this.ph.got) this.ph.tFirst = performance.now(); this.ph.got = n; }
  tick() {
    const p = this.ph; if (!p || this.done) return;
    const now = performance.now(), el = now - p.t0;
    let f = Math.max(p.frac, Math.min(0.92, (el / p.expectedMs) * 0.92));
    let left = p.left != null ? p.left : p.expectedMs - el;
    if (p.chars && p.got > 50) {
      const fc = Math.min(0.97, p.got / p.chars);
      f = Math.max(f, 0.35 + 0.62 * fc);
      const rate = p.got / Math.max(1, now - p.tFirst);
      left = Math.max(0, (p.chars - p.got) / Math.max(rate, 1e-3));
    }
    this.pos = Math.max(this.pos, p.from + (p.to - p.from) * f);
    this.el.querySelector('.bar-fill').style.width = `${(this.pos * 100).toFixed(1)}%`;
    this.el.querySelector('.tk-pct').textContent = `${Math.round(this.pos * 100)}%`;
    this.el.querySelector('.tk-left').textContent = left > 1500 ? `About ${fmtLeft(left)} left` : 'Almost done…';
  }
  status(text, kind = '') {
    if (!text) return;
    const log = this.el.querySelector('.aitask-log');
    const d = document.createElement('div'); d.className = `tk-line ${kind}`;
    const t = Math.round((performance.now() - this.t0) / 1000);
    d.innerHTML = `<span class="tk-t">${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}</span><span>${esc(text)}</span>`;
    log.prepend(d);
    while (log.children.length > 40) log.lastChild.remove();
  }
  cancel() {
    if (this.cancelled || this.done) return;
    this.cancelled = true;
    this.ac.abort();
    cancelWork();
    this.status('Cancelled', 'bad');
    setTimeout(() => this.close(), 500);
  }
  finish(msg, actions = []) {
    this.done = true;
    this.pos = 1;
    this.el.querySelector('.bar-fill').style.width = '100%';
    this.el.querySelector('.bar').classList.add('complete');
    this.el.querySelector('.tk-pct').textContent = '100%';
    this.el.querySelector('.tk-left').textContent = `Done in ${fmtLeft(performance.now() - this.t0)}`;
    this.el.querySelector('.aitask-phase').textContent = msg;
    const foot = this.el.querySelector('.aitask-foot');
    foot.innerHTML = '';
    for (const [label, fn, primary] of [...actions, ['Close', () => {}]]) {
      const b = document.createElement('button'); if (primary) b.className = 'primary';
      b.textContent = label; b.onclick = () => { this.close(); fn(); }; foot.appendChild(b);
    }
  }
  close() { clearInterval(this.timer); this.el.remove(); if (TaskPanel.current === this) TaskPanel.current = null; }
}

async function runAI(panel, { kind, prompt, images = [], label }) {
  panel.phase(label || `${aiName()} is thinking`, { from: panel.pos, to: kind === 'plan' ? 0.78 : 0.96, expectedMs: expectedMs(kind), chars: EXPECTED_CHARS[kind] });
  const t0 = Date.now();
  try {
    const r = await streamAI({
      provider: state.provider, model: state.models[state.provider] || undefined, prompt, images, signal: panel.ac.signal,
      onEvent: ev => { if (ev.type === 'status') panel.status(ev.text, 'ai'); else if (ev.type === 'progress') panel.chars(ev.chars); else if (ev.type === 'usage') renderUsage(ev.usage); },
    });
    recordMs(kind, Date.now() - t0);
    if (state.provider !== 'claude') refreshUsage(); // Claude reports its usage with every answer
    return r;
  } catch (e) {
    if (e.name === 'AbortError' || panel.cancelled) throw Object.assign(new Error('Cancelled'), { cancelled: true });
    throw e;
  }
}

// How tool changes work on the selected controller (shown in plan results and post dialog).
function toolChangeInfo(post = state.post.post) {
  const P = POSTS[post] || POSTS.grbl;
  if (state.settings.toolChange === 'sensor') return 'You set X, Y and Z zero once, with the first tool of the program. Every tool is then measured on the tool length sensor, so you never set zero again for the others.';
  if (post === 'grblHAL') return 'grblHAL: the program sends "T# M6". Your controller handles it based on its tool-change setting ($341): it stops the spindle, moves to a safe spot and waits for you to swap the tool, and (with a tool setter / touch plate) re-measures the tool length automatically before continuing.';
  if (P.toolChange === 'pause') return `${P.name.split(' (')[0]}: this controller has no automatic tool changer, so the program stops the spindle and pauses (M0) at each tool change with a message saying which tool to load. Swap the tool, re-zero Z (touch plate/probe), then press Resume / Cycle Start.`;
  return `${P.name}: the program sends "T# M6" at each tool change. With an automatic tool changer it swaps the tool itself; otherwise the controller pauses for a manual swap. Tool length offsets come from the controller's tool table.`;
}

// ------------------------------------------------------------------ AI plan
// compare: preselect "compare three plans" (Strategy Lab)
function openPlanDialog(compare = false) {
  if (!state.part) { toast('Import a part first', 'warn'); return importPart(); }
  const dlg = modal({
    title: 'AI toolpaths', iconName: 'ai', narrow: true,
    body: `<div class="fields">
        <label>Material</label><select id="aMat">${Object.keys(MATERIALS).map(m => `<option ${m === state.material ? 'selected' : ''}>${m}</option>`).join('')}</select>
        <label>Planner</label><select id="aVariants"><option value="1">AI, one plan</option><option value="3" ${compare ? 'selected' : ''}>AI, compare three (one AI request)</option><option value="0">Instant, without AI</option></select>
        <label class="${sideSetups().length > 1 ? '' : 'hidden'}">Sides</label><select id="aSides" class="${sideSetups().length > 1 ? '' : 'hidden'}"><option value="one">This setup only (${esc(activeSetup()?.name || '')})</option><option value="all" ${compare ? '' : 'selected'}>Every side, one after the other</option></select>
        <label>Goal</label><select id="aQ"><option>Standard (rough + finish)</option><option>Fine finish (extra finishing passes)</option><option>Fast / roughing only</option><option>Production (cycle time first)</option></select>
        <label>Existing operations</label><select id="aRep"><option value="replace">Replace them</option><option value="append">Keep and append</option></select>
        <label>Deburr / chamfer edges<small>Add chamfer passes along the edges</small></label><input type="checkbox" id="aDeburr" ${state.settings.deburr ? 'checked' : ''} />
        <label for="aTabs">Holding tabs<small id="aTabsNote">Small bridges that keep the part in the stock</small></label><div class="tab-pick"><input type="checkbox" id="aTabs" ${tabWish().on ? 'checked' : ''} /><input id="aTabN" type="number" min="1" max="40" step="1" value="${tabWish().count}" aria-label="How many tabs" /><span>tabs</span></div>
        <label for="aCool">Coolant<small>For every operation. You can change it on a single one</small></label><select id="aCool">${COOLANTS.map(c => `<option value="${c}" ${c === coolantOf() ? 'selected' : ''}>${COOLANT_NAMES[c]}</option>`).join('')}</select>
        <label>Tools<small id="aToolsNote">Finding the ones that suit this part…</small></label><button type="button" id="aTools" aria-expanded="false">${icon('tools', 15)}<span>Tools</span></button>
        <div id="aToolList" class="tool-pick wide hidden"></div>
        <label>New cutters<small>The AI may add cutters I don’t have</small></label><input type="checkbox" id="aNewTools" />
        <label class="wide">Anything the AI should know</label><textarea id="aNotes" class="wide" rows="3" placeholder="e.g. held in a vise, no tabs needed, cosmetic top surface"></textarea>
      </div>
      <div id="aCheck" class="box"><span class="muted-p">Checking what your cutters can reach…</span></div>
      ${state.settings.learnOn !== false && learnCount() ? `<p class="muted-p">Uses ${learnCount()} thing${learnCount() === 1 ? '' : 's'} learned from your earlier jobs. <a href="#" id="aLearned">See them</a></p>` : ''}
      <div class="ai-card"><p id="aAbout">${icon('ai', 15)} ${aiName()} looks at your part, its holes/pockets/flat areas, your tools and your machine's limits, then picks the operations. Datum CAM computes the exact toolpaths, keeps every cut inside your machine's limits, and lets the AI fix anything that fails.${state.settings.autoCheck === false ? '' : ' It then simulates the plan and sends any problems back to the AI, with up to two extra AI requests.'}</p></div>`,
    foot: `<button id="aCancel">Cancel</button><button class="primary" id="aRun">${icon('spark', 15)}Generate AI toolpaths</button>`,
  });
  dlg.querySelector('#aCancel').onclick = closeModal;
  if (dlg.querySelector('#aLearned')) dlg.querySelector('#aLearned').onclick = e => { e.preventDefault(); openLearned(() => openPlanDialog()); };
  const about = dlg.querySelector('#aAbout').innerHTML, kind = () => {
    const v = dlg.querySelector('#aVariants').value;
    dlg.querySelector('#aRun').innerHTML = `${icon('spark', 15)}${v === '0' ? 'Make the instant plan' : 'Generate AI toolpaths'}`;
    dlg.querySelector('#aAbout').innerHTML = v === '0' ? 'Made on this computer from fixed rules in a few seconds, with your own cutters. It uses no AI and works offline. The notes box is only read by the AI.' : about;
    if (v === '3') dlg.querySelector('#aSides').value = 'one'; // comparing is per side
  };
  dlg.querySelector('#aVariants').onchange = kind; kind();
  // which cutters the plan may use: the suggested ones are ticked until the user changes something
  const own = pickedTools(); // picked for this job before: still picked
  let picked = own ? new Set(own) : null, why = new Map(), mineToo = !!own, checked = null;
  const list = dlg.querySelector('#aToolList'), sorted = [...state.tools].sort((a, b) => (a.number || 0) - (b.number || 0)), note = dlg.querySelector('#aToolsNote');
  const toolsUi = () => {
    const n = picked ? picked.size : sorted.length;
    dlg.querySelector('#aTools span').textContent = `Tools: ${n} of ${sorted.length}`;
    note.textContent = mineToo ? 'Only these are used, also by the assistant' : picked ? 'Suggested for this part. Click to change' : why === null ? 'Every tool in your library' : 'Finding the ones that suit this part…';
    list.querySelectorAll('[data-t]').forEach(c => { c.checked = !picked || picked.has(c.dataset.t); });
    list.querySelectorAll('[data-why]').forEach(e => { e.textContent = why?.get(e.dataset.why) || ''; });
    dlg.querySelector('#aRun').disabled = n === 0; dlg.querySelector('#aRun').title = n ? '' : 'Pick at least one tool';
  };
  list.innerHTML = `<div class="pick-row"><button type="button" class="ghost" data-pick="good">Suggested</button><button type="button" class="ghost" data-pick="all">All</button><button type="button" class="ghost" data-pick="none">None</button></div>${sorted.map(t => `<label class="chk"><input type="checkbox" data-t="${esc(t.id)}" checked /><b>${esc(toolLabel(t))}</b><span>${esc(t.name || '')}</span><i data-why="${esc(t.id)}"></i></label>`).join('')}`;
  const tabsWere = tabWish();
  const tabsNow = () => ({ on: dlg.querySelector('#aTabs').checked, count: Math.max(1, Math.min(40, Math.round(Number(dlg.querySelector('#aTabN').value) || 4))) });
  const tabNote = draft => { // where they can go, before anything is planned
    const el = dlg.querySelector('#aTabsNote'), on = dlg.querySelector('#aTabs').checked, no = on && (draft?.warnings || []).find(w => w.startsWith('No tabs:')); dlg.querySelector('#aTabN').disabled = !on;
    el.classList.toggle('warn-txt', !!no); el.textContent = !on ? 'Off: hold the part itself' : no || (draft?.hold ? `${tabSize().width} × ${+draft.hold.height.toFixed(2)} mm, where there is stock: ${draft.hold.sides.join(', ')}` : 'Small bridges that keep the part in the stock');
  };
  tabNote(null);
  const suggest = () => {
    if (!checked || !state.summary) return;
    const deburr = dlg.querySelector('#aDeburr').checked, quality = dlg.querySelector('#aQ').value;
    const draft = draftPlan(checked, { quality, deburr, tabs: planTabs(tabsNow()) }); tabNote(draft);
    why = suggestTools({ draft, holes: checked.holes, tools: state.tools, limits: state.machine.limits, deburr, curved: state.summary.freeformAreaPercent >= 3 });
    if (!why.size) why = null; if (!mineToo) picked = why ? new Set(why.keys()) : null;
    toolsUi();
  };
  dlg.querySelector('#aTools').onclick = e => { const open = list.classList.toggle('hidden'); e.currentTarget.setAttribute('aria-expanded', String(!open)); };
  list.onchange = () => { mineToo = true; picked = new Set([...list.querySelectorAll('[data-t]:checked')].map(c => c.dataset.t)); toolsUi(); };
  list.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { const w = b.dataset.pick; mineToo = w !== 'good'; picked = w === 'all' ? new Set(sorted.map(t => t.id)) : w === 'none' ? new Set() : why?.size ? new Set(why.keys()) : null; toolsUi(); });
  for (const id of ['#aTabs', '#aTabN']) dlg.querySelector(id).addEventListener('change', () => tabNote(null));
  for (const id of ['#aDeburr', '#aQ', '#aTabs', '#aTabN']) dlg.querySelector(id).addEventListener('change', suggest);
  toolsUi();
  Promise.all([partCheck(), state.summary || analyzePart()]).then(([c]) => { if (!list.isConnected) return; checked = c; if (!c) why = null; suggest(); toolsUi(); }).catch(() => { why = null; if (list.isConnected) toolsUi(); });
  partCheck().then(c => { const el = dlg.querySelector('#aCheck'); if (!el || !c) return; el.innerHTML = checkSummaryHtml(c); el.querySelector('button')?.addEventListener('click', () => openPartCheck()); }).catch(() => { const el = dlg.querySelector('#aCheck'); if (el) el.remove(); });
  dlg.querySelector('#aRun').onclick = () => {
    state.material = dlg.querySelector('#aMat').value;
    const opts = { compare: dlg.querySelector('#aVariants').value === '3', instant: dlg.querySelector('#aVariants').value === '0', all: sideSetups().length > 1 && dlg.querySelector('#aSides').value === 'all', quality: dlg.querySelector('#aQ').value, notes: dlg.querySelector('#aNotes').value, mode: dlg.querySelector('#aRep').value, deburr: dlg.querySelector('#aDeburr').checked, newTools: dlg.querySelector('#aNewTools').checked, tabs: tabsNow() };
    // remembered only when it was changed here: "off" because this block has no room for tabs must not switch them off for the next part
    if (opts.tabs.on !== tabsWere.on || opts.tabs.count !== tabsWere.count) state.settings.planTabs = opts.tabs;
    { const c = dlg.querySelector('#aCool').value; if (c !== coolantOf()) setCoolant(c === state.machine.coolant ? null : c, opts.all ? sideSetups() : [activeSetup()]); }
    state.rules.tools = mineToo && picked.size < state.tools.length ? [...picked] : null; // kept for the job: fixes and the assistant use only these too
    if (mineToo) opts.toolIds = [...picked]; // (untouched: each side gets the tools that suit it)
    state.settings.deburr = opts.deburr; persistSoon();
    closeModal();
    if (opts.all && !opts.compare) runAllSides(opts); else runPlan(opts);
  };
}

async function runPlan({ quality, notes, mode, compare = false, deburr = !!state.settings.deburr, newTools = false, instant = false, quiet = false, title = '', toolIds = null, tabs = null }) {
  await ensureEarlier();
  if (setupIndex() > 0) { busy('Looking at what is left to cut…'); try { await findLeft(); } catch (e) { console.warn('could not see what is left to cut', e); } finally { busy(null); } }
  if (setupIndex() > 0 && leftNow()?.nothing) { const e = new Error(`There is nothing left to cut from this side: ${state.setups.slice(0, setupIndex()).map(x => x.name).join(', ')} already did it.`); if (quiet) throw e; return toast(e.message, 'warn'); }
  tabs = planTabs(tabs); if (planSide()?.outside) tabs.on = false; // the first side frees the part
  toolIds = toolIds || (state.rules.tools ? [...pickedTools() || []] : null); if (toolIds && !toolIds.length) toolIds = null;
  state.rules.spotLast = state.rules.spotLast || wantsSpotLast(notes); state.rules.keepOrder = false;
  newTools = !compare && (newTools || wantsNewTool(notes)); // otherwise only the user's own cutters
  learnFromEdits(); // what was changed in the last plan, before it is replaced
  if (state.settings.learnOn !== false && !quiet) learn.learnNote(state.learn, notes);
  const panel = new TaskPanel(title || 'Datum CAM is generating your toolpaths');
  if (instant) panel.el.querySelector('small').textContent = 'Runs on this computer · no AI request';
  // The plan is applied to copies, so a stopped or failed plan puts the previous operations back untouched.
  let before = null;
  const restore = () => {
    if (!before) return;
    for (const op of state.ops) viewer.removeToolpath(op.id);
    Object.assign(state, before); before = null;
    for (const op of state.ops) if (op.moves) viewer.setToolpath(op.id, op.moves, { visible: op.visible !== false });
    renderTree(); renderProps(); updateTotals(); persist();
  };
  try {
    panel.phase('Analysing the part', { from: 0, to: 0.04, expectedMs: 2500 });
    const summary = state.summary || await analyzePart();
    panel.status(`Part analysed: ${summary?.holes?.length || 0} holes, ${summary?.enclosedPockets?.length || 0} pockets, ${summary?.flatLevels?.length || 0} flat levels`);
    panel.phase('Checking what your cutters can reach', { from: panel.pos, to: 0.05, expectedMs: 6000 });
    let found = await partCheck(); const strict = !!toolIds; // a suggestion is only advice, the user's own selection is not
    if (!toolIds && !instant && found) { const good = suggestTools({ draft: draftPlan(found, { quality, deburr, tabs }), holes: found.holes, tools: state.tools, limits: state.machine.limits, deburr, curved: summary?.freeformAreaPercent >= 3 }); if (good.size) toolIds = [...good.keys()]; }
    planTools = toolIds ? Object.assign(new Set(toolIds), { strict }) : null;
    const usable = planTools ? state.tools.filter(t => planTools.has(t.id)) : state.tools;
    if (!usable.length) throw new Error('None of the tools you picked is in your library any more. Pick the tools again.');
    if (usable.length < state.tools.length) { found = await partCheck(usable); panel.status(`Using ${usable.length} of your ${state.tools.length} tools: ${usable.map(t => `T${t.number}`).join(', ')}`); }
    const draft = draftPlan(found, { quality, deburr, tools: usable, tabs }), side = planSide();
    if (found) panel.status(`${VERDICTS[found.verdict]}${found.items.length ? `: ${found.items.filter(i => i.level !== 'info').length} thing(s) to know` : ''}`, found.verdict === 'no' ? 'bad' : 'ok');
    if (panel.cancelled) return;
    let r, plan;
    if (instant) {
      if (!draft?.operations.length) throw new Error(draft?.warnings[0] || 'There is nothing to plan for this part.');
      plan = draft; r = { provider: 'instant' };
    } else {
    panel.phase('Rendering views for the AI', { from: panel.pos, to: 0.06, expectedMs: 800 });
    const prev = { ...state.view };
    state.view = { machine: false, part: true, stock: true, paths: false }; refreshScene();
    const shots = viewer.screenshots(['iso', 'top', 'front', 'right'], viewer.partMesh);
    state.view = prev; refreshScene();
    panel.status('Sent 4 views + feature analysis + your tools and machine limits');
    r = await runAI(panel, {
      kind: 'plan', images: shots, label: `${aiName()} is planning the toolpaths`,
      prompt: planPrompt({ summary, material: state.material, setup: state.setups.length > 1 ? { name: activeSetup()?.name, workOffset: activeSetup()?.workOffset, flipped: !!activeSetup()?.flipped } : null, machine: { ...state.machine.limits, roomAboveStockTop: +(travelTop() - stockBox().zmax).toFixed(1), stiffness: RIGIDITY[state.machine.rigidity]?.name, safeFirstCut: !!state.settings.safeMode }, tools: usable, notPicked: state.tools.length - usable.length, newTools, quality, deburr, tabs, stock: stockBox(), draft, side: side?.note || '', learned: state.settings.learnOn === false ? '' : learn.forPrompt(state.learn, state.material, opNames()),
        findings: (found?.items || []).filter(i => !side || !/^Needs \d+ sides|^Better the other way/.test(i.title)).map(i => `${i.title}. ${i.text}`),
        notes: [notes, fixtureBoxes().length ? `Clamps / keep-out zones (part coordinates, toolpaths must stay clear): ${JSON.stringify(fixtureBoxes().map(f => ({ kind: f.kind, x: [+f.xmin.toFixed(1), +f.xmax.toFixed(1)], y: [+f.ymin.toFixed(1), +f.ymax.toFixed(1)], top: +f.ztop.toFixed(1) })))}` : ''].filter(Boolean).join(String.fromCharCode(10)) }) + (compare ? compareInstruction : ''),
    });
    if (compare) {
      const plans = r.json?.plans;
      if (!Array.isArray(plans) || plans.length !== 3) throw new Error('The AI did not return three complete plans. Try again, or ask for one plan.');
      await compareStrategies(plans.map((plan, i) => ({ plan, name: PLAN_NAMES[i] })), panel, { mode, deburr, tabs, quality });
      return;
    }
    plan = r.json;
    console.log('AI plan', r);
    if (state.settings.learnOn !== false && notes) learn.learnRules(state.learn, plan?.remember);
    }
    if (!plan?.operations) throw new Error('The AI did not return a usable plan. Try again or switch AI.');
    panel.status(`Plan received: ${plan.operations.length} operations`, 'ok');
    if (panel.cancelled) return;
    before = { ops: state.ops, tools: state.tools, selected: state.selected, lastPlan: state.lastPlan, orderReasons: state.orderReasons };
    state.ops = structuredClone(state.ops); state.tools = structuredClone(state.tools);
    const mine = new Set(mode === 'append' ? state.ops.map(o => o.id) : []); // the user's own operations: never changed by the check
    if (!instant && notes && plan.keepOrder === true) state.rules.keepOrder = true;
    applyPlanOps(plan, mode, { deburr, newTools, tabs, quality, notes });
    const cache = new Map();
    await generateAll(panel, { cache });
    if (panel.cancelled) { restore(); toast('Stopped — your previous operations were put back', 'warn'); return; }
    const idle = state.ops.filter(o => o.already && !mine.has(o.id)); // planned, but an earlier setup already cut it
    if (idle.length) { state.ops = state.ops.filter(o => !idle.includes(o)); for (const o of idle) viewer.removeToolpath(o.id); panel.status(`Left out, already cut in an earlier setup: ${idle.map(o => o.name).join(', ')}`); renderTree(); }
    if (side?.outside && side.left?.top > 0.05) (plan.warnings = plan.warnings || []).push(cutOutBefore()?.tabs === false ? `Facing this side takes off the last stock that holds the part, and nothing holds it after that: “${cutOutBefore().op.name}” in ${cutOutBefore().su.name} leaves no tabs. Turn its tabs on, or tape or clamp down the part itself.` : 'Facing this side takes off the last stock that holds the part. After that only the tabs hold it, so clamp or tape down the part itself.');
    before = null; // keep the new plan
    plan.missing = await missingNow();
    const check = state.settings.autoCheck === false ? null : await checkNewPlan(panel, { mine, quality, notes, deburr, newTools, cache, noAI: instant });
    panel.close();
    if (check?.gone) return; // another project was opened meanwhile
    markPlanned(mine);
    if (quiet) return { plan, total: totalTime(), check };
    showPlanResult(plan, totalTime(), r, check);
    autoResult();
  } catch (e) {
    const restored = !!before;
    restore();
    if (quiet) { panel.close(); throw e; }
    if (e.cancelled || panel.cancelled) { toast(restored ? 'Stopped — your previous operations were put back' : 'Stopped', 'warn'); return; }
    panel.close();
    const dlg = modal({ title: instant ? 'No plan' : 'AI toolpaths failed', iconName: 'warn', narrow: true, body: `<div class="err-line">${esc(e.message)}</div>${instant ? '' : '<p class="muted-p">You can still have a plan: the instant one is made on this computer, without AI.</p>'}`, foot: `<button id="mOk">Close</button>${instant ? '' : '<button class="primary" id="mInstant">Use the instant plan</button>'}` });
    dlg.querySelector('#mOk').onclick = closeModal;
    if (!instant) dlg.querySelector('#mInstant').onclick = () => { closeModal(); runPlan({ quality, notes: '', mode, deburr, instant: true, toolIds, tabs }); };
  } finally { planTools = null; }
}

// ---- "Can I make this?" (partcheck.js): what the user's cutters can reach, and from which sides
const checkCache = new Map(); // the last few checks: the whole library, and the tools picked for a plan
function partCheck(tools = state.tools) {
  if (!state.part) return Promise.resolve(null);
  const sb = stockBox(), key = JSON.stringify([modelVersion, sb, tools, state.machine.limits, state.machine.envelope]);
  if (!checkCache.has(key)) {
    const run = (async () => {
      const wi = pickWorker(); await ensureModel(wi);
      const c = await workOn(wi, 'check', { stock: sb, tools, limits: state.machine.limits, spindle: spindleOf() });
      const pb = state.part.bounds, env = state.machine.envelope, len = (a, b) => +(b - a).toFixed(3);
      const list = checkPart({ holes: c.holes, corners: c.corners, reach: c.reach, floors: c.floors, sides: c.sides, thinWalls: detectThinWalls(), tools, limits: state.machine.limits,
        size: { x: len(pb.xmin, pb.xmax), y: len(pb.ymin, pb.ymax), z: len(pb.zmin, pb.zmax) }, stock: { x: len(sb.xmin, sb.xmax), y: len(sb.ymin, sb.ymax), z: len(sb.zmin, sb.zmax) },
        room: { x: env.max[0] - env.min[0], y: env.max[1] - env.min[1], z: env.max[2] - env.min[2] } });
      return { ...c, ...list };
    })();
    run.catch(() => { if (checkCache.get(key) === run) checkCache.delete(key); });
    checkCache.set(key, run); if (checkCache.size > 3) checkCache.delete(checkCache.keys().next().value);
  }
  return checkCache.get(key);
}
const checkSummaryHtml = c => { const n = c.items.filter(i => i.level !== 'info').length, bad = c.verdict === 'no'; return `<div class="warn-line ${c.verdict === 'yes' ? 'ok-txt' : bad ? 'bad-txt' : ''}">${icon(c.verdict === 'yes' ? 'check' : 'warn', 14)}<span><b>${esc(VERDICTS[c.verdict])}.</b> ${n ? esc(c.items[0].title) + (n > 1 ? `, and ${n - 1} more` : '') : 'Your cutters reach everything.'}</span></div>${n ? '<button style="margin-top:6px">See the details</button>' : ''}`; };
async function openPartCheck() {
  if (!state.part) { toast('Import a part first', 'warn'); return importPart(); }
  let c; busy('Checking your part…');
  try { c = await partCheck(); } catch (e) { return toast(`The check failed: ${e.message}`, 'err'); } finally { busy(null); }
  const shop = shopping(c), many = c.sides.sides.length > 1 || c.sides.reorient;
  const dlg = modal({
    title: 'Can I make this?', iconName: c.verdict === 'yes' ? 'check' : 'warn', narrow: true,
    body: `<h4 class="verdict ${c.verdict === 'yes' ? 'ok-txt' : c.verdict === 'no' ? 'bad-txt' : 'warn-txt'}">${esc(VERDICTS[c.verdict])}</h4>
      ${c.items.length ? '' : '<p class="muted-p">Your cutters reach every corner of it from the top, it fits your machine, and nothing about it is delicate.</p>'}
      ${c.items.map(i => `<div class="plan-op"><div style="flex:1"><b class="${i.level === 'no' ? 'bad-txt' : i.level === 'care' ? 'warn-txt' : ''}">${esc(i.title)}</b><small>${esc(i.text)}</small></div></div>`).join('')}
      ${shop.length ? `<h5>THIS WOULD HELP</h5><ul class="muted-p" style="padding-left:18px;margin:6px 0">${shop.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      <p class="muted-p">${c.exact ? 'Hole and corner sizes are exact, from your CAD file. ' : ''}This looks at shape and reach, not at how strongly you can hold the part.</p>`,
    foot: `<button id="pcClose">Close</button><button id="pcTools">${icon('tools', 15)}Tool library</button>${many ? `<button id="pcSides">${icon('flip', 15)}Plan the sides</button>` : ''}<button class="primary" id="pcPlan">${icon('ai', 15)}Make toolpaths</button>`,
  });
  dlg.querySelector('#pcClose').onclick = closeModal; dlg.querySelector('#pcTools').onclick = openToolDialog; dlg.querySelector('#pcPlan').onclick = () => openPlanDialog();
  if (many) dlg.querySelector('#pcSides').onclick = openSides;
}

// ---- several sides: which ones, and a setup for each
const sideSetups = () => (state.setups || []).filter(s => s.side);
// The part turned so that a side points up, as the X / Y / Z turns the app stores (applied in that order to the imported part)
function turnedUp(rotation, side) {
  const cols = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(v => side.to(...v));
  return turnedBy(rotation, new THREE.Matrix4().set(cols[0][0], cols[1][0], cols[2][0], 0, cols[0][1], cols[1][1], cols[2][1], 0, cols[0][2], cols[1][2], cols[2][2], 0, 0, 0, 0, 1));
}
// Turned further around an axis of the machine, however it lies now
const turned = (rotation, axis, deg) => turnedBy(rotation, new THREE.Matrix4()[`makeRotation${axis.toUpperCase()}`](deg * Math.PI / 180));
function turnedBy(rotation, turn) {
  const rad = v => v * Math.PI / 180, now = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rotation.map(rad), 'ZYX'));
  const e = new THREE.Euler().setFromRotationMatrix(turn.multiply(now), 'ZYX');
  return [e.x, e.y, e.z].map(v => { const d = Math.round(v * 180 / Math.PI * 1000) / 1000; return Math.abs(d) < 1e-3 ? 0 : ((d % 360) + 360) % 360; });
}
// The same stock with the part turned over: what was left is right now (axis 0), or front is back (axis 1)
function mirrorStock(s, axis) {
  if (Number.isFinite(s.at?.[axis])) { const at = [...s.at]; at[axis] = freeRoom(state.part.bounds, s)[axis] - at[axis]; s.at = at; }
  if (Array.isArray(s.sides)) { const [l, r, f, b] = s.sides; s.sides = axis ? [l, r, b, f] : [r, l, f, b]; }
  return s;
}
function stockFor(side) { // the same block of material, seen from that side
  const s = structuredClone(state.stock), flat = side.id === 'top' || side.id === 'bottom';
  if (side.id === 'bottom') { [s.top, s.bottom] = [s.bottom, s.top]; mirrorStock(s, 0); }
  s.same = true; // (turned with the part from the second side on, see blockOf)
  if (!flat) { s.at = s.sides = null; s.top = s.bottom = Number(s.side) || 0; const [x, y, z] = s.fixed; s.fixed = side.id === 'front' || side.id === 'back' ? [x, z, y] : [z, y, x]; }
  return s;
}
async function openSides() {
  if (!state.part) { toast('Import a part first', 'warn'); return importPart(); }
  let c; busy('Finding the sides to cut from…');
  try { c = await partCheck(); } catch (e) { return toast(`That failed: ${e.message}`, 'err'); } finally { busy(null); }
  const { sides, reorient, missed } = c.sides, used = state.setups.some(su => (su.liveOps || su.ops || []).length || (su.id === state.activeSetup && state.ops.length));
  const share = v => `${Math.max(1, Math.round(v * 100))}%`;
  const dlg = modal({
    title: 'Plan the sides', iconName: 'flip', narrow: true,
    body: sides.length === 1 && !reorient ? `<p class="muted-p" style="font-size:13.5px">One side is enough: everything can be cut from the top, the way the part lies now.</p>`
      : `<p class="muted-p">${reorient ? 'It takes the fewest turns if you start with another side up.' : 'These sides, in this order, reach everything.'}</p>
      ${sides.map((s, i) => `<div class="plan-op">${icon('setup', 18)}<div style="flex:1"><b>${i + 1}. ${esc(s.name)} facing up</b><small>${i ? `Cuts what the other sides can’t: ${share(s.only)} of the surface${s.levels.length ? `, down to ${Math.max(...s.levels.map(l => l.deep))} mm deep` : ''}.` : `Reaches ${share(s.reach)} of the surface.`}</small></div></div>`).join('')}
      <p class="muted-p">Each side gets its own setup and work offset. ${sides.length > 1 ? 'Check the stock size and the zero of each one: they decide how well the sides line up. For a plain turn-over, with or without pins, use Add flipped setup.' : ''}</p>
      ${used ? '<div class="warn-line">This replaces the setups and operations you have now. You can undo it.</div>' : ''}`
      + (missed ? `<div class="err-line">About ${missed.percent}% of the surface can’t be reached from any straight side.</div>` : ''),
    foot: `<button id="sdNo">Close</button>${sides.length === 1 && !reorient ? '' : `<button class="primary" id="sdOk">Set up ${sides.length > 1 ? `these ${sides.length} sides` : 'this side'}</button>`}`,
  });
  dlg.querySelector('#sdNo').onclick = closeModal;
  if (dlg.querySelector('#sdOk')) dlg.querySelector('#sdOk').onclick = async () => { closeModal(); await setUpSides(c.sides.sides); toast(`${sides.length} setup${sides.length > 1 ? 's' : ''} ready. Now make the toolpaths.`, 'ok'); openPlanDialog(); };
}
async function setUpSides(sides) {
  stopSim(); snapshotActive();
  const base = [...state.part.rotation], first = activeSetup();
  for (const op of state.ops) viewer.removeToolpath(op.id);
  const names = sides.map(s => s.name.toLowerCase()), made = sides.map((s, i) => {
    const S = SIDES[s.side], fromBelow = i > 0 && s.side === (sides[0].side ^ 1), floor = i && s.levels.length ? Math.min(...s.levels.map(l => l.z)) : null;
    return { S, i, side: { id: s.id, order: i, of: sides.length, opposite: fromBelow, z0: floor }, name: `${i + 1} ${s.name}` };
  });
  const setups = made.map(m => ({ id: m.i ? uid() : first.id, name: m.name, workOffset: WORK_OFFSETS[Math.min(m.i, WORK_OFFSETS.length - 1)], flipped: m.i > 0, rotation: turnedUp(base, m.S), stock: stockFor(m.S), fixtures: [], placement: null, selected: 'setup', ops: [], liveOps: [], side: m.side, coolant: first.coolant || null }));
  // heights are measured from the lowest point of the part in each view
  const b = state.part.bounds, low = S => Math.min(...[b.xmin, b.xmax].flatMap(x => [b.ymin, b.ymax].flatMap(y => [b.zmin, b.zmax].map(z => S.to(x, y, z)[2]))));
  setups.forEach((su, i) => {
    const { S, side } = made[i]; side.floor = side.z0 === null ? null : Math.round((side.z0 - low(S)) * 1000) / 1000; delete side.z0;
    side.note = i === 0 ? `Side 1 of ${sides.length} (${names[0]} of the part facing up). Machine everything that can be reached from here, the outside walls included. The other sides follow later: ${names.slice(1).join(', ')}. Leave what can only be reached from them.`
      : `Side ${i + 1} of ${sides.length} (${names[i]} of the part facing up). Side${i > 1 ? 's' : ''} ${names.slice(0, i).join(', ')} ${i > 1 ? 'are' : 'is'} already cut, with the outside walls${side.opposite ? ' and the through holes' : ''}. Only machine what could not be reached before${side.floor !== null ? `: floors down to Z${side.floor}, so nothing here needs to go below Z${side.floor}` : ''}. Do not cut the outside walls${side.opposite ? ' or the through holes' : ''} again.`;
  });
  state.setups = setups; state.activeSetup = null;
  state.ops = []; await switchSetup(setups[0].id);
  renderTree(); renderProps(); persist();
}
// Plans one side after the other, then shows them together
async function runAllSides(opts) {
  const done = [], origin = sideSetups()[0].id;
  try {
    for (const su of sideSetups()) {
      await switchSetup(su.id, { regen: false }); await analyzePart();
      const r = await runPlan({ ...opts, quiet: true, title: `${su.name}: side ${su.side.order + 1} of ${su.side.of}` });
      if (!r) throw Object.assign(new Error('Stopped'), { cancelled: true });
      done.push({ su, ...r });
    }
  } catch (e) { if (!e.cancelled) toast(`${sideSetups()[done.length]?.name || 'A side'} could not be planned: ${e.message}`, 'err'); else toast('Stopped. The sides that were finished are kept.', 'warn'); }
  await switchSetup(origin, { regen: false });
  if (!done.length) return;
  const dlg = modal({
    title: `${done.length} side${done.length > 1 ? 's' : ''} planned`, iconName: 'check', narrow: true,
    body: `<div class="kpis"><div><span>Total cycle time</span><b>${fmtTime(done.reduce((a, d) => a + d.total.seconds, 0))}</b></div></div>
      ${done.map(d => `<h5>${esc(d.su.name.toUpperCase())}</h5><p class="muted-p">${d.total.ops} operations, ${fmtTime(d.total.seconds)}. ${esc(d.plan.summary || '')}</p>${planCheckHtml(d.check)}${[...(d.plan.skipped || []), ...(d.plan.warnings || [])].slice(0, 5).map(w => `<div class="warn-line">${icon('warn', 14)}${esc(w)}</div>`).join('')}`).join('')}
      <p class="muted-p">Each later side starts from what the sides before it left.</p>`,
    foot: '<button class="primary" id="saOk">OK</button>',
  });
  dlg.querySelector('#saOk').onclick = () => { closeModal(); autoResult(); };
}

// ---- the plan without AI (autoplan.js), also the AI's starting point
function draftPlan(found, { quality, deburr, tools = state.tools, tabs = null }) {
  if (!found || !state.summary) return null;
  const side = planSide(), later = side?.order > 0 && side.outside !== false, open = side?.left?.holes.filter(h => h.done) || [];
  const cutAlready = h => side?.left ? open.some(o => Math.hypot(o.x - h.x, o.y - h.y) < 0.2) : later && side.opposite && h.through;
  const summary = { ...state.summary, holes: found.holes.filter(h => !cutAlready(h)), ...(side?.left ? { stockTopZ: state.summary.partTopZ + side.left.top } : {}) };
  const plan = autoPlan({ summary, chain: found.chain, tools, limits: state.machine.limits, quality, deburr, tabs: later ? null : tabs, margins: stockMargins(), habits: (type, tool) => state.settings.learnOn === false ? {} : cleanParams(type, learn.habitsFor(state.learn, type, tool, state.material)) });
  if (later) { // the outside is done: stop at the lowest floor only this side reaches
    plan.operations = plan.operations.filter(o => o.type !== 'contour2d'); // (the outside)
    if (side.floor === null) plan.operations = plan.operations.filter(o => ['face', 'drill', 'bore', 'circular', 'thread', 'chamfer2d'].includes(o.type));
    else for (const o of plan.operations) if (['adaptive', 'contour', 'scallop', 'flat'].includes(o.type)) o.params.bottom = Math.max(side.floor, Number(o.params.bottom ?? -Infinity));
  }
  return plan;
}
function runInstant() { if (!state.part) return importPart(); runPlan({ quality: 'Standard (rough + finish)', notes: '', mode: 'replace', instant: true }); }

// ---- learning (learn.js): a planned operation remembers how it was planned, and what the user made of it is read when it counts
const opNames = () => Object.fromEntries(Object.entries(OPS).map(([k, o]) => [k, o.name]));
const learnCount = () => learn.learned(state.learn, {}).length;
let plannedOps = null; // { project, setup, ops: Map id -> { type, params } } of the last plan
function markPlanned(mine = new Set()) {
  plannedOps = { project: projects.active, setup: state.activeSetup, ops: new Map(state.ops.filter(o => !mine.has(o.id) && !toolless(o)).map(o => [o.id, { type: o.type, params: structuredClone(o.params) }])) };
}
// What the assistant changes is not a habit of the user: count what the user changed before it, and start again from what it made.
function skipLearning() {
  if (!plannedOps || plannedOps.project !== projects.active || plannedOps.setup !== state.activeSetup) return;
  const own = plannedOps.ops;
  plannedOps.ops = new Map(state.ops.filter(o => !toolless(o) && (own.has(o.id) || !plannedOps.others?.has(o.id))).map(o => [o.id, { type: o.type, params: structuredClone(o.params) }]));
}
function learnFromEdits() {
  if (state.settings.learnOn === false || !plannedOps || plannedOps.project !== projects.active || plannedOps.setup !== state.activeSetup || planInProgress) return;
  for (const [id, was] of plannedOps.ops) {
    const op = opById(id);
    if (!op) { learn.learnRemoved(state.learn, was.type); plannedOps.ops.delete(id); continue; }
    const edits = learn.editsOf(was, op);
    if (edits.length) { learn.learnEdits(state.learn, op, edits, { material: state.material, tool: toolById(op.toolId) }); was.params = structuredClone(op.params); } // each change counts once
  }
  persistSoon();
}

// Simulates a new AI plan and lets the AI fix what the simulation finds (the loop is in planfix.js). Fixes are tried on
// copies, and the best version ends up in the app. Stopping keeps the best version so far.
async function checkNewPlan(panel, { mine, quality, notes, deburr, newTools, cache, noAI = false }) {
  // on a later side, what the earlier ones cut is not missing
  const side = planSide(), floor = side?.order > 0 && side.outside !== false ? side.floor ?? null : null;
  const pid = projects.active, rough = /roughing only/i.test(quality), canFix = !noAI && state.autoFix !== false && state.settings.autoFix !== false;
  const stopped = () => panel.cancelled || projects.active !== pid;
  if (!state.ops.some(simUsable)) return null;
  const stopBtn = panel.el.querySelector('.tk-cancel');
  if (stopBtn) stopBtn.innerHTML = `${icon('check', 15)}Stop checking, keep this plan`;
  const stop = () => { if (stopped()) throw Object.assign(new Error('Stopped'), { cancelled: true }); };
  const swap = job => {
    for (const o of state.ops) viewer.removeToolpath(o.id);
    Object.assign(state, job);
    for (const o of state.ops) if (o.moves) viewer.setToolpath(o.id, o.moves, { visible: o.visible !== false });
  };
  const describe = (issues, n) => issues.length ? `${n}: ${issues.length} problem${issues.length > 1 ? 's' : ''} found` : `${n}: no problems found`;
  let round = 0;

  const simulate = async () => {
    stop();
    const what = round ? `Fix ${round}` : 'Plan';
    panel.pos = 0;
    panel.phase(round ? `Checking fix ${round}` : 'Checking the plan: simulating the cut', { from: 0, to: 0.98, expectedMs: 6000 });
    const { report, moves } = await simClient.run(simJob(state.ops.filter(simUsable), { maxCells: 600000, spots: true }), state.part.geometry.attributes.position.array, modelVersion,
      { progress: f => { panel.setFraction(f); if (panel.cancelled) simClient.cancel(); } });
    stop();
    if (!moves) throw new Error('No motion to simulate');
    const travel = travelStatus()?.bad || [];
    const issues = simProblems(report).filter(i => i.op).map(i => ({ kind: 'conflict', opId: i.op.id, name: i.op.name, text: i.fix, show: i.text }));
    // too low is a height the AI can change; X, Y and Z+ depend on where the part sits, which only the user can change
    for (const t of travel.filter(t => t.startsWith('Z-'))) issues.push({ kind: 'conflict', text: `The toolpaths go below the machine's Z travel: ${t} mm (${travelStatus().ops.join(', ')}).` });
    if (floor !== null && report.spots) { report.spots.list = report.spots.list.filter(s => s.z[1] >= floor - 0.05); report.spots.volume = report.spots.list.reduce((v, s) => v + s.volume, 0); }
    if (!rough) issues.push(...leftoverIssues(report.spots));
    panel.status(describe(issues, what), issues.length ? 'bad' : 'ok');
    console.info(`[Plan check] ${describe(issues, what)}${issues.length ? '\n  ' + issues.map(i => i.text).join('\n  ') : ''}`);
    return {
      issues: canFix ? issues : [], found: issues, report,
      score: scoreOf(report, { failed: state.ops.filter(failed).length, travel, ignoreLeftover: rough }),
      data: { ops: state.ops, tools: state.tools, selected: state.selected, orderReasons: state.orderReasons },
    };
  };

  const propose = async (best, rounds, n) => {
    round = n;
    const fresh = best.data.ops.map(o => ({ ...structuredClone(serializeOp(o)), status: 'pending', moves: null, warnings: [] }));
    const editable = new Set(fresh.filter(o => !mine.has(o.id) && !toolless(o)).map(o => o.id));
    panel.pos = 0;
    const r = await runAI(panel, {
      kind: 'fix', label: `${aiName()} is fixing ${best.issues.length} problem${best.issues.length > 1 ? 's' : ''} (try ${n} of 2)`,
      prompt: planFixPrompt({
        problems: best.issues, context: chatContext(), editable: [...editable], fixtures: fixtureBoxes(), quality, notes, deburr, newTools,
        earlier: rounds.map(t => `${t.done.join(', ')}: ${t.reply} ${t.kept ? 'This helped and is in the job now.' : `This was undone because the simulation was not better${t.issues?.length ? `: ${t.issues.slice(0, 4).map(i => i.text).join(' ')}` : '.'}`}`),
        setup: state.setups.length > 1 ? { name: activeSetup()?.name, flipped: !!activeSetup()?.flipped } : null,
      }),
    });
    stop();
    if (!Array.isArray(r.json?.actions)) throw new Error('The AI did not return a usable fix');
    const reply = String(r.json.reply || '');
    panel.status(reply, 'ai');
    const actions = allowedActions(r.json.actions, editable, { newTools });
    swap({ ...best.data, ops: fresh, tools: structuredClone(best.data.tools) });
    const job = () => JSON.stringify(state.ops.map(o => [o.id, o.type, o.toolId, o.params, o.feeds])), was = job();
    const toolBefore = new Map(fresh.map(o => [o.id, o.toolId]));
    const { done, touched } = applyActions(actions, { generate: false, allowChamfer: deburr, allowTools: newTools });
    for (const o of touched) {
      const tool = toolById(o.toolId);
      if (!OPS[o.type].tools.includes(tool?.type)) throw new Error(`The AI picked a tool that doesn’t suit ${o.name}`);
      // a different tool needs its own feeds: never run a small cutter at the speeds of the big one it replaces
      if (toolBefore.has(o.id) && toolBefore.get(o.id) !== o.toolId && !actions.some(a => a.id === o.id && a.feeds?.feed)) { o.feeds = autoFeeds(o, tool); o.feedsAuto = true; }
    }
    if (job() === was) return { changed: false, reply, done: [] };
    if (state.settings.smartOrder !== false) { try { state.orderReasons = applySmartOrder(); } catch (e) { console.warn('smart order failed', e); } }
    panel.pos = 0;
    await generateAll(panel, { cache });
    stop();
    return { changed: true, reply, done };
  };

  planInProgress = true; // trial versions are never saved, and don't start other automatic work
  clearTimeout(persistT);
  let out, gone = false;
  try {
    out = await checkPlan({
      simulate, propose, stopped,
      keep: best => { gone = projects.active !== pid; if (!gone) swap(best.data); },
      status: (what, _job, n, msg) => panel.status(what === 'kept' ? `Fix ${n} is better: kept` : what === 'rejected' ? `Fix ${n} was not better: undone` : `Fix ${n} stopped: ${msg}`, what === 'kept' ? 'ok' : 'bad'),
    });
  } finally { planInProgress = false; }
  if (gone) return { gone };
  if (out.best) saveReport(jobStamp(visibleOps()), out.best.report);
  renderTree(); renderProps(); updateTotals(); persist();
  return out;
}
// What the check did, for the "Toolpaths ready" window.
function planCheckHtml(c) {
  if (!c) return '';
  const line = (kind, text) => `<div class="warn-line ${kind === 'ok' ? 'ok-txt' : ''}">${icon(kind === 'ok' ? 'check' : 'warn', 14)}<span>${esc(text)}</span></div>`;
  if (!c.best) return `<h5>CHECK</h5>${line('warn', c.stopped ? 'The check was stopped before it finished.' : `The plan could not be simulated: ${c.error}`)}`;
  const was = c.first.found.length, now = c.best.found.length, kept = c.rounds.filter(r => r.kept), last = c.rounds.at(-1);
  const many = n => `${n} problem${n === 1 ? '' : 's'}`;
  const loose = c.best.report ? simProblems(c.best.report).find(i => i.hold) : null;
  const head = !was ? loose ? 'Simulated: the cutting itself is fine.' : 'Simulated: no problems found.' : !kept.length ? `Simulated: ${many(was)} found.` : !now ? `Simulated: ${many(was)} found and fixed.` : `Simulated: ${many(was)} found, ${many(now)} left after fixing.`;
  return `<h5>CHECK</h5>${line(now ? 'warn' : 'ok', head)}${loose ? line('warn', `${loose.title}. ${loose.text}`) : ''}
    ${kept.map(r => `<div class="ai-card"><p><b>Fixed by the AI:</b> ${esc(r.reply || r.done.join(', '))}</p><p class="muted-p">${esc(r.done.join(' · '))}</p></div>`).join('')}
    ${now ? `<ul class="muted-p" style="padding-left:18px;margin:6px 0">${c.best.found.slice(0, 6).map(i => `<li>${esc(i.name ? `${i.name}: ` : '')}${esc(i.show || i.text)}</li>`).join('')}${now > 6 ? `<li>and ${now - 6} more</li>` : ''}</ul>` : ''}
    ${now && last?.error ? `<p class="muted-p">The AI fix stopped: ${esc(last.error)}</p>` : now && last && !last.kept ? `<p class="muted-p">${last.done.length ? 'The last fix the AI tried was not better, so it was undone.' : `The AI left the rest as it is: ${esc(last.reply)}`}</p>` : ''}
    ${c.stopped ? '<p class="muted-p">You stopped the check. The best version so far was kept.</p>' : ''}`;
}

// Tool ids for cutters the AI wanted but may not add: a library tool that is the same cutter and reaches as far, or nothing.
function ownToolsFor(list) {
  const map = {};
  for (const t of Array.isArray(list) ? list : []) { const own = t && state.tools.find(x => canReplace(x, t)); if (own) map[t.id] = own.id; }
  return map;
}
function applyPlanOps(plan, mode, { deburr = !!state.settings.deburr, newTools = false, tabs = null, quality = '', notes = '' } = {}) {
  state.lastPlan = plan; const wholeStock = /\b(whole|entire|full|all of the)\s+(stock|plate|block|sheet)\b/i.test(notes);
  const margins = stockMargins();
  const idMap = newTools ? addToolsFrom(plan.newTools) : ownToolsFor(plan.newTools);
  plan.skipped = []; plan.tidied = [];
  if (state.summary) { // workshop rules that hold for every plan (plantidy.js); the tools are known by their real ids here
    const real = id => idMap[id] || (toolById(id) ? id : null) || state.tools.find(t => t.number === Number(/^T?(\d+)$/i.exec(String(id))?.[1]))?.id || id;
    const t = tidyPlan({ operations: plan.operations.map(o => ({ ...o, toolId: real(o.toolId) })) }, { tools: state.tools, summary: state.summary, margins, wholeStock }); plan.operations = t.operations; plan.tidied = t.notes;
  }
  if (mode === 'replace') { for (const op of state.ops) viewer.removeToolpath(op.id); state.ops = []; }
  const added = [];
  for (const o of plan.operations) {
    if (!OPS[o.type]) continue;
    if (o.type === 'chamfer2d' && !deburr) continue;
    if (isRawCode(o.type, o.params)) { toast('Skipped a step where the AI tried to write its own G-code', 'warn'); continue; }
    // "T3" or "3" may mean tool number 3, but "N1" is a cutter the AI made up, never tool number 1
    let toolId = idMap[o.toolId] || (toolById(o.toolId) ? o.toolId : null) || state.tools.find(t => t.number === Number(/^T?(\d+)$/i.exec(String(o.toolId))?.[1]))?.id;
    if (toolId && planTools?.strict && !planTools.has(toolId) && OPS[o.type].tools.length) { plan.skipped.push(`“${cleanName(o.name) || OPS[o.type].name}” was left out: it needs ${toolLabel(toolById(toolId))}, which was not picked for this job.`); continue; }
    if (!toolId && OPS[o.type].tools.length) {
      const want = (plan.newTools || []).find(t => t?.id === o.toolId);
      plan.skipped.push(`“${cleanName(o.name) || OPS[o.type].name}” was left out: it needs a cutter that is not in your library${want ? ` (${cleanName(want.name) || `${Number(want.diameter)} mm ${want.type}`}${Number(want.stickout) ? `, sticking out ${Number(want.stickout)} mm` : ''})` : ''}.`);
      continue;
    }
    const op = addOp(o.type, { name: o.name, toolId, params: { ...(o.type === 'contour2d' ? { wallFinish: wallFinishFor(quality) } : {}), ...cleanParams(o.type, o.params) }, feeds: { ...o.feeds, coolant: undefined }, reason: o.reason, noSelect: true, noGenerate: true });
    if (op) added.push(op);
  }
  // the big plate is left alone, so something has to cut the outside: add that when the plan forgot it
  const zb = state.part?.bounds.zmin ?? 0, rougher = added.find(o => ['adaptive', 'adaptive2d', 'pocket', 'face'].includes(o.type) && /^around/.test(o.params.area || ''));
  if (rougher && !wholeStock && mode === 'replace' && !(planSide()?.outside) && isWide(margins, toolById(rougher.toolId)?.diameter || 0) && !cutsOutside(added, zb) && !/\b(don.?t|do not|no|without|never)\b[^.]*\b(cut(ting)? (it |the part )?(out|free)|outside|perimeter|outline|profile)\b/i.test(notes)) {
    const depth = (state.summary?.stockTopZ ?? 0) - zb, t = [toolById(rougher.toolId), ...state.tools].find(x => x?.type === 'flat' && (!pickedTools() || pickedTools().has(x.id)) && holderGeom(x).stickout >= depth);
    const op = t && addOp('contour2d', { name: 'Cut out the part', toolId: t.id, params: { side: 'outer only', bottom: zb, wallFinish: wallFinishFor(quality) }, reason: 'Added by the app: nothing in the plan cut the outside of the part', noSelect: true, noGenerate: true });
    if (op) { added.push(op); plan.tidied.push('Added “Cut out the part”: nothing in the plan cut the outside.'); }
  }
  // tabs are the user's choice, not the plan's: on every cut that frees the part, or nowhere
  if (tabs) {
    const low = (state.part?.bounds.zmin ?? 0) + tabs.height - 0.01, outline = added.filter(o => o.type === 'contour2d' && o.params.side !== 'all edges' && Number(o.params.bottom ?? -Infinity) < low);
    for (const o of added) if (o.type === 'contour2d') {
      if (!tabs.on || !outline.includes(o)) o.params.tabs = false;
      else Object.assign(o.params, { tabs: true, tabCount: tabs.count, tabMode: 'auto (avoids clamps)', tabPoints: [], tabWidth: tabs.width, tabHeight: o.params.tabs && Number(o.params.tabHeight) > 0 ? Math.min(tabs.height, Number(o.params.tabHeight)) : tabs.height });
    }
    if (tabs.on && !outline.length && !(plan.warnings || []).some(w => /\btabs?\b/i.test(w))) plan.skipped.push('No tabs: nothing in this plan cuts the part free with a 2D contour, so hold the part itself.');
  }
  // safety net: roughing that leaves radial stock must be followed by a wall finisher
  const ROUGH = new Set(['adaptive', 'adaptive2d', 'pocket', 'pocket2d']);
  const FINISH = new Set(['contour2d', 'contour', 'steepShallow', 'scallop', 'pencil']);
  let lastRough = -1;
  added.forEach((op, i) => { if (ROUGH.has(op.type) && Number(op.params.radialLeave) > 0) lastRough = i; });
  // ...and roughing that leaves axial stock must be followed by a flat-top finisher (flat levels above the part bottom)
  let lastAx = -1;
  added.forEach((op, i) => { if (ROUGH.has(op.type) && Number(op.params.axialLeave) > 0) lastAx = i; });
  const pb = state.part?.bounds;
  const hasFlats = (state.summary?.flatLevels || []).some(f => !pb || f.z > pb.zmin + 0.05);
  let addedWalls = false, addedTops = false;
  if (lastAx >= 0 && hasFlats && !added.slice(lastAx + 1).some(op => op.type === 'flat' || op.type === 'face')) {
    addedTops = !!addOp('flat', { toolId: added[lastAx].toolId, params: { axialLeave: 0, radialLeave: 0 }, reason: 'Finishing pass for the flat tops left with stock by roughing', noSelect: true, noGenerate: true });
  }
  if (lastRough >= 0 && !added.slice(lastRough + 1).some(op => FINISH.has(op.type))) {
    addedWalls = !!addOp('contour', { toolId: added[lastRough].toolId, params: { radialLeave: 0, axialLeave: 0 }, reason: 'Finishing pass for the walls left with stock by roughing', noSelect: true, noGenerate: true });
  }
  if (addedWalls || addedTops) toast(addedWalls && addedTops ? 'Added finishing passes so walls and flat tops come out to size.' : addedWalls ? 'Added a finishing pass so walls come out to size.' : 'Added a finishing pass so flat tops come out to size.');
  state.orderReasons = [];
  if (state.settings.smartOrder !== false) { try { state.orderReasons = applySmartOrder(); } catch (e) { console.warn('smart order failed', e); } }
  for (const o of added) o._try = waysToCut(o); // which way is fastest is measured while the toolpaths are made
  renderTree(); persist();
  if (state.ops[0]) select(state.ops[0].id);
}

// ---- smart order: rough first, then finish (see order.js)
function detectThinWalls() {
  try {
    if (!state.part?.geometry) return [];
    const wall = state.ops.filter(o => !['adaptive', 'adaptive2d', 'pocket', 'pocket2d', 'slot', 'drill', 'face'].includes(o.type)).map(o => toolById(o.toolId)?.diameter).filter(d => d > 0);
    const d = wall.length ? Math.min(...wall) : 6;
    return findThinWalls(state.part.geometry.attributes.position.array, state.part.bounds, d, { sliceAbove, offsetRegion, scale: SLICE_SCALE });
  } catch { return []; }
}
// Does this 2D contour cut the part out of a bigger piece of stock? Then everything else goes first, while it is still held.
function freesPart(op) {
  const b = state.part?.bounds, sb = b && stockBox(), t = toolById(op.toolId); if (!t || op.type !== 'contour2d' || op.params?.side === 'all edges' || !isWide(stockMargins(), t.diameter)) return false;
  return (num(op.params?.bottom) ?? b.zmin) <= Math.max(b.zmin, sb.zmin) + 0.05;
}
const isSpot = o => o.type === 'drill' && (toolById(o.toolId)?.type === 'spot' || Number(o.params?.spotOnly) > 0);
function spotsToEnd() { const last = state.ops.filter(isSpot); if (last.length) state.ops = [...state.ops.filter(o => !last.includes(o)), ...last]; }
// Reorders state.ops in place. Returns the plain-English reasons.
function applySmartOrder() {
  const thinWalls = detectThinWalls();
  const res = smartOrder(state.ops, { tools: state.tools, summary: state.summary, thinWalls, toolById, spotLast: state.rules.spotLast, frees: freesPart });
  if (state.rules.keepOrder) { // the user's order stays; only spotting still moves to the end when that was asked for
    if (state.rules.spotLast) spotsToEnd(); return ['Kept in the order you asked for.'];
  }
  const byId = new Map(state.ops.map(o => [o.id, o]));
  const next = res.order.map(id => byId.get(id));
  const changed = next.some((o, i) => o !== state.ops[i]);
  if (changed) {
    // ops whose "stock before me" changed need regenerating (rest machining / air-cut trimming)
    const was = new Map(state.ops.map((o, i) => [o.id, state.ops.slice(0, i).map(p => p.id).sort().join()]));
    next.forEach((o, i) => { if (needsStock(o) && was.get(o.id) !== next.slice(0, i).map(p => p.id).sort().join()) o.status = 'pending'; });
    for (const o of res.levelOrder) { const x = byId.get(o); if (x && x.status === 'ok') x.status = 'pending'; }
    state.ops = next;
  }
  return res.reasons;
}
function reasonsHtml(reasons) {
  return reasons.length ? `<ul class="muted-p" style="padding-left:18px;margin:6px 0">${reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : '<p class="muted-p">The operations are already in a good order.</p>';
}
async function smartOrderNow() {
  if (!state.ops.length) return toast('No operations yet', 'warn');
  const before = toolChanges(state.ops); state.rules.keepOrder = false; // asked for now, so an earlier wish makes way
  const reasons = applySmartOrder();
  renderTree(); persist();
  const dlg = modal({
    title: 'Smart order', iconName: 'spark', narrow: true,
    body: `<p class="muted-p">Roughing first, then finishing, then holes, with deburring last. Tool changes: ${before} before, ${toolChanges(state.ops)} now.</p>${reasonsHtml(reasons)}`,
    foot: `<button class="primary" id="soOk">OK</button>`,
  });
  dlg.querySelector('#soOk').onclick = closeModal;
  if (state.ops.some(o => o.status === 'pending' || !o.moves)) generateAll();
}

// ---- holes that none of the user's tools can make: which tool would (toolhelp.js), added with one click
async function missingNow() {
  const c = await partCheck().catch(() => null), done = (leftNow()?.holes || []).filter(h => h.done); if (!c) return [];
  return missingTools({ holes: c.holes.filter(h => !done.some(d => Math.hypot(d.x - h.x, d.y - h.y) < 0.3)), tools: state.tools, limits: state.machine.limits });
}
function toolHelpHtml(missing) {
  if (!missing?.length) return '';
  const all = bestBuy(missing, state.tools, state.machine.limits), n = missing.reduce((s, g) => s + g.count, 0);
  return `<h5>${n} HOLE${n > 1 ? 'S' : ''} YOU HAVE NO TOOL FOR</h5>
    ${all ? `<div class="plan-op"><div style="flex:1"><b>One tool for ${all.holes === n ? 'all of them' : `${all.holes} of them`}</b><small>${esc(all.detail)}</small></div><button class="primary" data-buy="all">${esc(all.label)}</button></div>` : ''}
    ${missing.map((g, i) => `<div class="plan-op"><div style="flex:1"><b class="warn-txt">${g.count} × Ø${posFmt(g.diameter)} mm, ${posFmt(g.depth)} mm deep</b><small>${esc(g.why)}${g.options[g.recommended] ? ' ' + esc(g.options[g.recommended].detail) : ' No common tool gets there either: check the hole, or drill it by hand.'}</small></div><div style="display:flex;flex-direction:column;gap:4px">${g.options.map((o, k) => `<button class="${!all && k === g.recommended ? 'primary' : ''}" title="${esc(o.detail)}" data-buy="${i}:${k}">${esc(o.label)}</button>`).join('')}</div></div>`).join('')}
    <p class="muted-p">This adds the tool to your library and makes the toolpaths for these holes. You still need the real tool: buy it or find it before you cut.</p>`;
}
function wireToolHelp(dlg, missing) {
  if (!missing?.length) return;
  dlg.querySelectorAll('[data-buy]').forEach(b => b.onclick = async () => {
    const [i, k] = b.dataset.buy.split(':').map(Number), o = b.dataset.buy === 'all' ? bestBuy(missing, state.tools, state.machine.limits) : missing[i].options[k]; if (!o) return;
    closeModal(); stopSim();
    if (o.tool) { const id = addToolsFrom([{ ...o.tool, id: 'new' }]).new, t = toolById(id); toast(`${toolLabel(t)} added to your tools`, 'ok'); }
    else { const t = toolById(o.toolId); t.stickout = o.stickout; for (const op of state.ops) if (op.toolId === t.id && !toolless(op)) op.status = 'pending'; toast(`Stickout of ${toolLabel(t)} set to ${o.stickout} mm`, 'ok'); }
    await addHoleOps(missing);
  });
}
// The operations for holes that can be made now (the same choices as the instant plan)
async function addHoleOps(groups) {
  const mm = v => +Number(v).toFixed(3); let n = 0;
  for (const g of groups) {
    const how = holeTool(g, state.tools.filter(t => !state.machine.limits.maxToolDiameter || t.diameter <= state.machine.limits.maxToolDiameter)); if (!how) continue;
    const type = how.how === 'drill' ? 'drill' : g.diameter > how.tool.diameter * 2.2 ? 'circular' : 'bore';
    if (addOp(type, { name: `${type === 'drill' ? 'Drill' : 'Bore'} ${g.count > 1 ? `${g.count} holes` : 'hole'} Ø${posFmt(g.diameter)}`, toolId: how.tool.id, noSelect: true, noGenerate: true, reason: 'These holes were left out until there was a tool for them',
      params: { holeSelect: 'diameter range', minDia: mm(g.diameter - 0.06), maxDia: mm(g.diameter + 0.06), ...(type === 'drill' ? { cycle: g.depth > g.diameter * 3 ? 'peck' : 'drill' } : {}) } })) n++;
  }
  if (!n) return toast('Still no tool that makes these holes. Check its size and length in the tool library', 'warn');
  if (state.settings.smartOrder !== false) { try { state.orderReasons = applySmartOrder(); } catch (e) { console.warn('smart order failed', e); } }
  renderTree(); persist(); await generateAll();
}
function showPlanResult(plan, total, r, check = null) {
  const ok = state.ops.filter(o => o.status === 'ok' && o.stats);
  const bad = state.ops.filter(failed);
  const dlg = modal({
    title: 'Toolpaths ready', iconName: 'check', narrow: true,
    body: `<div class="kpis">
        <div><span>Total cycle time</span><b>${fmtTime(total.seconds)}</b></div>
        <div><span>Operations</span><b>${ok.length}${bad.length ? ` <small class="bad-txt">(${bad.length} failed)</small>` : ''}</b></div>
        <div><span>Tool changes</span><b>${total.toolChanges}</b></div>
      </div>
      <div class="ai-card"><p><b>Plan (${r.provider === 'instant' ? 'instant, without AI' : AI_NAMES[r.provider] || 'Claude'}):</b> ${esc(brief(plan.summary, 160).short)}</p>${plan.setupNotes || brief(plan.summary, 160).more ? `<details><summary>Before you cut</summary>${brief(plan.summary, 160).more ? `<p>${esc(plan.summary)}</p>` : ''}${plan.setupNotes ? `<p>${esc(plan.setupNotes)}</p>` : ''}</details>` : ''}</div>
      ${planCheckHtml(check)}
      ${toolHelpHtml(plan.missing)}
      ${(() => { const more = [...(plan.added || []).map(x => cleanName(x, 300)), ...(plan.tidied || []), ...state.ops.filter(o => o._chose).map(o => o._chose)]; return more.length ? `<h5>WHAT THE APP ADDED OR CHANGED</h5><ul class="muted-p" style="padding-left:18px;margin:6px 0">${more.slice(0, 12).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''; })()}
      ${state.orderReasons?.length ? `<h5>ORDER</h5>${reasonsHtml(state.orderReasons)}` : ''}
      <h5>OPERATIONS</h5>${state.ops.map((o, i) => `<div class="plan-op">${icon(OPS[o.type]?.icon || 'cube', 18)}<div style="flex:1"><b>${i + 1}. ${esc(o.name)}</b><small>${esc(toolLabel(toolById(o.toolId)))}</small></div><span class="${failed(o) ? 'bad-txt' : ''}">${o.stats && !failed(o) ? fmtTime(o.stats.seconds) : 'failed'}</span></div>`).join('')}
      <h5>TOOL CHANGES</h5><p class="muted-p">${esc(toolChangeInfo())}</p>
      ${[...(plan.skipped || []), ...(plan.warnings || []).filter(w => !(plan.missing?.length && /^Ø[\d.]+ holes are left out/.test(w)) && !(check?.best?.report?.hold && /^Facing this side takes off the last stock/.test(w)))].map(w => `<div class="warn-line">${icon('warn', 14)}${esc(w)}</div>`).join('')}`,
    foot: `<button id="rSim">${icon('simulate', 15)}Simulate all</button><button class="primary" id="rClose">See the result</button>`,
  });
  wireToolHelp(dlg, plan.missing);
  dlg.querySelector('#rClose').onclick = () => { closeModal(); showResult(); };
  dlg.querySelector('#rSim').onclick = () => { closeModal(); startSim(); };
  if (plan.setupNotes) addChat('ai', `Plan applied. Setup notes: ${plan.setupNotes}`);
}

function addToolsFrom(list) {
  const map = {};
  for (const t of list || []) {
    if (!t || !t.type || !t.diameter) continue;
    const existing = state.tools.find(x => canReplace(x, t));
    if (existing) { map[t.id] = existing.id; continue; }
    const number = Math.max(0, ...state.tools.map(x => x.number || 0)) + 1;
    const clean = cleanTool(t, Object.keys(TOOL_TYPES), () => 'T' + uid()); if (!clean) continue;
    const nt = { flutes: 2, fluteLength: clean.diameter * 3, shankDiameter: clean.diameter, material: 'carbide', ...clean, id: 'T' + uid(), number: Number.isInteger(clean.number) && clean.number > 0 && !state.tools.some(x => x.number === clean.number) ? clean.number : number };
    state.tools.push(nt); map[t.id] = nt.id; planTools?.add(nt.id); if (state.rules.tools) state.rules.tools.push(nt.id); // (only reached when the user asked for a new cutter)
  }
  return map;
}
function cleanParams(type, params) {
  const allowed = new Set(OPS[type].params.map(p => p.key));
  const o = {};
  for (const [k, v] of Object.entries(params || {})) if (allowed.has(k)) o[k] = v;
  return o;
}

// ------------------------------------------------------------------ operation templates
// Saved sets of operations (with their tools and feeds) to reuse on other parts. Stored in localStorage 'datum.templates'.
const TPL_KEY = 'datum.templates';
function loadTemplates() { try { const l = JSON.parse(localStorage.getItem(TPL_KEY) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } }
function storeTemplates(list) { localStorage.setItem(TPL_KEY, JSON.stringify(list)); }

function openSaveTemplate() {
  if (!state.ops.length) return toast('Add some operations to this setup first', 'warn');
  const dlg = modal({
    title: 'Save as template', iconName: 'save', narrow: true,
    body: `<div class="fields"><label>Template name</label><input id="tName" value="${esc((activeProject()?.name || 'My') + ' operations')}" /></div>
      <h5>OPERATIONS TO INCLUDE (${esc(activeSetup()?.name || 'this setup')})</h5>
      ${state.ops.map(o => `<label class="chk" style="padding:3px 0"><input type="checkbox" data-op="${esc(o.id)}" checked /> ${esc(o.name)} <span style="color:var(--dim)">(${esc(OPS[o.type]?.name || o.type)}${o.toolId ? ', ' + esc(toolLabel(toolById(o.toolId))) : ''})</span></label>`).join('')}
      <p class="muted-p" style="margin-top:8px">Picked points (paths, holes, tabs) and fixed heights are not kept — they belong to this part.</p>`,
    foot: '<button id="tNo">Cancel</button><button class="primary" id="tYes">Save template</button>',
  });
  dlg.querySelector('#tNo').onclick = closeModal;
  dlg.querySelector('#tYes').onclick = () => {
    const ops = [...dlg.querySelectorAll('[data-op]')].filter(c => c.checked).map(c => opById(c.dataset.op)).filter(Boolean);
    if (!ops.length) return toast('Tick at least one operation', 'warn');
    const name = dlg.querySelector('#tName').value.trim() || 'Template';
    const list = loadTemplates();
    const tpl = makeTemplate(name, ops, state.tools);
    const i = list.findIndex(t => t.name === name);
    if (i >= 0) list[i] = tpl; else list.push(tpl);
    storeTemplates(list); closeModal();
    toast(`Saved template “${name}” (${ops.length} operation${ops.length > 1 ? 's' : ''})`, 'ok');
  };
}

function templateMenu(anchor) {
  closeMenus();
  const list = loadTemplates();
  const m = document.createElement('div'); m.className = 'menu';
  m.insertAdjacentHTML('beforeend', '<div class="sep">TEMPLATES</div>');
  if (!list.length) m.insertAdjacentHTML('beforeend', '<div class="mi"><div><b>No templates yet</b><small>Use “Save as template…” first</small></div></div>');
  for (const t of list) {
    const it = document.createElement('div'); it.className = 'mi';
    it.innerHTML = `${icon('copy', 20)}<div><b>${esc(t.name)}</b><small>${t.ops.length} operation${t.ops.length === 1 ? '' : 's'}</small></div>`;
    it.onclick = () => { closeMenus(); askApplyTemplate(t); }; m.appendChild(it);
  }
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = Math.min(r.left, innerWidth - 320) + 'px'; m.style.top = r.bottom + 4 + 'px';
  setTimeout(() => document.addEventListener('click', closeMenus, { once: true }), 0);
}
// Files from someone else can bring their own G-code, which goes into the program as it is.
function warnRawCode(p) {
  const n = countRawCode(p);
  if (n) toast(`This file has ${n} custom G-code step${n === 1 ? '' : 's'}. Read ${n === 1 ? 'it' : 'them'} before you run the program.`, 'warn');
}
function askApplyTemplate(tpl) {
  if (!state.part) return toast('Load a part first', 'warn');
  if (!state.ops.length) return applyTemplate(tpl, 'append');
  const dlg = modal({ title: `Apply “${esc(tpl.name)}”`, iconName: 'copy', narrow: true,
    body: `<p class="muted-p" style="font-size:13.5px">This setup already has ${state.ops.length} operation(s). Add the template’s ${tpl.ops.length} after them, or replace them?</p>`,
    foot: '<button id="aNo">Cancel</button><button id="aRep" class="danger">Replace</button><button id="aApp" class="primary">Add after</button>' });
  dlg.querySelector('#aNo').onclick = closeModal;
  dlg.querySelector('#aApp').onclick = () => { closeModal(); applyTemplate(tpl, 'append'); };
  dlg.querySelector('#aRep').onclick = () => { closeModal(); applyTemplate(tpl, 'replace'); };
}
async function applyTemplate(tpl, mode = 'append') {
  if (!state.part) return toast('Load a part first', 'warn');
  const { template, warnings } = validateTemplate(tpl, OPS);
  if (mode === 'replace') { for (const op of state.ops) viewer.removeToolpath(op.id); state.ops = []; }
  const resets = [], newTools = [];
  const added = [];
  for (const o of template.ops) {
    let toolId = null;
    if (o.tool) {
      let t = findMatchingTool(state.tools, o.tool);
      if (!t) {
        const spec = cleanTool(o.tool, Object.keys(TOOL_TYPES), uid); // templates can come from someone else's file
        if (!spec) { warnings.push(`Skipped “${o.name}”: its tool is not usable`); continue; }
        const d = spec.diameter;
        t = { flutes: 2, fluteLength: d * 3, shankDiameter: d, material: 'carbide', ...spec, id: 'T' + uid(), number: Math.max(0, ...state.tools.map(x => x.number || 0)) + 1 };
        state.tools.push(t); newTools.push(t);
      }
      toolId = t.id;
    }
    const { params, reset } = resetPartParams(o.type, o.params, OPS, opDefaults);
    const op = addOp(o.type, { name: o.name, toolId, params: cleanParams(o.type, params), feeds: o.feedsAuto ? undefined : { ...o.feeds, coolant: o.feeds?.coolant === 'off' ? undefined : o.feeds?.coolant }, reason: o.reason, noSelect: true, noGenerate: true });
    if (!op) continue;
    added.push(op);
    if (reset.length) resets.push(`${op.name} ${reset.join(' & ')}`);
  }
  if (state.settings.smartOrder !== false) { try { state.orderReasons = applySmartOrder(); } catch (e) { console.warn('smart order failed', e); } }
  renderTree(); persist();
  if (added[0]) select(added[0].id);
  const bits = [`Applied “${template.name}”: ${added.length} operation${added.length === 1 ? '' : 's'}`];
  if (newTools.length) bits.push(`${newTools.length} new tool${newTools.length === 1 ? '' : 's'} added to the library`);
  toast(bits.join(' · '), 'ok');
  warnRawCode(template);
  if (resets.length) toast('Reset to automatic: ' + resets.join(', '), 'warn');
  for (const w of warnings) toast(w, 'warn');
  if (added.length) await generateAll();
}

function openManageTemplates() {
  const draw = () => {
    const list = loadTemplates();
    const dlg = modal({
      title: 'Manage templates', iconName: 'save', narrow: true,
      body: list.length ? list.map((t, i) => `<div class="fx-row" style="align-items:center;gap:6px;padding:4px 0"><span style="flex:1;min-width:0"><b>${esc(t.name)}</b><br><small class="muted-p">${t.ops.map(o => esc(o.name)).join(' · ')}</small></span>
          <button data-ren="${i}" title="Rename">${icon('edit', 14)}</button><button data-exp="${i}" title="Export">${icon('download', 14)}</button><button class="ghost" data-del="${i}" title="Delete">${icon('trash', 14)}</button></div>`).join('')
        : '<p class="muted-p">No templates yet. Use “Save as template…” on a setup that has operations, or import a template file.</p>',
      foot: `<button id="tImp">${icon('upload', 14)}Import…</button><button class="primary" id="tDone">Done</button>`,
    });
    dlg.querySelector('#tDone').onclick = closeModal;
    dlg.querySelector('#tImp').onclick = () => pickFile('.json', async f => {
      const { template, warnings } = validateTemplate(JSON.parse(await f.text()), OPS);
      const l = loadTemplates();
      let name = template.name; while (l.some(t => t.name === name)) name += ' (2)';
      l.push({ ...template, name }); storeTemplates(l);
      toast(`Imported template “${name}”${warnings.length ? ' — ' + warnings.join('; ') : ''}`, warnings.length ? 'warn' : 'ok');
      draw();
    });
    dlg.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
      const l = loadTemplates(), t = l[+b.dataset.del];
      if (!(await confirmDialog(`Delete template “${t.name}”?`, 'This can’t be undone.', 'Delete'))) return draw();
      l.splice(+b.dataset.del, 1); storeTemplates(l); draw();
    });
    dlg.querySelectorAll('[data-exp]').forEach(b => b.onclick = () => { const t = list[+b.dataset.exp]; downloadBlob(new Blob([JSON.stringify(t, null, 2)], { type: 'application/json' }), `${t.name.replace(/[^\w.-]+/g, '_')}.datum-template.json`); });
    dlg.querySelectorAll('[data-ren]').forEach(b => b.onclick = async () => {
      const l = loadTemplates(), t = l[+b.dataset.ren];
      const v = await promptDialog('Rename template', 'New name', t.name);
      if (v && v.trim()) { t.name = v.trim(); storeTemplates(l); }
      draw();
    });
  };
  draw();
}

// ------------------------------------------------------------------ chat
function toggleChat(force) {
  const p = $('#chatPanel');
  const show = force ?? p.classList.contains('hidden');
  p.classList.toggle('hidden', !show);
  $('#chatProvider').textContent = aiName();
  if (show && !state.chat.length) addChat('sys', 'Ask anything about this setup — or tell me what to change ("use a 3 mm ball for finishing", "make roughing faster", "add tabs to the cut-out").');
  if (show) $('#chatText').focus();
}
$('#chatClose').onclick = () => toggleChat(false);
function addChat(role, text, extra = '') {
  state.chat.push(extra ? { role, text, extra } : { role, text });
  const d = document.createElement('div'); d.className = `msg ${role}`;
  d.textContent = text;
  for (const line of String(extra || '').split('\n').filter(Boolean)) { const a = document.createElement('div'); a.className = 'acts-applied' + (line.startsWith('✗') ? ' bad' : ''); a.textContent = line; d.appendChild(a); }
  $('#chatLog').appendChild(d); $('#chatLog').scrollTop = 1e9;
}
$('#chatForm').onsubmit = e => { e.preventDefault(); const t = $('#chatText').value.trim(); if (t) { $('#chatText').value = ''; sendChat(t); } };
$('#chatText').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#chatForm').requestSubmit(); } };
function chatContext() {
  return {
    material: state.material, machine: { name: state.machine.name, limits: state.machine.limits, coolant: state.machine.coolant, tabSize: tabSize() }, setupCoolant: activeSetup()?.coolant || 'machine', stock: stockBox(), partSummary: state.summary,
    tools: state.tools.filter(t => !pickedTools() || pickedTools().has(t.id)).map(t => ({ id: t.id, number: t.number, type: t.type, diameter: t.diameter, flutes: t.flutes, fluteLength: t.fluteLength, stickout: holderGeom(t).stickout, cornerRadius: t.cornerRadius, angle: t.angle, name: t.name })),
    operations: state.ops.map(o => ({ id: o.id, type: o.type, name: o.name, toolId: o.toolId, params: o.params, feeds: o.feeds, status: o.status, warnings: o.warnings, estSeconds: o.stats?.seconds })),
    selectedOperation: opById(state.selected)?.id || null,
    toolsPickedByUser: !!pickedTools()?.strict, spottingLast: !!state.rules.spotLast, partInStock: state.part ? Object.fromEntries(Object.entries(stockMargins()).map(([k, v]) => [k, +v.toFixed(2)])) : null,
    jobReview: (({ block, result }) => ({ status: block || 'simulated with no conflicts', simulation: result ? { ...result, stamp: undefined } : null }))(jobStatus()),
  };
}
const opState = o => ({ name: o.name, toolId: o.toolId, params: structuredClone(o.params || {}), feeds: { ...o.feeds }, visible: o.visible });
const toolName = id => { const t = toolById(id); return t ? toolLabel(t) : 'none'; };
// The assistant's changes are checked, applied, worked out and compared with the job before. What did not take goes back to
// the AI once; what still fails is shown as not done. The list of changes comes from the job itself, never from the AI's words.
async function sendChat(text) {
  addChat('user', text);
  const history = state.chat.filter(c => c.role !== 'sys').slice(-8, -1);
  const panel = new TaskPanel('Datum CAM is thinking'), pid = projects.active, setup = state.activeSetup;
  const moved = () => projects.active !== pid || state.activeSetup !== setup;
  learnFromEdits(); // what the user changed by hand, before the assistant changes anything
  if (plannedOps) plannedOps.others = new Set(state.ops.filter(o => !plannedOps.ops.has(o.id)).map(o => o.id)); // operations that were not planned
  const wasOps = new Map(state.ops.map(o => [o.id, opState(o)])), wasOrder = state.ops.map(o => o.id).join(), other = [];
  const changes = () => {
    const out = [];
    for (const [id, was] of wasOps) { const o = opById(id); if (!o) { out.push(`Deleted “${was.name}”`); continue; } const c = opChanges(OPS[o.type], was, opState(o), toolName); if (c.length) out.push(`${was.name}: ${c.join(', ')}`); }
    for (const o of state.ops) if (!wasOps.has(o.id)) out.push(`Added “${o.name}”${toolless(o) ? '' : ` with ${toolName(o.toolId)}`}`);
    const left = state.ops.map(o => o.id).filter(id => wasOps.has(id)).join();
    if (left !== wasOrder.split(',').filter(id => opById(id)).join()) out.push(`New order: ${state.ops.map(o => o.name).join(', ')}`);
    return [...out, ...other];
  };
  if (wantsSpotLast(text)) state.rules.spotLast = true;
  const jobTools = pickedTools(), extra = namedTools(text); if (jobTools && extra.some(id => !jobTools.has(id))) state.rules.tools = [...jobTools, ...extra.filter(id => !jobTools.has(id))];
  const badBefore = new Set(state.ops.filter(failed).map(o => o.id)); // operations that were already broken are not touched unasked
  let reply = '', missed = [], again = '';
  try {
    for (let round = 0; round < 2; round++) {
      const r = await runAI(panel, { kind: 'chat', ...(round ? { label: `${aiName()} is correcting what didn’t work` } : {}), prompt: chatPrompt({ message: text, context: { ...chatContext(), stockSettings: state.stock }, history, newTools: wantsNewTool(text), again, origins: Object.keys(ZERO_SPOTS) }) });
      if (panel.cancelled) throw Object.assign(new Error('Stopped'), { cancelled: true });
      if (moved()) { panel.close(); return toast('The assistant’s changes were not applied, because you opened another project or setup', 'warn'); }
      const j = r.json && !Array.isArray(r.json) ? r.json : null;
      const earlier = missed; missed = [];
      if (!j) {
        reply = reply || r.text || '';
        if (!looksLikeChange(text)) break;
        missed.push('The answer could not be read as JSON, so nothing in it was applied');
      } else {
        reply = j.reply || reply;
        const actions = Array.isArray(j.actions) ? j.actions : [], count = changes().length;
        const res = applyActions(actions, { generate: false, chat: true, allowMachine: true, allowTools: wantsNewTool(text), allowChamfer: /chamfer|deburr|bevel/i.test(text) });
        missed.push(...res.problems); other.push(...res.other); skipLearning();
        if (state.rules.spotLast) spotsToEnd();
        const todo = res.setup ? state.ops.slice() : res.touched;
        for (const [i, op] of todo.entries()) {
          if (panel.cancelled || moved() || !state.ops.includes(op)) break;
          panel.status(`Working out “${op.name}” (${i + 1} of ${todo.length})`);
          await generateOp(op, { noFix: true });
          if (failed(op)) missed.push(`“${op.name}” has no toolpath now: ${op.error || (op.warnings || []).join('; ') || 'unknown reason'}`);
          for (const w of op.warnings || []) if (/\btabs?\b/i.test(w)) missed.push(`“${op.name}”: ${w}`);
        }
        // (an answer that needs no change says so in notDone, or asks something back)
        if (round && !actions.length) missed.push(...earlier); // no second try was made
        else if (!actions.length && changes().length === count && (j.asked === true || (j.asked === undefined && looksLikeChange(text))) && !j.notDone?.length && !/\?\s*$/.test(reply)) missed.push('A change was asked for, but the answer had no actions, so nothing changed');
        if (!missed.length || round) { missed.push(...(Array.isArray(j.notDone) ? j.notDone : []).map(x => cleanName(x, 300)).filter(Boolean)); break; } // (what the AI itself says it can't do needs no second try)
      }
      if (round || panel.cancelled || moved()) break;
      again = secondTry(changes(), missed);
      panel.status('Some of it did not work. Asking again with the reasons.');
    }
    panel.close();
    if (moved()) return toast('The assistant stopped, because you opened another project or setup', 'warn');
    const list = changes(), tabs = state.ops.filter(o => o.params?.tabs && o.status === 'ok' && Number.isFinite(o.stats?.resolved?.tabs) && wasOps.has(o.id) ? opChanges(OPS[o.type], wasOps.get(o.id), opState(o)).some(c => /^(Holding tabs|Tab )/.test(c)) : false);
    const lines = [...list.slice(0, 30).map(c => '✓ ' + c), ...tabs.map(o => `✓ Checked: the toolpath of “${o.name}” leaves ${o.stats.resolved.tabs} tab${o.stats.resolved.tabs === 1 ? '' : 's'}`), ...[...new Set(missed)].map(m => '✗ Not done: ' + m)];
    if (!list.length && !missed.length && looksLikeChange(text)) lines.push('Nothing was changed');
    addChat('ai', reply || (list.length ? 'Done.' : '(no reply)'), lines.join('\n'));
    persistSoon();
    const broken = state.ops.filter(o => failed(o) && !badBefore.has(o.id)); if (broken.length) scheduleFix(broken);
  } catch (e) {
    panel.close();
    if (moved()) return;
    const list = changes();
    addChat('sys', e.cancelled ? 'Stopped.' : 'Error: ' + e.message, list.map(c => '✓ Already changed: ' + c).join('\n'));
  }
}
// allowTools: only when the user asked for a new cutter. The AI never adds one by itself.
// chat: the assistant panel. There every setting is checked and what could not be used is returned in problems.
function applyActions(actions, { generate = true, allowChamfer = false, allowMachine = false, allowTools = false, chat = false } = {}) {
  const done = [], problems = [], other = [];
  let setup = false;
  const touched = new Set();
  const idMap = {};
  const tid = id => idMap[id] || id;
  for (const a of actions) {
    try {
      if (a.action === 'addTool' && !allowTools) Object.assign(idMap, ownToolsFor([a.tool]));
      else if (a.action === 'addTool') { Object.assign(idMap, addToolsFrom([a.tool])); done.push(`added tool ${a.tool?.name || ''}`); }
      else if (a.action === 'update') {
        const op = opById(a.id); if (!op) { problems.push(`There is no operation with id “${cleanName(a.id, 40)}”`); continue; }
        if (isRawCode(op.type, op.params, a.params)) { done.push(`left ${op.name} alone (only you can edit G-code)`); problems.push(`“${op.name}” is G-code, which only you can edit`); continue; }
        const got = checkParams(OPS[op.type], a.params, op.params), fd = checkFeeds(a.feeds); if (!chat) delete fd.feeds.coolant; // only the user decides on coolant
        problems.push(...[...got.problems, ...fd.problems].map(p => `“${op.name}”: ${p}`));
        if (a.name) op.name = cleanName(a.name) || op.name;
        if (a.toolId) {
          const t = toolById(tid(a.toolId));
          if (t && pickedTools()?.strict && !pickedTools().has(t.id)) problems.push(`“${op.name}”: ${toolLabel(t)} was not picked for this job`);
          else if (!t) problems.push(`“${op.name}”: there is no tool “${cleanName(a.toolId, 40)}” in the library`);
          else if (chat && !OPS[op.type].tools.includes(t.type)) problems.push(`“${op.name}”: ${toolLabel(t)} does not suit this operation, which needs: ${OPS[op.type].tools.join(' or ')}`);
          else if (t.id !== op.toolId) { op.toolId = t.id; if (chat && !Object.keys(fd.feeds).length) { op.feeds = autoFeeds(op, t); op.feedsAuto = true; } } // (another cutter needs its own feeds)
        }
        op.params = { ...op.params, ...got.params };
        if (Object.keys(fd.feeds).length) { op.feeds = { ...op.feeds, ...fd.feeds }; if (fd.feeds.coolant) op.coolantOwn = true; if (['rpm', 'feed', 'plunge', 'ramp'].some(k => k in fd.feeds)) op.feedsAuto = false; } // asked for: not worked out again
        if (chat && typeof a.visible === 'boolean') { op.visible = a.visible; viewer.setToolpathVisible(op.id, op.visible); }
        touched.add(op); done.push(`updated ${op.name}`);
      } else if (a.action === 'add' && a.op && Object.hasOwn(OPS, a.op.type)) {
        if (a.op.type === 'chamfer2d' && !state.settings.deburr && !allowChamfer) { problems.push('A chamfer was left out, because deburring is off and you didn’t ask for it'); continue; }
        if (OPS[a.op.type].tools.length && a.op.toolId && !toolById(tid(a.op.toolId))) { done.push(`left out ${cleanName(a.op.name) || OPS[a.op.type].name} (needs a cutter that is not in your library)`); problems.push(`“${cleanName(a.op.name) || OPS[a.op.type].name}” was not added: there is no tool “${cleanName(a.op.toolId, 40)}” in the library`); continue; }
        if (pickedTools()?.strict && a.op.toolId && OPS[a.op.type].tools.length && !pickedTools().has(tid(a.op.toolId))) { problems.push(`“${cleanName(a.op.name) || OPS[a.op.type].name}” was not added: ${toolLabel(toolById(tid(a.op.toolId)))} is not one of the tools picked for this job`); done.push(`left out ${cleanName(a.op.name) || OPS[a.op.type].name} (its tool was not picked for this job)`); continue; }
        if (isRawCode(a.op.type, a.op.params)) { problems.push('The AI can’t write G-code into a program'); continue; } // the AI never writes raw G-code into a program
        if (chat && a.op.toolId && OPS[a.op.type].tools.length && !OPS[a.op.type].tools.includes(toolById(tid(a.op.toolId))?.type)) { problems.push(`“${cleanName(a.op.name) || OPS[a.op.type].name}” was not added: ${toolLabel(toolById(tid(a.op.toolId)))} does not suit it, it needs: ${OPS[a.op.type].tools.join(' or ')}`); continue; }
        const got = checkParams(OPS[a.op.type], a.op.params, opDefaults(a.op.type)), fd = checkFeeds(a.op.feeds); if (!chat) delete fd.feeds.coolant;
        problems.push(...[...got.problems, ...fd.problems].map(p => `“${cleanName(a.op.name) || OPS[a.op.type].name}”: ${p}`));
        const op = addOp(a.op.type, { ...a.op, toolId: tid(a.op.toolId), params: got.params, feeds: fd.feeds, after: a.after, noSelect: true, noGenerate: true });
        if (op) { touched.add(op); done.push(`added ${op.name}`); }
      } else if (a.action === 'delete') { const op = opById(a.id); if (op) { deleteOp(op.id); touched.delete(op); done.push(`deleted ${op.name}`); } else problems.push(`There is no operation with id “${cleanName(a.id, 40)}” to delete`); }
      else if (a.action === 'reorder' && Array.isArray(a.ids)) {
        const order = [...new Set(a.ids.map(opById).filter(Boolean))]; // an id listed twice must not duplicate the op
        state.ops = [...order, ...state.ops.filter(o => !order.includes(o))]; state.rules.keepOrder = true; done.push('reordered');
      } else if (a.action === 'machine' && a.limits && allowMachine) { // only when the user asked in the chat, never from an automatic fix
        for (const [k, v] of Object.entries(a.limits)) {
          const was = state.machine.limits[k];
          if (!Object.hasOwn(state.machine.limits, k)) { problems.push(`The machine has no limit called “${cleanName(k, 40)}”`); continue; }
          if (k === 'controller' ? Object.hasOwn(POSTS, v) : v !== '' && v !== null && typeof v !== 'object' && Number.isFinite(Number(v)) && Number(v) >= 0) state.machine.limits[k] = k === 'controller' ? v : Number(v);
          else { problems.push(`Machine limit ${k} can’t be ${cleanName(v, 40)}`); continue; }
          if (was !== state.machine.limits[k]) other.push(`Machine ${k} ${cleanName(was, 40)} → ${cleanName(state.machine.limits[k], 40)}`);
        }
        done.push('updated machine limits');
      } else if (a.action === 'setup' && chat) {
        const r = checkSetup(a, { stock: state.stock, material: state.material, materials: Object.keys(MATERIALS), origins: Object.keys(ZERO_SPOTS), part: state.part ? [state.part.bounds.xmax - state.part.bounds.xmin, state.part.bounds.ymax - state.part.bounds.ymin] : null });
        problems.push(...r.problems);
        if (r.coolant) { const was = coolantOf(); setCoolant(r.coolant); if (was !== coolantOf()) other.push(`Coolant ${was} → ${coolantOf()} for every operation${state.ops.some(o => o.coolantOwn) ? ' without its own' : ''}`); done.push('updated the coolant'); }
        if (r.changes.length) { Object.assign(state.stock, r.stock); state.material = r.material; other.push(...r.changes); done.push('updated the setup'); setup = true; }
      } else problems.push(`The app can’t do “${cleanName(a.action || 'an action without a name', 40)}”${a.action === 'add' ? ` (unknown operation type “${cleanName(a.op?.type, 40)}”)` : ''}`);
    } catch (e) { console.warn('action failed', a, e); problems.push(`“${cleanName(a?.action, 40)}” failed: ${e.message}`); }
  }
  if (setup) setupChanged();
  renderTree(); renderProps(); persistSoon();
  if (generate) for (const op of touched) generateOp(op);
  return { done, touched: [...touched].filter(o => state.ops.includes(o)), problems, other, setup };
}

// ------------------------------------------------------------------ post processor
// What every program of the open setup is written with, the restart file included.
// The name of the program, and so of its file: what was typed for this setup, or else the project (or part) and the setup, so
// that the files of two setups never have the same name.
function autoProgram() {
  const job = activeProject()?.name || '', part = (state.part?.name || '').replace(/\.[^.]+$/, '');
  return [/^(Project \d+)?$/.test(job) && part ? part : job || 'program', state.setups.length > 1 ? activeSetup()?.name : ''].filter(Boolean).join(' ');
}
const programName = () => activeSetup()?.program || autoProgram();
function programOptions() {
  const st = state.settings;
  return { ...state.post, programName: programName(), arcs: state.post.arcs !== false, arcTol: 0.005, wcs: wcsPoint(), safeZ: programSafeZ(), workOffset: activeSetup()?.workOffset || 'G54',
    toolChange: st.toolChange === 'split' ? 'pause' : st.toolChange, probe: st.probe, sensor: st.sensor, homed: st.homed !== false, topGap: Number(st.topGap) || 0 };
}
function openPostDialog() {
  syncCoolant();
  learnFromEdits(); // these are the settings you are going to cut with
  const ready = state.ops.filter(o => o.visible !== false);
  if (!ready.length && !(state.setups.length > 1 && state.setups.some(x => x.id !== state.activeSetup && (x.liveOps || x.ops || []).length))) return toast('No operations to post', 'warn');
  const p = state.post, st = state.settings;
  const tcOpt = (v, label) => `<option value="${v}" ${st.toolChange === v ? 'selected' : ''}>${label}</option>`;
  const dlg = modal({
    title: 'Post process — save G-code', iconName: 'post',
    body: `<div class="cols"><div><div class="fields post-fields">
        ${state.setups.length > 1 ? `<label>Setups</label><select id="pScope"><option value="this">This setup (${esc(setupLabel(activeSetup()))})</option><option value="all">All setups (${state.setups.length})</option></select>
        <label id="pOutL" class="hidden">Output</label><select id="pOut" class="hidden"><option value="files">One file per setup</option><option value="one">One file, pause between setups</option></select>` : ''}
        <label>Post processor</label><select id="pPost">${Object.entries(POSTS).map(([k, v]) => `<option value="${k}" ${k === p.post ? 'selected' : ''}>${v.name}</option>`).join('')}</select>
        <label>Output units</label><select id="pUnits"><option ${p.units === 'mm' ? 'selected' : ''}>mm</option><option ${p.units === 'inch' ? 'selected' : ''}>inch</option></select>
        <label id="pNameL">Program name<small>Also the name of the file</small></label><input id="pName" value="${esc(activeSetup()?.program || '')}" placeholder="${esc(autoProgram())}" />
        <label>Program number</label><input id="pNum" value="${esc(p.programNumber)}" />
        <label>Spindle spin-up dwell (s)</label><input id="pDelay" value="${esc(p.spindleDelay ?? 5)}" />
        <label>Tool changes</label><select id="pTc">${tcOpt('pause', 'Pause, I re-zero Z')}${tcOpt('probe', 'Pause + touch-plate probe')}${tcOpt('split', 'One file per tool')}${tcOpt('m6', 'M6 (controller handles it)')}${tcOpt('sensor', 'Tool length sensor: zero once')}</select>
      </div>
      <label class="chk" style="padding:6px 0 0"><input type="checkbox" id="pArcs" ${p.arcs !== false ? 'checked' : ''} /> Use arcs (G2/G3) — smoother motion, smaller files</label>
      <p class="muted-p" style="margin-top:6px">Touch plate and tool length sensor are set up in Settings → G-code &amp; tool changes. <a href="#" id="pGuide">Sensor guide</a> · <a href="#" id="pPauseGuide">Pause, stop and restart</a></p>
      <div id="pOpsBox"><h5>OPERATIONS</h5>${ready.map(o => `<label class="chk" style="padding:3px 0"><input type="checkbox" data-op="${esc(o.id)}" checked /> ${esc(o.name)} <span style="color:var(--dim)">(${toolless(o) ? 'program step' : esc(toolLabel(toolById(o.toolId)))}${o.status !== 'ok' ? ', will be generated' : ''})</span></label>`).join('')}</div>
      <h5>CHECK BEFORE SAVING</h5><div id="pCheck" class="box"><span class="muted-p">Runs when you preview or save.</span></div>
      </div><div><h5 class="with-btn">PREVIEW<button class="ghost" id="pPreview">Update</button></h5><pre class="code" id="pPrev">Click “Update” to see the program.</pre></div></div>`,
    foot: `<button id="pCancel">Close</button><button id="pList">${icon('tools', 15)}Tool-change checklist</button><button id="pSheet" title="One page to print for the machine: a picture, the zero point, tools and clamps">${icon('post', 15)}Setup sheet</button><button id="pEach" title="One file for each operation, numbered in run order, with a run-order sheet">${icon('download', 15)}Save each operation</button><button class="primary" id="pSave">${icon('download', 15)}Post &amp; save</button><button id="pSend" ${st.ncsender?.enabled ? '' : 'disabled'} title="${st.ncsender?.enabled ? 'Load this program into ncSender (it will not start)' : 'Turn on ncSender in Settings first'}">${icon('machine', 15)}Send to ncSender</button>`,
  });
  const read = () => {
    p.post = dlg.querySelector('#pPost').value; p.units = dlg.querySelector('#pUnits').value;
    activeSetup().program = dlg.querySelector('#pName').value.trim(); p.programNumber = Number(dlg.querySelector('#pNum').value) || 1001;
    p.spindleDelay = Number(dlg.querySelector('#pDelay').value) || 0;
    st.toolChange = dlg.querySelector('#pTc').value;
    p.arcs = dlg.querySelector('#pArcs').checked;
    persistSoon();
    return [...dlg.querySelectorAll('[data-op]')].filter(c => c.checked).map(c => opById(c.dataset.op));
  };
  const entriesFor = async () => {
    const ops = read(); await readyZero();
    for (const o of ops) if (o.status !== 'ok' && (toolless(o) || toolById(o.toolId))) await generateOp(o);
    return completeEntries(ops);
  };
  const opts = programOptions;
  const allMode = () => dlg.querySelector('#pScope')?.value === 'all';
  const syncScope = () => { const a = allMode(); dlg.querySelector('#pOpsBox').classList.toggle('hidden', a); for (const id of ['#pName', '#pNameL']) dlg.querySelector(id).classList.toggle('hidden', a); dlg.querySelector('#pOut')?.classList.toggle('hidden', !a); dlg.querySelector('#pOutL')?.classList.toggle('hidden', !a); };
  dlg.querySelector('#pScope')?.addEventListener('change', syncScope);
  const showCheck = code => {
    const issues = noPraise([...zeroIssues(), ...checkGcode(code, p.post)]), loose = jobStatus().result?.hold;
    if (loose) issues.unshift(['warn', loose === 'free' ? 'This job cuts the part loose, and nothing holds it. Leave tabs, or hold down the part itself.' : 'Part of this job cuts while only tabs hold the part. Tape or clamp down the part itself.']);
    dlg.querySelector('#pCheck').innerHTML = issues.map(([k, t]) => `<div class="chk-line ${k}">${k === 'ok' ? '✓' : k === 'warn' ? '⚠' : '✗'} ${esc(t)}</div>`).join('');
    return issues;
  };
  dlg.querySelector('#pCancel').onclick = closeModal;
  dlg.querySelector('#pGuide').onclick = e => { e.preventDefault(); read(); openSensorGuide(openPostDialog); };
  dlg.querySelector('#pPauseGuide').onclick = e => { e.preventDefault(); read(); openPauseGuide(openPostDialog); };
  dlg.querySelector('#pSheet').onclick = () => { read(); openSetupSheet(allMode()); };
  dlg.querySelector('#pList').onclick = async () => { try { showToolChecklist(await entriesFor()); } catch (e) { postError(e); } };
  const postError = e => {
    console.warn(e);
    dlg.querySelector('#pCheck').innerHTML = `<div class="chk-line bad">✗ ${esc(e.message || String(e))}</div>`;
    dlg.querySelector('#pPrev').textContent = 'Could not post this program — see the message under "Check before saving".';
    return null;
  };
  dlg.querySelector('#pPreview').onclick = async () => { try {
    let code;
    if (allMode()) { read(); const r = await buildAllSetups(); if (!r) return; code = r.files.map(f => (r.files.length > 1 ? `; ===== ${f.name} =====\n` : '') + f.code).join('\n'); showChecks(r.files, r.groups); }
    else code = postProcess(await entriesFor(), opts());
    const lines = code.split('\n');
    dlg.querySelector('#pPrev').textContent = lines.slice(0, 400).join('\n') + (lines.length > 400 ? `\n… (${lines.length.toLocaleString()} lines total)` : '');
    if (!allMode()) showCheck(code);
  } catch (e) { postError(e); } };
  // The preview is there right away and follows the settings, as long as nothing has to be worked out for it first
  let previewT = null; const body = dlg.querySelector('.modal-body'); // (the window itself is used again for every dialog)
  const autoPreview = () => { clearTimeout(previewT); previewT = setTimeout(() => {
    if (!body.isConnected || allMode()) return;
    const on = [...dlg.querySelectorAll('[data-op]')].filter(c => c.checked).map(c => opById(c.dataset.op));
    if (on.length && on.every(o => o?.status === 'ok')) dlg.querySelector('#pPreview').onclick();
  }, 60); };
  body.addEventListener('change', autoPreview); autoPreview();
  const ext = () => postExt(p.post);
  // The files to write: one, or one per tool in "one file per tool" mode.
  const buildOutput = entries => {
    const e = ext();
    const base = programName().replace(/[^\w.-]+/g, '_') || 'program';
    if (st.toolChange !== 'split') return [{ name: `${base}.${e}`, code: postProcess(entries, opts()) }];
    const groups = perTool(entries); // one file per tool, numbered in the order to run them
    if (!groups.length) return [{ name: `${base}.${e}`, code: postProcess(entries, opts()) }];
    return groups.map((g, i) => ({ name: `${base}_${String(i + 1).padStart(2, '0')}_T${g.tool.number}_${toolSlug(g.tool, p.units)}.${e}`, code: postProcess(g.list, opts()) }));
  };
  const showChecks = (files, setups = []) => {
    let all = setups.flatMap(g => (g.zeroIssues || []).map(([k, t]) => [k, `${g.name}: ${t}`])); all.push(...files.flatMap(f => checkGcode(f.code, p.post).map(([k, t]) => [k, files.length > 1 ? `${f.name}: ${t}` : t]))); all = noPraise(all);
    dlg.querySelector('#pCheck').innerHTML = all.map(([k, t]) => `<div class="chk-line ${k}">${k === 'ok' ? '✓' : k === 'warn' ? '⚠' : '✗'} ${esc(t)}</div>`).join('');
    return all;
  };
  // All setups: switch through each one, generate what's pending, then post one file per setup or one file with a pause between setups.
  const buildAllSetups = async () => {
    const groups = await gatherSetups();
    const e = ext(), safe = s => String(s).replace(/[\\\\/:*?"<>|]+/g, '_').trim();
    const proj = safe(activeProject()?.name || 'program');
    if (!groups.some(g => g.entries.length)) { toast('Nothing to save', 'warn'); return null; }
    const base = { ...opts(), toolChange: st.toolChange === 'split' ? 'pause' : st.toolChange };
    const mode = dlg.querySelector('#pOut')?.value || 'files';
    let files; const entries = groups.flatMap(g => g.entries);
    if (mode === 'one' && typeof postMod.postSetups === 'function') {
      const code = postMod.postSetups(groups.map(g => ({ name: g.name, workOffset: g.workOffset, wcs: g.wcs, entries: g.entries })), { ...base, safeZ: Math.max(...groups.map(g => g.safeZ)) });
      files = [{ name: `${proj}.${e}`, code }];
    } else {
      if (mode === 'one') toast('This build’s post processor can’t join setups into one file — saving one file per setup instead', 'warn');
      files = groups.filter(g => g.entries.length).map(g => ({ name: `${proj} - ${safe(g.name)}.${e}`, code: postProcess(g.entries, { ...base, wcs: g.wcs, safeZ: g.safeZ, workOffset: g.workOffset }) }));
    }
    return { entries, files, groups };
  };
  // Shared by Save and Send: build, check, and ask before going ahead if the check found problems.
  const prepare = async (okLabel) => { try {
    if (allMode()) {
      read();
      const r = await buildAllSetups(); if (!r) return null;
      const issues = showChecks(r.files, r.groups);
      if (issues.some(i => i[0] === 'bad') && !(await confirmDialog('The G-code check found problems', issues.filter(i => i[0] === 'bad').map(i => '• ' + i[1]).join('\n') + `\n\n${okLabel}?`, okLabel))) return null;
      return r;
    }
    const entries = await entriesFor();
    if (!entries.length) { toast('Nothing to save', 'warn'); return null; }
    const issues = showCheck(postProcess(entries, opts()));
    if (issues.some(i => i[0] === 'bad') && !(await confirmDialog('The G-code check found problems', issues.filter(i => i[0] === 'bad').map(i => '• ' + i[1]).join('\n') + `\n\n${okLabel}?`, okLabel))) return null;
    return { entries, files: buildOutput(entries) };
  } catch (e) { return postError(e); } };
  dlg.querySelector('#pSave').onclick = async () => {
    const r = await prepare('Save anyway');
    if (!r) return;
    if (r.files.length > 1) {
      const where = await saveFileSet(r.files, programName());
      if (!where) return;
      toast(`Saved ${r.files.length} files in ${where}, one per ${allMode() ? 'setup' : 'tool change, numbered in run order'}`, 'ok');
      if (!allMode()) showToolChecklist(r.entries);
    } else {
      downloadBlob(new Blob([r.files[0].code], { type: 'text/plain' }), r.files[0].name);
      toast(`Saved ${r.files[0].name} (${r.files[0].code.split('\n').length.toLocaleString()} lines)`, 'ok');
    }
  };
  // Every operation in a file of its own, for this setup or all of them, with a run sheet. Each file starts by itself:
  // Z up, spindle on, spin-up wait.
  dlg.querySelector('#pEach').onclick = async () => { try {
    let setups;
    if (allMode()) { read(); setups = (await gatherSetups()).filter(g => g.entries.length); }
    else { const entries = await entriesFor(); setups = [{ name: activeSetup()?.name || 'Setup 1', workOffset: activeSetup()?.workOffset || 'G54', wcs: wcsPoint(), zeroIssues: zeroIssues(), safeZ: programSafeZ(), entries }]; } // (the zero is only known after that)
    const job = (!allMode() && activeSetup()?.program) || activeProject()?.name || 'program', base = opts();
    const files = operationFiles(setups, { job, ext: ext(), units: p.units });
    if (!files.length) return toast('Nothing to save', 'warn');
    // with a tool length sensor only the first file of a setup sets the reference; the others keep it
    files.forEach((f, i) => { f.code = postProcess(f.group.list, { ...base, sensorStart: i && files[i - 1].setup === f.setup ? 'keep' : 'zero', wcs: f.setup.wcs, safeZ: f.setup.safeZ, workOffset: f.setup.workOffset, programName: f.title, programNumber: (Number(p.programNumber) || 1001) + i }); });
    const bad = showChecks(files, setups).filter(i => i[0] === 'bad');
    if (bad.length && !(await confirmDialog('The G-code check found problems', bad.map(i => '• ' + i[1]).join('\n') + '\n\nSave anyway?', 'Save anyway'))) return;
    const note = st.toolChange === 'sensor' ? ' when the machine asks. It is measured on the sensor: do not set zero again, and do not home or reset between these files' : st.toolChange === 'm6' ? '' : ', then re-zero Z only (leave X and Y alone)';
    const sheet = { name: `${slug(job, 40) || 'program'}_00_run-order.txt`, code: runSheet(files, { job, fmtTime, note }) };
    const where = await saveFileSet([sheet, ...files], job);
    if (where) toast(`Saved ${files.length} operation${files.length > 1 ? 's' : ''} and a run-order sheet in ${where}`, 'ok');
  } catch (e) { postError(e); } };
  dlg.querySelector('#pSend').onclick = async () => {
    const r = await prepare('Send anyway');
    if (!r) return;
    if (r.files.length === 1) await ncSendFile(r.files[0]);
    else ncSendPicker(r.files, () => openPostDialog());
  };
}

// ------------------------------------------------------------------ guides: tool length sensor, pause and stop
function showGuide(title, iconName, body, back) {
  const dlg = modal({ title, iconName, body, foot: '<button class="primary" id="gdOk">Back</button>' });
  dlg.querySelector('#gdOk').onclick = back; dlg.querySelector('#mClose').onclick = back;
}
function openSensorGuide(back) {
  const nc = state.settings.sensor.by === 'ncsender';
  showGuide('Tool length sensor', 'tools', `<h5>EVERY JOB</h5>
    <ol class="steps"><li>Home the machine.</li><li>Load the <b>first tool of the program</b>${nc ? ', <b>set it as the current tool in ncSender</b>, and only then' : ' and'} set X, Y and Z zero with it.</li><li>Start the program, with a hand on the stop button. It comes down slowly once and stops above the part, so you can check the height. Press start to go on.</li><li>At each tool change the machine lifts and waits. Swap the bit and press start. It is measured, and you never set zero again.</li></ol>
    <h5>SET UP ONCE: ${nc ? 'NCSENDER' : 'GRBLHAL'}</h5>
    ${nc ? `<ol class="steps"><li>In ncSender, install the <b>Manual Tool Changer</b> plugin.</li><li>Jog over the middle of the sensor and use <b>Grab</b> for the Tool Setter position, then pick a spot for swapping tools.</li><li>Measure one tool with its tool length button while you watch, with a hand on the stop button.</li></ol><p class="muted-p"><b>The order matters.</b> If ncSender shows no tool when you set Z zero, it does not keep that zero, and the tool goes far too deep. If you swap a bit by hand, measure it again before you set zero.</p>`
    : `<ol class="steps"><li>The sensor has to be fixed to the machine and wired to the probe (or tool setter) input. Press it by hand and check that your sender shows it.</li><li>In your sender’s settings, set <code>$341=3</code> (measure by itself), <code>$346=0</code> (don’t go back down after a change) and <code>$342</code> to how far it may search, for example 60 mm.</li><li>Home, load your <b>longest</b> bit, jog over the middle of the sensor and stop about 5 mm above it. Then send <code>G49</code> and after it <code>G10 L20 P9 X0 Y0 Z0</code>. That saves the spot (G59.3).</li><li><code>$342</code> must be more than the length difference between your longest and shortest bit, plus 10 mm.</li></ol><p class="muted-p"><b>$346=0 matters.</b> With it on, a longer bit can be sent back too high or too low after a change.</p>`}
    <h5>BEFORE YOU TRUST IT</h5><p class="muted-p">Run a two-tool program in the air first: set Z zero well above the stock and keep a hand on the stop button. Check that both tools reach the same height.</p>`, back);
}
function openPauseGuide(back) {
  showGuide('Pause, stop and restart', 'simulate', `<h5>PAUSES IN THE PROGRAM</h5><p class="muted-p">Z goes all the way up, then the spindle stops. When you press start: Z up, spindle on, spin-up wait, over the part, then down.</p>
    <h5>THE PAUSE BUTTON</h5><p class="muted-p">This is your controller, not the program. It stops where it is, <b>with the spindle still turning in the cut</b>, and carries on from the same spot. Good for a short look. Don’t reach in, and don’t jog.</p>
    <p class="muted-p">grblHAL can also <b>park</b>: Z lifts, the spindle stops, and on resume it spins up and waits before going back into the cut. It is started by the safety door input or a “door” button in your sender, not by the normal pause. The machine has to be homed.</p>
    <table class="grid"><tr><th>Setting</th><th>Set it to</th></tr><tr><td><code>$41</code></td><td>Parking on</td></tr><tr><td><code>$42</code></td><td>Z axis</td></tr><tr><td><code>$56</code></td><td>How far it pulls out slowly first, for example 5 mm</td></tr><tr><td><code>$58</code></td><td>Height to park at, for example -5 (just below the top)</td></tr><tr><td><code>$392</code></td><td>Spin-up wait after parking, at least ${esc(state.post.spindleDelay ?? 5)} s</td></tr><tr><td><code>$394</code></td><td>Spin-up wait whenever the spindle starts again, at least ${esc(state.post.spindleDelay ?? 5)} s</td></tr></table>
    <p class="muted-p" style="margin-top:8px">Not every board has all of these. Try it in the air first.</p>
    <h5>STOP</h5><p class="muted-p">Stop ends the program. Don’t just press start again halfway:</p>
    <ol class="steps"><li>Jog Z up, then home the machine.</li><li>To start over, load the first tool and set Z zero with it again. grblHAL remembers the length of the last tool after a stop, so an old zero can be wrong.</li><li>To carry on, simulate the job, drag to just before the place it stopped, and click <b>Resume from here</b>.</li></ol>`, back);
}

// Printable list of every tool change, in order, with what to do at each one.
// ---- setup sheet: one page per setup to take to the machine (setupsheet.js)
// The flat floors of the part, at the exact height the model has them (the analysis rounds to 0.02 mm)
function flatFloors() {
  const b = state.part.bounds, all = (state.summary?.flatLevels || []).filter(l => l.z > b.zmin + 0.05 && l.area > 15).map(l => ({ ...l, exact: l.z, off: 0.021 })), p = state.part.geometry.attributes.position.array;
  if (all.length) for (let k = 2; k < p.length; k += 3) for (const l of all) { const d = Math.abs(p[k] - l.z); if (d < l.off) { l.off = d; l.exact = p[k]; } }
  // a depth is measured from the highest flat face: a dome or a rounded edge may stand a little higher
  const top = Math.max(...all.map(l => l.exact)), floors = all.filter(l => l.z < b.zmax - 0.05 && l.exact < top - 0.01).map(l => ({ ...l, depth: top - l.exact }));
  return floors;
}
// The part from above for the drawing: its outline, what stands above each flat floor, and the holes. In mm from the corner of the stock.
function sheetDrawing(sb) {
  const b = state.part.bounds, at = l => l.map(p => [(p[0] ?? p.x) - sb.xmin, (p[1] ?? p.y) - sb.ymin]), tris = state.part.geometry.attributes.position.array, few = loops => loops && loops.reduce((n, l) => n + l.length, 0) < 6000 ? loops : null;
  const above = z => { try { return few(sliceAbove(tris, z).map(toMM).filter(l => l.length > 2)); } catch { return null; } };
  const floors = flatFloors().sort((p, q) => p.z - q.z).slice(-5), z = wcsPoint();
  return {
    part: [b.xmin - sb.xmin, b.ymin - sb.ymin, b.xmax - sb.xmin, b.ymax - sb.ymin], outline: (partOutline() || []).map(at), steps: floors.map(l => above(l.z + 0.03)).filter(l => l?.length).map(l => l.map(at)),
    holes: (state.summary?.holes || []).map(h => ({ x: h.x - sb.xmin, y: h.y - sb.ymin, d: h.diameter })), zero: [z[0] - sb.xmin, z[1] - sb.ymin],
    clamps: [...viseBoxes(activeSetup()?.vise, sb).map(j => ({ kind: 'vise', x: j.xmin - sb.xmin, y: j.ymin - sb.ymin, w: j.xmax - j.xmin, l: j.ymax - j.ymin })), ...(state.fixtures || []).filter(f => f.enabled !== false).map(f => ({ kind: f.kind, x: +f.x, y: +f.y, w: +f.w, l: +f.l }))],
  };
}
// The sizes this setup finishes, to measure before the part comes off the machine. low: each operation's deepest Z
function sheetChecks(entries, low, sb, i) {
  const b = state.part.bounds, out = [], cuts = entries.filter(e => e.tool && Number.isFinite(low(e))), deep = e => low(e) + wcsPoint()[2];
  if (cuts.some(e => (e.op.type === 'contour2d' ? !/inner/i.test(e.op.params?.side || '') : e.op.type === 'contour') && deep(e) < b.zmin + 0.5)) out.push({ name: 'Length, along X', size: b.xmax - b.xmin, with: 'Calipers' }, { name: 'Width, along Y', size: b.ymax - b.ymin, with: 'Calipers' });
  if (cuts.some(e => e.op.type === 'face' && Math.abs(deep(e) - b.zmax) < 0.05) && (i > 0 || b.zmin - sb.zmin < 0.05)) out.push({ name: 'Thickness', size: b.zmax - b.zmin, with: 'Calipers' });
  const closed = new Set((state.summary?.enclosedPockets || []).map(p => p.floor.toFixed(2))), floors = flatFloors().sort((p, q) => q.area - p.area);
  for (const l of floors.filter(l => cuts.some(e => !['face', 'contour2d', 'drill', 'tap', 'thread'].includes(e.op.type) && e.tool.type !== 'spot' && Math.abs(deep(e) - l.z) < 0.06)).slice(0, 3)) out.push({ name: closed.has(l.z.toFixed(2)) ? 'Pocket depth' : 'Recess depth', size: l.depth, with: 'Depth gauge' });
  const sizes = new Map(); for (const h of state.summary?.holes || []) { const k = h.diameter.toFixed(2); sizes.set(k, { d: h.diameter, n: (sizes.get(k)?.n || 0) + 1 }); }
  const made = d => cuts.some(e => { const p = e.op.params || {}, t = e.tool; if (p.spotOnly || t.type === 'spot') return false; if (e.op.type === 'drill') return t.type === 'drill' && Math.abs(t.diameter - d) < 0.1; return ['bore', 'circular'].includes(e.op.type) && t.diameter < d && d >= (Number(p.minDia) || 0) - 0.01 && d <= (Number(p.maxDia) || 1e9) + 0.01; });
  for (const h of [...sizes.values()].filter(h => made(h.d)).slice(0, 4)) out.push({ name: h.n > 1 ? `${h.n} holes, diameter` : 'Hole, diameter', size: h.d, with: 'Pin gauge or calipers' });
  return out;
}
const postExt = post => ({ fanuc: 'nc', haas: 'nc', mach: 'tap', linuxcnc: 'ngc', grbl: 'nc', grblHAL: 'nc', uccnc: 'tap', marlin: 'gcode' }[post] || 'nc');
function sheetSetup(entries, i, all) {
  const su = activeSetup(), sb = stockBox(), b = state.part.bounds, s = state.stock, z0 = wcsPoint()[2], secs = e => e.op.stats?.seconds || 0, mode = state.settings.toolChange;
  const groups = []; for (const e of entries.filter(x => x.tool)) { const g = groups.at(-1); if (g?.tool.id === e.tool.id) g.list.push(e); else groups.push({ tool: e.tool, list: [e] }); }
  const lowest = m => { let z = Infinity; for (let k = 0; k < (m?.length || 0); k += 4) if (m[k] !== 0 && m[k] !== 4) z = Math.min(z, m[k + 3]); return Number.isFinite(z) ? z - z0 : null; };
  const { block, result } = jobStatus(), vise = su.vise ? viseState() : null, spot = ZERO_SPOTS[s.wcs] || ZERO_SPOTS['top-front-left'], low = new Map(entries.map(e => [e, lowest(e.moves)])), on = (state.fixtures || []).filter(f => f.enabled !== false && f.kind !== 'keep-out').length;
  // the last cut round the outside, when it leaves stock underneath that keeps the part in place
  const round = i === 0 && !result?.hold ? entries.find(e => e.op.type === 'contour2d' && !/inner/i.test(e.op.params?.side || '') && low.get(e) !== null) : null, under = round ? low.get(round) + z0 - sb.zmin : 0;
  return {
    index: i, name: su.name, workOffset: su.workOffset || 'G54', image: viewer.picture(660, 460), drawing: sheetDrawing(sb), checks: sheetChecks(entries, e => low.get(e) ?? NaN, sb, i), stock: { x: sb.xmax - sb.xmin, y: sb.ymax - sb.ymin, z: sb.zmax - sb.zmin },
    part: { name: state.part.name, x: b.xmax - b.xmin, y: b.ymax - b.ymin, z: b.zmax - b.zmin, above: sb.zmax - b.zmax, below: b.zmin - sb.zmin },
    zero: { label: spot.label, on: s.wcs === 'part origin' ? '' : onPart() ? 'part' : 'stock' },
    clamps: (state.fixtures || []).filter(f => f.enabled !== false).map(f => ({ name: f.name, kind: f.kind, x: +f.x, y: +f.y, w: +f.w, l: +f.l, h: f.kind === 'keep-out' ? null : +f.h })),
    held: [su.vise && su.vise.on !== false ? 'Vise' : '', on ? `${on} clamp${on > 1 ? 's' : ''}` : '', su.held ? 'part held itself' : ''].filter(Boolean).join(', '),
    notes: [i > 0 && s.only ? 'Before you start, cut the tabs and take the loose stock off' : '', i > 0 && s.same && JSON.stringify(rotationOf(su)) !== JSON.stringify(rotationOf(state.setups[i - 1])) ? 'Turn the block over: it is the same block as in the setup before' : '', su.vise && su.vise.on !== false ? `Hold it in the vise: ${viseText(su.vise)}` : '',
      onPart() ? zeroHow() : '', under > 0.5 ? `“${round.op.name}” stops ${sheetLength(under, state.post.units)} above the bottom of the stock. That layer holds the part, so don’t cut any deeper in this setup` : ''].filter(Boolean),
    tools: groups.map(g => ({ number: g.tool.number, name: g.tool.name || toolLabel(g.tool), type: g.tool.type, diameter: g.tool.diameter, stickout: holderGeom(g.tool).stickout, flutes: Number(g.tool.flutes) || null, material: g.tool.material })),
    ops: entries.map(e => ({ name: e.op.name, tool: e.tool?.number ?? null, rpm: e.op.feeds?.rpm, feed: e.op.feeds?.feed, seconds: secs(e), depth: low.get(e) })),
    toolChange: { probe: 'the machine stops. Swap the bit, put the touch plate under it and press Resume.', sensor: 'the machine lifts and waits. Swap the bit and press start. It is measured on the sensor: do not set zero again.', split: 'every tool has its own file. Swap the bit, set only Z zero again, then start the next file.', m6: 'the controller stops or swaps the tool by itself.' }[mode] || 'the program pauses. Swap the bit, set only Z zero again (leave X and Y alone), press Resume.',
    file: all ? `${[activeProject()?.name || 'program', su.name].map(n => String(n).replace(/[\\/:*?"<>|]+/g, '_').trim()).join(' - ')}.${postExt(state.post.post)}` : mode === 'split' ? 'One file per tool' : `${programName().replace(/[^\w.-]+/g, '_') || 'program'}.${postExt(state.post.post)}`, seconds: entries.reduce((a, e) => a + secs(e), 0),
    warnings: [!result && block ? 'This setup has not been simulated. Simulate it in the app before you cut.' : result?.gouges || result?.fixtures || result?.holders || result?.shanks ? 'The simulation found conflicts. Fix them before you cut.' : '', result?.hold === 'free' ? 'This job cuts the part loose, and nothing holds it. Leave tabs, or hold down the part itself.' : result?.hold ? 'Only tabs or a thin skin hold the part during part of this job.' : '', ...(vise?.items || []).filter(x => x.kind !== 'ok').map(x => x.text)].filter(Boolean),
  };
}
// What the sheet says about recesses, holes and dangers needs the part analyzed and the job simulated. client: a simulation of its own, so the one on screen stays as it is
async function sheetReady(client) {
  if (!state.summary) await analyzePart();
  const list = visibleOps().filter(simUsable); if (jobStatus().result || !list.length) return;
  busy(`Checking ${activeSetup()?.name || 'the job'} for the setup sheet…`);
  try {
    await ensureEarlier();
    const stamp = jobStamp(visibleOps()), { report } = await client.run(simJob(list, { maxCells: 600000 }), state.part.geometry.attributes.position.array, modelVersion);
    saveReport(stamp, report);
  } catch (e) { console.warn('the setup sheet says this setup is not simulated', e); }
}
async function openSetupSheet(all) {
  if (!state.part || !state.ops.length) return toast('Make toolpaths first', 'warn');
  const client = new SimClient();
  try {
    // (the earlier cuts are drawn a moment after switching to a setup)
    const setups = all ? (await gatherSetups(async (entries, i) => { if (i) await new Promise(r => setTimeout(r, 900)); if (!entries.length) return null; await sheetReady(client); return sheetSetup(entries, i, true); })).map(g => g.more).filter(Boolean) : (await sheetReady(client), [sheetSetup(completeEntries(visibleOps()), setupIndex())]);
    if (!setups.length) return toast('Make toolpaths first', 'warn');
    printPage(setupSheetHtml({ project: activeProject()?.name || state.part.name, machine: state.machine.name || '', material: state.material, units: state.post.units, date: new Date().toLocaleDateString(), count: state.setups.length, setups }));
  } catch (e) { toast(`No setup sheet: ${e.message}`, 'err'); } finally { client.cancel(); client.worker?.terminate(); busy(null); }
}
// Prints from a hidden frame: pop-up windows are blocked in the desktop app
function printPage(html) {
  const f = document.createElement('iframe'); f.className = 'print-frame'; f.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(f); const d = f.contentDocument; d.open(); d.write(html); d.close();
  const go = () => { f.contentWindow.focus(); f.contentWindow.print(); }, img = [...d.images].filter(i => !i.complete);
  // (the lettering loads a moment later: without waiting the first print would use another one)
  const font = Promise.race([Promise.all(['400', '600'].map(w => d.fonts.load(`${w} 13px "Sheet Plex"`))).catch(() => {}), new Promise(r => setTimeout(r, 2000))]);
  Promise.all([font, ...img.map(i => new Promise(r => { i.onload = i.onerror = r; }))]).then(go); setTimeout(() => f.remove(), 60000);
}

function showToolChecklist(entries) {
  const groups = [];
  for (const e of entries.filter(x => x.tool)) { const g = groups[groups.length - 1]; if (g && g.tool.number === e.tool.number) g.list.push(e); else groups.push({ tool: e.tool, list: [e] }); }
  const mode = state.settings.toolChange;
  const step = (g, i) => i === 0
    ? mode === 'sensor' ? (state.settings.sensor.by === 'ncsender' ? 'Home the machine, load this bit, set it as the current tool in ncSender, and only then ' : 'Home the machine, load this bit, ') + 'set X, Y and Z zero with it, start the program. It is then measured on the sensor.' : 'Load this bit, zero X, Y and Z (see the zero-point wizard), start the program.'
    : mode === 'probe' ? 'The machine stops and moves to the touch plate spot. Swap the bit, put the plate under it, press Resume — it measures Z — remove the plate, press Resume.'
      : mode === 'sensor' ? 'The machine lifts and waits. Swap the bit and press start: it is measured on the sensor. Don’t set zero again.'
      : mode === 'split' ? `Open file ${String(i + 1).padStart(2, '0')}. Swap the bit, re-zero Z only (don’t touch X/Y), start the file.`
        : mode === 'm6' ? 'The controller stops for the tool change (or swaps automatically if you have a tool changer).'
          : 'The program pauses. Swap the bit, re-zero Z only (don’t touch X/Y), press Resume.';
  const secs = g => g.list.reduce((a, e) => a + (e.op.stats?.seconds || 0), 0);
  const html = `<h2 style="margin:0 0 4px">${esc(activeProject()?.name || 'Job')} — tool changes</h2><p class="muted-p">${groups.length} tool(s), ${groups.length - 1} change(s). Total ≈ ${fmtTime(groups.reduce((a, g) => a + secs(g), 0))}</p>
    ${groups.map((g, i) => `<div class="tc-step"><div class="tc-n">${i + 1}</div><div><b>T${esc(g.tool.number)} · ${esc(toolLabel(g.tool))} ${esc(g.tool.name || '')}</b><p>${esc(step(g, i))}</p><small>${g.list.map(e => esc(e.op.name)).join(' · ')} — about ${fmtTime(secs(g))}</small></div><input type="checkbox" title="done" /></div>`).join('')}`;
  const dlg = modal({ title: 'Tool-change checklist', iconName: 'tools', narrow: true, body: `<div id="tcList">${html}</div>`, foot: `<button id="tcPrint">${icon('post', 14)}Print</button><button class="primary" id="tcOk">Done</button>` });
  dlg.querySelector('#tcOk').onclick = closeModal;
  // print from a hidden frame: pop-up windows are blocked in the desktop app
  dlg.querySelector('#tcPrint').onclick = () => {
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(f);
    const d = f.contentDocument;
    d.open(); d.write(`<html><head><title>Tool changes</title><style>body{font:14px system-ui;padding:24px}.tc-step{display:flex;gap:12px;border-bottom:1px solid #ccc;padding:10px 0}.tc-n{font-size:22px;font-weight:700;width:30px}small{color:#555}</style></head><body>${html}</body></html>`); d.close();
    f.contentWindow.focus(); f.contentWindow.print();
    setTimeout(() => f.remove(), 60000);
  };
}

// ------------------------------------------------------------------ project file save / open
$('#btnSaveProject').onclick = async () => {
  persist();
  const p = activeProject();
  const o = { format: 'datum-cam-project', version: 1, name: p.name, project: serializeProject() };
  const pf = await store.get(partKey(projects.active));
  if (pf) o.partData = await blobToB64(pf.blob);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(o)], { type: 'application/json' }));
  a.download = `${(p.name || 'project').replace(/[^\w.-]+/g, '_')}.datum.json`; a.click();
  toast(`Saved ${a.download}`, 'ok');
};
$('#btnOpenProject').onclick = () => {
  const fi = $('#fileInput'); fi.accept = '.json'; fi.value = '';
  fi.onchange = async () => {
    try {
      const o = JSON.parse(await fi.files[0].text());
      const id = uid();
      const name = cleanName(o.name || fi.files[0].name.replace(/\.datum\.json$|\.json$/i, ''), 60) || 'Project';
      // also accepts files saved by older versions (one setup per file)
      const proj = o.project || { stock: o.stock, material: o.material, ops: o.ops || [], chat: [], part: o.partFile ? { name: o.partFile.name, units: o.partFile.units, upAxis: o.partFile.upAxis, rotation: o.partFile.rotation } : null };
      const data = o.partData || o.partFile?.data;
      if (typeof data === 'string' && data.startsWith('data:') && proj.part) await store.put(partKey(id), { name: proj.part.name, blob: await (await fetch(data)).blob() });
      localStorage.setItem('datum.project.' + id, JSON.stringify(proj));
      projects.list.push({ id, name });
      await switchProject(id);
      toast(`Opened ${name}`, 'ok');
      warnRawCode(proj);
    } catch (e) { toast('Could not open project: ' + e.message, 'err'); }
  };
  fi.click();
};
const blobToB64 = b => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });

// ------------------------------------------------------------------ AI provider, model, usage
let modelLists = { claude: [], codex: [], gemini: [] };
function setProvider(p) {
  state.provider = p;
  document.querySelectorAll('#providerSwitch button').forEach(b => b.classList.toggle('on', b.dataset.p === p));
  $('#chatProvider').textContent = AI_NAMES[p] || 'Claude';
  renderModelSelect();
  refreshUsage();
  persistSoon();
}
document.querySelectorAll('#providerSwitch button').forEach(b => b.onclick = () => setProvider(b.dataset.p));

function renderModelSelect() {
  const sel = $('#modelSelect');
  const cur = state.models[state.provider] || '';
  const list = [...(modelLists[state.provider] || [{ id: '', name: 'Default' }])];
  if (cur && !list.some(m => m.id === cur)) list.push({ id: cur, name: cur });
  sel.innerHTML = list.map(m => `<option value="${esc(m.id)}" ${m.id === cur ? 'selected' : ''}>${esc(m.name)}</option>`).join('') + '<option value="__custom">Other model…</option>';
}
$('#modelSelect').onchange = async e => {
  let v = e.target.value;
  if (v === '__custom') {
    v = await promptDialog('Use a different model', `Type the exact model name for ${aiName()} (for example ${MODEL_EXAMPLES[state.provider] || 'claude-opus-5-6'}).`, state.models[state.provider] || '');
    if (v == null) { renderModelSelect(); return; }
  }
  state.models[state.provider] = v.trim();
  renderModelSelect(); persistSoon();
  toast(`${aiName()} will use ${v ? v : 'its default model'}`, 'ok');
};
function promptDialog(title, text, value = '') {
  return new Promise(resolve => {
    const dlg = modal({ title, iconName: 'edit', narrow: true, body: `<p class="muted-p">${esc(text)}</p><input id="pIn" style="width:100%" value="${esc(value)}" />`, foot: '<button id="pNo">Cancel</button><button class="primary" id="pYes">OK</button>' });
    const inp = dlg.querySelector('#pIn'); inp.focus(); inp.select();
    const ok = () => { closeModal(); resolve(inp.value); };
    dlg.querySelector('#pYes').onclick = ok;
    inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
    dlg.querySelector('#pNo').onclick = () => { closeModal(); resolve(null); };
    dlg.querySelector('#mClose').onclick = () => { closeModal(); resolve(null); };
  });
}
async function loadModels() {
  try { modelLists = await (await fetch('/api/ai/models')).json(); } catch { /* offline */ }
  renderModelSelect();
}

// Usage meters for the selected subscription (5-hour window + weekly).
let usageT = null, usageShown = null; // whose usage the bars show
const lastUsage = {}; // latest reading per AI, shown straight away when switching back
function renderUsage(u) {
  const el = $('#usage');
  if (!u || u.error) { el.innerHTML = `<span class="u-empty" title="${esc(u?.error || '')}">Usage —</span>`; return; }
  const when = t => t ? new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '?';
  const meter = (label, w) => {
    if (!w) return '';
    const p = Math.max(0, Math.min(100, w.percent));
    const cls = p >= 85 ? 'hi' : p >= 60 ? 'mid' : '';
    return `<div class="u-meter" title="${label} limit: ${p}% used — resets ${when(w.resetsAt)}"><span>${label}</span><div class="u-bar"><i class="${cls}" style="width:${p}%"></i></div><b>${p}%</b></div>`;
  };
  el.innerHTML = meter('5 h', u.session) + meter('Week', u.week);
  el.title = `${aiName()} subscription usage — click to refresh`;
}
async function refreshUsage(force = false) {
  clearTimeout(usageT);
  const p = state.provider;
  if (usageShown !== p) { usageShown = p; renderUsage(lastUsage[p]); } // never leave another AI's numbers up while this one answers
  try {
    const r = await fetch(`/api/ai/usage?provider=${p}${force ? '&refresh=1' : ''}`);
    const u = await r.json();
    if (r.ok) lastUsage[p] = u;
    if (p === state.provider) renderUsage(r.ok ? u : { error: u.error });
  } catch (e) { if (p === state.provider) renderUsage({ error: e.message }); }
  if (p !== state.provider) return; // switched meanwhile: that AI has its own timer
  clearTimeout(usageT);
  usageT = setTimeout(refreshUsage, 60 * 1000);
}
$('#usage').onclick = () => refreshUsage(true);

async function checkAI() {
  try {
    const s = await aiStatus();
    for (const [k, el] of [['claude', '#dotClaude'], ['codex', '#dotCodex'], ['gemini', '#dotGemini']]) {
      const d = $(el), v = s[k];
      d.className = 'dot ' + (v?.installed && !v.error ? 'ok' : 'bad');
      d.parentElement.title = v?.installed ? `${v.version || ''} — uses your ${AI_NAMES[k]} subscription login` : `${CLI_NAMES[k]} not found — install it and sign in`;
    }
    updateCliPrompt(s);
  } catch { /* server offline */ }
}

$('#btnSettings').onclick = () => openSettings();

// ------------------------------------------------------------------ appearance (light / dark)
const mqDark = window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const dark = state.theme === 'dark' || (state.theme !== 'light' && mqDark.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  viewer.setTheme(dark);
  $('#btnTheme').innerHTML = icon(dark ? 'moon' : 'sun');
}
mqDark.addEventListener('change', applyTheme);
$('#btnTheme').onclick = () => {
  const dark = document.documentElement.dataset.theme === 'dark';
  state.theme = dark ? 'light' : 'dark';
  applyTheme(); persistSoon();
};

// ------------------------------------------------------------------ view cube, keys, drag & drop
document.querySelectorAll('#viewcube button').forEach(b => b.onclick = () => {
  const v = b.dataset.v;
  if (v === 'fit') viewer.fit();
  else if (v === 'machine') { if (!state.view.machine) toggleView('machine'); viewer.fitMachine(); }
  else viewer.view(v);
});
document.addEventListener('keydown', e => {
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (e.key === 'Delete' && opById(state.selected)) deleteOp(state.selected);
  if (e.key === 'Escape') { stopPick(); closeMenus(); }
  if (e.key === 'f') viewer.fit();
  if (e.key === ' ' && sim) { e.preventDefault(); $('#simPlay').click(); }
});
const vw = $('.viewport-wrap');
vw.addEventListener('dragover', e => e.preventDefault());
vw.addEventListener('drop', e => {
  e.preventDefault(); const f = e.dataTransfer.files[0];
  if (f && (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name))) return toast('Open Machine settings to use a picture of your machine');
  if (f && (/\.datummachine$/i.test(f.name) || (wizard && isWizardFile(f.name)))) return openMachineWizard(f);
  if (wizard) return toast('Finish or close Add my machine first', 'warn');
  if (f) loadPartFile(f);
});

// =================================================================== feature pack
// Settings, zero wizard, stock thickness, flip jobs, nesting, 2D import + inlays, cut log,
// tool backups, simulation report, resume-from-here, shortcuts, export/import of all projects.

// ------------------------------------------------------------------ small helpers
function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
// Save several files at once: into a new folder where the user says (asked once), or as one ZIP where that isn't possible.
// Returns where they went, or null if the user cancelled.
async function saveFileSet(files, name) {
  const base = slug(name, 40) || 'program';
  if (window.showDirectoryPicker) {
    try {
      const root = await window.showDirectoryPicker({ id: 'gcode', mode: 'readwrite' });
      let folder = `${base}_G-code`; // always a new one, so files of an older version of the job are never mixed in
      for (let n = 2; ; n++) {
        try { await root.getDirectoryHandle(folder); } catch (e) { if (e.name === 'NotFoundError') break; if (e.name !== 'TypeMismatchError') throw e; }
        folder = `${base}_G-code_${n}`;
      }
      const dir = await root.getDirectoryHandle(folder, { create: true });
      for (const f of files) { const w = await (await dir.getFileHandle(f.name, { create: true })).createWritable(); await w.write(f.code); await w.close(); }
      return `“${root.name ? root.name + '\\' : ''}${folder}”`;
    } catch (e) {
      if (e.name === 'AbortError') return null;
      console.warn('saving to a folder failed, using a ZIP', e);
    }
  }
  const { zipSync, strToU8 } = await import('three/addons/libs/fflate.module.js');
  downloadBlob(new Blob([zipSync(Object.fromEntries(files.map(f => [f.name, strToU8(f.code)])))], { type: 'application/zip' }), `${base}_G-code.zip`);
  return `${base}_G-code.zip`;
}
function parseTime(s) {
  const p = String(s).trim().split(':').map(Number);
  if (p.some(isNaN)) return null;
  return p.reduce((a, v) => a * 60 + v, 0);
}
// Binary STL from a BufferGeometry (used to store generated parts like nests and 2D imports)
function geometryToSTL(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const p = g.attributes.position.array, n = p.length / 9;
  const buf = new ArrayBuffer(84 + n * 50), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  let o = 84;
  for (let t = 0; t < n; t++) {
    o += 12;
    for (let k = 0; k < 9; k++) { dv.setFloat32(o, p[t * 9 + k], true); o += 4; }
    o += 2;
  }
  return new Blob([buf], { type: 'model/stl' });
}
// Make a new project tab from a geometry (+ optional operations and stock settings).
async function createProjectFromGeometry(name, geometry, { ops = [], stock = null, material = null, fixtures = [] } = {}) {
  const id = uid();
  await store.put(partKey(id), { name: `${name}.stl`, blob: geometryToSTL(geometry) });
  localStorage.setItem('datum.project.' + id, JSON.stringify({
    stock: stock || DEFAULT_STOCK(), material: material || state.material, chat: [], fixtures,
    ops: ops.map(o => ({ id: uid(), visible: true, reason: '', ...o })),
    part: { name: `${name}.stl`, units: 'mm', upAxis: 'Z', rotation: [0, 0, 0] },
  }));
  projects.list.push({ id, name });
  await switchProject(id);
  return id;
}
function opInit(type, toolId, params = {}, name) {
  const tool = toolById(toolId);
  return { type, name: name || OPS[type].name, toolId, params: { ...opDefaults(type), ...params }, feeds: feedsFor(type, tool), coolantOwn: false };
}
function ensureTool(spec) {
  const found = state.tools.find(t => t.type === spec.type && Math.abs(t.diameter - spec.diameter) < 1e-3 && (spec.angle == null || t.angle === spec.angle));
  if (found) return found;
  const nt = { flutes: 2, fluteLength: spec.diameter * 2, shankDiameter: Math.min(spec.diameter, 6.35), material: 'carbide', ...spec, id: 'T' + uid(), number: Math.max(0, ...state.tools.map(t => t.number || 0)) + 1 };
  state.tools.push(nt); persistSoon();
  return nt;
}

// ------------------------------------------------------------------ ncSender integration
const ncCfg = () => state.settings.ncsender;
async function ncCall(path, { params = {}, body = null, host = true } = {}) {
  const c = ncCfg();
  try {
    let r;
    if (body) r = await fetch(`/api/ncsender/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ host: c.host, port: c.port, ...body }) });
    else r = await fetch(`/api/ncsender/${path}?${new URLSearchParams({ ...(host ? { host: c.host, port: c.port } : {}), ...params })}`);
    return await r.json();
  } catch { return { ok: false, error: 'Datum CAM could not reach ncSender. Check that it is running and the address is right.' }; }
}
const ncDescribe = r => {
  if (!r.ok) return { cls: 'bad', dot: 'bad', text: r.error || 'Could not reach ncSender.' };
  const st = r.status || {};
  if (st.connected) return { cls: 'ok', dot: 'ok', text: `Connected — machine is ${st.status || 'ready'}` };
  return { cls: 'warn', dot: 'warn', text: 'ncSender is running, but it is not connected to your machine.' };
};
let ncTimer = null;
async function ncPoll() {
  clearTimeout(ncTimer);
  const c = ncCfg(), pill = $('#ncPill');
  pill.classList.toggle('hidden', !c.enabled);
  if (!c.enabled) return;
  const d = ncDescribe(await ncCall('status'));
  if (!ncCfg().enabled) return;
  $('#dotNc').className = 'dot ' + d.dot;
  pill.title = `ncSender (${c.host}:${c.port}): ${d.text} — click for settings`;
  ncTimer = setTimeout(ncPoll, 10000);
}
$('#ncPill').onclick = () => openSettings('ncSender');

// Send one finished program to ncSender (loads it only; never starts it).
async function ncSendFile(f) {
  const r = await ncCall('load', { body: { content: f.code, filename: f.name } });
  if (r.ok && r.warning) await confirmDialog('Loaded in ncSender, but read this first', r.warning, 'I understand');
  else if (r.ok) toast('Loaded in ncSender — not started. Check it there and press Start when ready.', 'ok');
  else toast('Could not send to ncSender: ' + (r.error || 'unknown problem'), 'err');
  return !!r.ok;
}
function ncSendPicker(files, back) {
  const dlg = modal({
    title: 'Send to ncSender', iconName: 'machine', narrow: true,
    body: `<p class="muted-p">Each tool has its own file. ncSender holds one program at a time, so send them one at a time, in this order.</p>${files.map((f, i) => `<div class="plan-op"><div style="flex:1">${i + 1}. ${esc(f.name)}<small>${f.code.split('\n').length.toLocaleString()} lines</small></div><button data-send="${i}">Send</button></div>`).join('')}`,
    foot: '<button id="nsBack">Back</button><button class="primary" id="nsDone">Done</button>',
  });
  dlg.querySelectorAll('[data-send]').forEach(b => b.onclick = async () => {
    b.disabled = true; b.innerHTML = '<span class="spinner"></span>Sending…';
    const ok = await ncSendFile(files[+b.dataset.send]);
    b.disabled = false; b.textContent = ok ? 'Sent ✓ (send again)' : 'Try again';
  });
  dlg.querySelector('#nsBack').onclick = back;
  dlg.querySelector('#nsDone').onclick = closeModal;
}

// Read settings from the controller and let the user pick which ones to take.
async function ncGetMachineSettings(back) {
  busy('Reading settings from your machine through ncSender');
  let r;
  try { r = await ncCall('firmware', { params: { refresh: 1 } }); } finally { busy(null); }
  if (!r.ok) return toast('Could not read the machine: ' + (r.error || 'ncSender did not answer'), 'err');
  let fw, proposed, diff;
  try {
    fw = nc.parseFirmware(r.firmware);
    proposed = nc.mapToMachine(fw, state.machine);
    diff = nc.diffMachine(state.machine, proposed);
  } catch (e) { return toast('ncSender sent settings Datum CAM could not understand: ' + e.message, 'err'); }
  const info = proposed.info || {};
  const fmt = (v, u) => v == null ? '—' : `${v}${u ? ' ' + u : ''}`;
  const lines = [
    fw.board ? `Controller board: ${fw.board}${fw.version ? ' (' + fw.version + ')' : ''}` : '',
    info.homing != null ? `Homing is ${info.homing ? 'on' : 'off'} on the machine.` : '',
    info.inchReports != null ? `The machine reports positions in ${info.inchReports ? 'inches' : 'millimetres'}.` : '',
    info.toolChangeText ? `Tool changes ($341=${info.toolChange}): ${info.toolChangeText}` : '',
  ].filter(Boolean);
  // kept for the G-code check; the gap at the top of Z has to clear the limit switch
  state.settings.controller = { toolChange: info.toolChange, homing: info.homing };
  if (info.pulloff >= 0) state.settings.topGap = Math.max(Number(state.settings.topGap) || 0, info.pulloff + 1);
  if (info.homing != null) state.settings.homed = !!(info.homing & 1);
  persistSoon();
  const dlg = modal({
    title: 'Settings from your machine', iconName: 'machine',
    body: `${lines.map(l => `<p class="muted-p" style="margin:2px 0">${esc(l)}</p>`).join('')}
      ${diff.length ? `<table class="grid nc-diff" style="margin-top:8px"><tr><th></th><th>Setting</th><th>Now in Datum CAM</th><th>From machine</th></tr>${diff.map((d, i) => `<tr><td><input type="checkbox" data-nck="${i}" checked /></td><td>${esc(d.label)}</td><td>${esc(fmt(d.from, d.unit))}</td><td><b>${esc(fmt(d.to, d.unit))}</b></td></tr>`).join('')}</table>`
        : '<p class="ok-txt" style="margin-top:10px">Your settings already match the machine.</p>'}`,
    foot: `<button id="ncCancel">${diff.length ? 'Cancel' : 'Back'}</button>${diff.length ? '<button class="primary" id="ncApply">Apply selected</button>' : ''}`,
  });
  dlg.querySelector('#ncCancel').onclick = back;
  dlg.querySelector('#mClose').onclick = back;
  const ap = dlg.querySelector('#ncApply');
  if (ap) ap.onclick = () => {
    const keys = [...dlg.querySelectorAll('[data-nck]')].filter(c => c.checked).map(c => diff[+c.dataset.nck].key);
    if (!keys.length) return toast('Tick at least one setting to apply', 'warn');
    const before = state.machine.limits.controller;
    state.machine = nc.applyMachine(state.machine, proposed, keys);
    if (useCadModel()) { // keep the CAD machine's own travel in step, growing or shrinking it at the end that has room
      const c = state.machine.cad;
      for (const [i, a] of ['x', 'y', 'z'].entries()) if (keys.includes('envelope.max.' + i)) setTravel(c, a, proposed.envelopeMax[i]);
      if (keys.some(k => k.startsWith('envelope.'))) state.machine.envelope = machineNumbers(c).envelope;
    }
    const c = state.machine.limits?.controller;
    if (c && c !== before) state.post.post = c;
    for (const op of state.ops) if (op.moves) op.status = 'pending';
    persistSoon(); refreshScene(); renderTree(); renderProps(); updateTotals();
    toast('Machine settings updated from your controller.', 'ok');
    back();
  };
}

// Compare ncSender's tool table with Datum CAM's tool library (read-only).
async function ncCompareTools(out) {
  out.innerHTML = '<span class="spinner"></span> Asking ncSender for its tool list…';
  const r = await ncCall('tools');
  if (!r.ok) { out.innerHTML = `<div class="nc-msg bad-txt">${esc(r.error || 'Could not reach ncSender.')}</div>`; return; }
  const raw = r.tools;
  const list = (Array.isArray(raw) ? raw : Array.isArray(raw?.tools) ? raw.tools : []).filter(t => t && typeof t === 'object');
  if (!list.length) { out.innerHTML = '<div class="nc-msg warn-txt">ncSender didn’t return a tool list.</div>'; return; }
  const rows = list.map(t => {
    const num = t.number ?? t.id ?? t.toolNumber, dia = Number(t.diameter ?? t.dia);
    const mine = state.tools.find(x => Number(x.number) === Number(num));
    const hasDia = Number.isFinite(dia) && dia > 0;
    const amber = !mine || (hasDia && Math.abs(mine.diameter - dia) > 0.01);
    return `<tr class="${amber ? 'amber' : ''}"><td>T${esc(num ?? '?')}</td><td>${esc(t.name || '')}</td><td>${hasDia ? dia + ' mm' : '—'}</td><td>${mine ? esc(mine.diameter + ' mm') : 'Not in Datum CAM'}</td></tr>`;
  }).join('');
  out.innerHTML = `<table class="grid nc-diff"><tr><th>Tool</th><th>Name in ncSender</th><th>ncSender diameter</th><th>Datum CAM diameter</th></tr>${rows}</table><p class="muted-p">Highlighted rows differ or are missing. This is just a check — nothing is changed.</p>`;
}

// ------------------------------------------------------------------ settings page
// Everything learned, in its own window. back: where Back goes
function openLearned(back) {
  const dlg = modal({
    title: 'Learned from you', iconName: 'ai', narrow: true,
    body: `${state.settings.learnOn === false ? '<div class="warn-line">Learning is switched off in Settings, so this list is not used.</div>' : ''}<div id="learnList"></div>
      <p class="muted-p">Kept on this computer. When the AI makes a plan, it gets this list along with your part. What you ask for in a job always comes first, and your machine’s limits always hold.</p>`,
    foot: `<button id="learnBack">Back</button><span style="flex:1"></span><button id="learnClear">Forget everything</button><button class="primary" id="learnDone">Done</button>`,
  });
  const clear = dlg.querySelector('#learnClear'); let sure = false;
  const draw = () => {
    const list = learn.learned(state.learn, opNames()), box = dlg.querySelector('#learnList');
    box.innerHTML = list.length ? `<table class="grid learned"><tr><th>Where from</th><th>What</th><th>Times</th><th></th></tr>${list.map(x => `<tr><td>${esc(x.kind)}</td><td>${esc(x.text)}</td><td>${x.n}</td><td><button class="ghost" data-forget="${esc(x.id)}" title="Forget this">${icon('trash', 15)}</button></td></tr>`).join('')}</table>` : '<p class="muted-p">Nothing yet.</p>';
    box.querySelectorAll('[data-forget]').forEach(b => b.onclick = () => { learn.forget(state.learn, b.dataset.forget); persist(); draw(); });
    clear.classList.toggle('hidden', !list.length); clear.textContent = sure ? 'Click again to forget everything' : 'Forget everything'; clear.classList.toggle('danger', sure);
  };
  clear.onclick = () => { if (sure) { state.learn = learn.freshLearn(); persist(); } sure = !sure; draw(); };
  dlg.querySelector('#learnBack').onclick = back; dlg.querySelector('#learnDone').onclick = closeModal;
  draw();
}
function openSettings(section) {
  const s = state.settings, m = state.machine, p = state.post;
  const opt = (v, cur, label = v) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
  const log = Object.entries(state.cutLog);
  const backups = JSON.parse(localStorage.getItem('datum.toolBackups') || '[]');
  const est = totalTime();
  const dlg = modal({
    title: 'Settings', iconName: 'gear',
    body: `<div class="settings">
      <nav class="set-nav">${['General', 'Machine & run time', 'ncSender', 'Feeds & speeds', 'G-code & tool changes', 'Tools & data', 'Keyboard'].map(x => `<a data-sec="${x}">${x}</a>`).join('')}</nav>
      <div class="set-body">
      <section id="sec-General"><h5>GENERAL</h5><div class="fields">
        <label>Appearance</label><select data-s="theme">${opt('auto', state.theme, 'Follow Windows')}${opt('light', state.theme, 'Light')}${opt('dark', state.theme, 'Dark')}</select>
        <label>AI provider</label><select data-s="provider">${opt('claude', state.provider, 'Claude')}${opt('codex', state.provider, 'ChatGPT')}${opt('gemini', state.provider, 'Gemini')}</select>
        <label>AI fixes failed operations automatically</label><input type="checkbox" data-s="autoFix" ${s.autoFix !== false ? 'checked' : ''} />
        <label>Check every AI plan<small>Simulates it and lets the AI fix problems, with up to two extra AI requests. A fix is only kept if it is better</small></label><input type="checkbox" data-s="autoCheck" ${s.autoCheck !== false ? 'checked' : ''} />
        <label>Slow down in heavy cuts<small>Estimates how far the cutter bends, and lowers the feed only where it is too much</small></label><input type="checkbox" data-s="loadGuard" ${s.loadGuard !== false ? 'checked' : ''} />
        <label>Show the result after generating<small>The finished stock and any problems, as soon as the toolpaths are ready</small></label><input type="checkbox" data-s="autoResult" ${s.autoResult !== false ? 'checked' : ''} />
        <label>Learn how I like things<small>From what you change in plans, what you write in the notes box, and which plan you pick</small></label><input type="checkbox" data-s="learnOn" ${s.learnOn !== false ? 'checked' : ''} />
        <label>Learned from you<small>See it, or delete what is wrong</small></label><button id="openLearned">${learnCount() ? `Show ${learnCount()}` : 'Nothing yet'}</button>
        <label>Deburr / chamfer edges<small>Let the AI add chamfer passes (off: only when you ask)</small></label><input type="checkbox" data-s="deburr" ${s.deburr ? 'checked' : ''} />
        <label>Skip cuts in the air<small>Removes passes that never touch material (uses the stock left by earlier operations)</small></label><input type="checkbox" data-s="trimAir" ${s.trimAir !== false ? 'checked' : ''} />
        <label>Clamp clearance<small>Extra distance kept from clamps and keep-out zones</small></label><div class="unit"><input data-s="fixtureClearance" value="${esc(s.fixtureClearance)}" /><span>mm</span></div>
      </div><p class="muted-p">🔒 Everything — projects, parts, tools — is stored on this computer and works offline. The internet is used only for the AI features, through your own Claude / ChatGPT / Gemini login, and to check GitHub for updates.</p></section>

      <section id="sec-Machine & run time"><h5>MACHINE &amp; RUN TIME</h5><div class="fields">
        <label>Machine</label><button id="setMachine">${icon('machine', 14)}${esc(m.name)}…</button>
        <label>Machine stiffness<small>Scales automatic depths of cut and feeds</small></label><select data-m="rigidity">${Object.entries(RIGIDITY).map(([k, v]) => opt(k, m.rigidity, v.name)).join('')}</select>
        <label>Acceleration X<small>GRBL $120</small></label><div class="unit"><input data-acc="x" value="${esc(m.accel.x)}" /><span>mm/s²</span></div>
        <label>Acceleration Y<small>GRBL $121</small></label><div class="unit"><input data-acc="y" value="${esc(m.accel.y)}" /><span>mm/s²</span></div>
        <label>Acceleration Z<small>GRBL $122</small></label><div class="unit"><input data-acc="z" value="${esc(m.accel.z)}" /><span>mm/s²</span></div>
        <label>Junction deviation<small>GRBL $11</small></label><div class="unit"><input data-m="junction" value="${esc(m.junction)}" /><span>mm</span></div>
      </div>
      <div class="box"><h4>CALIBRATE RUN TIMES FROM A REAL JOB</h4>
        <p class="muted-p">This project is estimated at <b>${fmtTime(est.seconds)}</b>${m.timeFactor && m.timeFactor !== 1 ? ` (calibration ×${m.timeFactor.toFixed(2)})` : ''}. If you ran it, type how long it really took:</p>
        <div style="display:flex;gap:6px"><input id="realTime" placeholder="mm:ss" style="width:110px" /><button id="calib">Calibrate</button><button id="calibReset">Reset</button></div></div></section>

      <section id="sec-ncSender"><h5>NCSENDER</h5><div class="fields">
        <label>Connect to ncSender<small>Lets you send programs straight to your machine</small></label><input type="checkbox" id="ncOn" ${s.ncsender.enabled ? 'checked' : ''} />
        <label>Find ncSender</label><button id="ncFind">Find ncSender</button>
        <label>Address of the computer<small>Use localhost if ncSender runs on this computer</small></label><input id="ncHost" value="${esc(s.ncsender.host)}" />
        <label>Port</label><input id="ncPort" value="${esc(s.ncsender.port)}" style="width:100px" />
      </div><div id="ncFound" class="nc-found"></div>
      <div class="btn-row" style="margin-top:8px"><button id="ncTest">Test connection</button><button id="ncGet">Get settings from machine</button><button id="ncTools">Compare tool table</button></div>
      <div id="ncOut" class="nc-msg"></div>
      <p class="muted-p">ncSender must be running. If it’s on another computer, both must be on the same network.</p></section>

      <section id="sec-Feeds & speeds"><h5>FEEDS &amp; SPEEDS</h5><div class="fields">
        <label>Smart operation order<small>Rough everything first, then finish</small></label><input type="checkbox" data-s="smartOrder" ${s.smartOrder !== false ? 'checked' : ''} />
        <label>Safe first cut<small>Gentler feeds and depths — use for a new material, machine or bit</small></label><input type="checkbox" data-s="safeMode" ${s.safeMode ? 'checked' : ''} />
      </div>
      <h5>WHAT YOU TOLD ME ABOUT REAL CUTS</h5>
      ${log.length ? `<table class="grid"><tr><th>Bit / material</th><th>Feed</th><th>Speed</th><th>Ratings</th><th></th></tr>${log.map(([k, v]) => `<tr><td>${esc(k.replace(/\|/g, ' · '))}</td><td>×${v.feed.toFixed(2)}</td><td>×${v.rpm.toFixed(2)}</td><td>${v.n}</td><td><button class="ghost" data-dellog="${esc(k)}">${icon('trash', 13)}</button></td></tr>`).join('')}</table>` : '<p class="muted-p">Nothing yet. After a job, open an operation and click <b>Rate this cut</b>.</p>'}</section>

      <section id="sec-G-code & tool changes"><h5>G-CODE</h5><div class="fields">
        <label>Post processor</label><select data-p="post">${Object.entries(POSTS).map(([k, v]) => opt(k, p.post, v.name)).join('')}</select>
        <label>Units</label><select data-p="units">${opt('mm', p.units)}${opt('inch', p.units)}</select>
        <label>Spindle spin-up wait</label><div class="unit"><input data-p="spindleDelay" value="${esc(p.spindleDelay ?? 5)}" /><span>s</span></div>
        <label>My machine homes<small>It has limit switches and you home it</small></label><input type="checkbox" data-s="homed" ${s.homed !== false ? 'checked' : ''} />
        <label>Gap at the top of Z<small>“All the way up” stops this far below the top, off the limit switch</small></label><div class="unit"><input data-s="topGap" value="${esc(s.topGap ?? 3)}" /><span>mm</span></div>
      </div>
      <p class="muted-p"><button id="openPause">Pause, stop and restart: how it works</button></p>
      <h5>TOOL CHANGES</h5><div class="fields">
        <label>How tool changes work</label><select data-s="toolChange">${opt('pause', s.toolChange, 'Pause and wait (re-zero Z yourself)')}${opt('probe', s.toolChange, 'Pause, then probe Z with a touch plate')}${opt('split', s.toolChange, 'One file per tool')}${opt('m6', s.toolChange, 'Send M6 (automatic / controller-managed)')}${opt('sensor', s.toolChange, 'Tool length sensor: set zero once')}</select>
        <label>Sensor is measured by</label><select data-sensor="by">${opt('grblhal', s.sensor.by, 'grblHAL itself (not with ncSender)')}${opt('ncsender', s.sensor.by, 'ncSender (Manual Tool Changer plugin)')}</select>
        <label>Check the height first<small>Comes down slowly and stops above the part once, before the first cut</small></label><input type="checkbox" data-sensor="check" ${s.sensor.check !== false ? 'checked' : ''} />
        <label></label><button id="openSensor">How to set up the sensor</button>
        <label>Probe position X / Y<small>In work coordinates, where the touch plate sits</small></label><div style="display:flex;gap:4px"><input data-probe="x" value="${esc(s.probe.x)}" style="width:50%" /><input data-probe="y" value="${s.probe.y}" style="width:50%" /></div>
        <label>Touch plate thickness</label><div class="unit"><input data-probe="plate" value="${esc(s.probe.plate)}" /><span>mm</span></div>
        <label>Probe speed</label><div class="unit"><input data-probe="feed" value="${esc(s.probe.feed)}" /><span>mm/min</span></div>
        <label>Max probe travel</label><div class="unit"><input data-probe="depth" value="${esc(s.probe.depth)}" /><span>mm</span></div>
      </div><p class="muted-p">${esc(toolChangeInfo())}</p></section>

      <section id="sec-Tools & data"><h5>TOOLS</h5>
        <div class="btn-row"><button id="setTools">${icon('tools', 14)}Tool library…</button><button id="tExport">${icon('download', 14)}Export tools</button><button id="tImport">${icon('upload', 14)}Import tools</button></div>
        ${backups.length ? `<p class="muted-p" style="margin-top:8px">Automatic backups:</p>${backups.map((b, i) => `<div class="plan-op"><div style="flex:1">${new Date(b.at).toLocaleString()}<small>${b.tools.length} tools</small></div><button data-restore="${i}">Restore</button></div>`).join('')}` : ''}
        <h5>PROJECTS</h5>
        <div class="btn-row"><button id="allExport">${icon('download', 14)}Export all projects</button><button id="allImport">${icon('upload', 14)}Import projects</button></div>
        <p class="muted-p" style="margin-top:8px">One file with every project and part — use it as a backup or to move to another PC.</p></section>

      <section id="sec-Keyboard"><h5>KEYBOARD SHORTCUTS</h5>${SHORTCUTS.map(([k, d]) => `<div class="stat"><span>${esc(d)}</span><kbd>${esc(k)}</kbd></div>`).join('')}</section>
      <p class="set-version" id="setVersion">Datum CAM</p>
      </div></div>`,
    foot: '<button class="primary" id="setDone">Done</button>',
  });
  fetch('/api/version').then(r => r.json()).then(v => { const el = dlg.querySelector('#setVersion'); if (el && v.version) el.textContent = 'Datum CAM ' + v.version; }).catch(() => {});
  const save = () => { persistSoon(); updateTotals(); renderTree(); };
  dlg.querySelector('#openLearned').onclick = () => openLearned(() => openSettings());
  dlg.querySelectorAll('[data-sec]').forEach(a => a.onclick = () => dlg.querySelector(`[id="sec-${a.dataset.sec}"]`).scrollIntoView({ behavior: 'smooth' }));
  dlg.querySelectorAll('[data-s]').forEach(el => el.onchange = () => {
    const k = el.dataset.s, v = el.type === 'checkbox' ? el.checked : el.value;
    if (k === 'theme') { state.theme = v; applyTheme(); }
    else if (k === 'provider') setProvider(v);
    else s[k] = k === 'fixtureClearance' || k === 'topGap' ? Math.max(0, Number(v) || 0) : v;
    save();
  });
  dlg.querySelectorAll('[data-m]').forEach(el => el.onchange = () => { m[el.dataset.m] = el.dataset.m === 'junction' ? Number(el.value) : el.value; save(); });
  dlg.querySelectorAll('[data-acc]').forEach(el => el.onchange = () => { m.accel[el.dataset.acc] = Number(el.value) || m.accel[el.dataset.acc]; save(); });
  dlg.querySelectorAll('[data-p]').forEach(el => el.onchange = () => { p[el.dataset.p] = el.dataset.p === 'spindleDelay' ? Number(el.value) : el.value; save(); });
  dlg.querySelectorAll('[data-probe]').forEach(el => el.onchange = () => { s.probe[el.dataset.probe] = Number(el.value); save(); });
  dlg.querySelectorAll('[data-sensor]').forEach(el => el.onchange = () => { s.sensor[el.dataset.sensor] = el.type === 'checkbox' ? el.checked : el.value; save(); });
  dlg.querySelector('#openSensor').onclick = () => openSensorGuide(() => openSettings('G-code & tool changes'));
  dlg.querySelector('#openPause').onclick = () => openPauseGuide(() => openSettings('G-code & tool changes'));
  dlg.querySelectorAll('[data-dellog]').forEach(b => b.onclick = () => { delete state.cutLog[b.dataset.dellog]; save(); openSettings('Feeds & speeds'); });
  const ncApplyCfg = () => {
    const c = s.ncsender;
    c.enabled = dlg.querySelector('#ncOn').checked;
    c.host = dlg.querySelector('#ncHost').value.trim() || 'localhost';
    c.port = Number(dlg.querySelector('#ncPort').value) || 8090;
    persistSoon(); ncPoll();
  };
  ['#ncOn', '#ncHost', '#ncPort'].forEach(id => dlg.querySelector(id).onchange = ncApplyCfg);
  dlg.querySelector('#ncFind').onclick = async () => {
    const box = dlg.querySelector('#ncFound'), btn = dlg.querySelector('#ncFind');
    btn.disabled = true; box.innerHTML = '<p class="muted-p"><span class="spinner"></span> Looking for ncSender… this can take about 10 seconds.</p>';
    const r = await ncCall('discover', { host: false });
    btn.disabled = false;
    const found = r.ok ? (r.found || []) : [];
    if (!found.length) { box.innerHTML = '<p class="warn-txt">Couldn’t find ncSender on this computer or your network. Make sure it’s running, or type the address of the computer it runs on below.</p>'; return; }
    box.innerHTML = '<p class="muted-p">Found — click one to use it:</p>' + found.map((f, i) => `<button data-nf="${i}">${esc(f.label || f.host)} — ${esc(f.host)}:${esc(f.port)}</button>`).join('');
    box.querySelectorAll('[data-nf]').forEach(b => b.onclick = () => {
      const f = found[+b.dataset.nf];
      dlg.querySelector('#ncHost').value = f.host; dlg.querySelector('#ncPort').value = f.port; dlg.querySelector('#ncOn').checked = true;
      ncApplyCfg(); box.innerHTML = `<p class="ok-txt">Using ${esc(f.host)}:${esc(f.port)}.</p>`;
    });
  };
  dlg.querySelector('#ncTest').onclick = async () => {
    ncApplyCfg();
    const out = dlg.querySelector('#ncOut');
    out.innerHTML = '<span class="spinner"></span> Testing…';
    const d = ncDescribe(await ncCall('status'));
    out.innerHTML = `<span class="${d.cls}-txt">${d.cls === 'ok' ? '● ' : ''}${esc(d.text)}</span>`;
  };
  dlg.querySelector('#ncGet').onclick = () => { ncApplyCfg(); ncGetMachineSettings(() => openSettings('ncSender')); };
  dlg.querySelector('#ncTools').onclick = () => { ncApplyCfg(); ncCompareTools(dlg.querySelector('#ncOut')); };
  dlg.querySelector('#setMachine').onclick = () => { closeModal(); openMachineDialog(); };
  dlg.querySelector('#setTools').onclick = () => { closeModal(); openToolDialog(); };
  dlg.querySelector('#calib').onclick = () => {
    const real = parseTime(dlg.querySelector('#realTime').value);
    if (!real || !est.seconds) return toast('Type the real time as mm:ss (or h:mm:ss)', 'warn');
    const base = est.seconds / (m.timeFactor || 1);
    m.timeFactor = Math.min(5, Math.max(0.2, real / base));
    regenStats(); save(); toast(`Run times calibrated (×${m.timeFactor.toFixed(2)})`, 'ok'); openSettings('Machine & run time');
  };
  dlg.querySelector('#calibReset').onclick = () => { m.timeFactor = 1; regenStats(); save(); openSettings('Machine & run time'); };
  dlg.querySelector('#tExport').onclick = () => downloadBlob(new Blob([JSON.stringify({ format: 'datum-cam-tools', tools: state.tools }, null, 2)], { type: 'application/json' }), 'datum-cam-tools.json');
  dlg.querySelector('#tImport').onclick = () => pickFile('.json', async f => {
    const o = JSON.parse(await f.text());
    const raw = o.tools || o;
    if (!Array.isArray(raw)) throw new Error('Not a tool library file');
    const list = cleanTools(raw, Object.keys(TOOL_TYPES), () => 'T' + uid());
    if (!list.length) throw new Error('No usable tools in this file');
    backupTools();
    state.tools = list; persist(); toast(`Imported ${list.length} tools`, 'ok'); openSettings('Tools & data');
  });
  dlg.querySelectorAll('[data-restore]').forEach(b => b.onclick = () => { backupTools(); state.tools = structuredClone(backups[+b.dataset.restore].tools); persist(); toast('Tool library restored', 'ok'); openSettings('Tools & data'); });
  dlg.querySelector('#allExport').onclick = exportAllProjects;
  dlg.querySelector('#allImport').onclick = () => pickFile('.json', importProjectsBundle);
  dlg.querySelector('#setDone').onclick = closeModal;
  if (section) setTimeout(() => dlg.querySelector(`[id="sec-${section}"]`)?.scrollIntoView(), 30);
}
function regenStats() {
  for (const op of state.ops) if (op.status === 'ok' && op.moves) op.stats = { ...op.stats, ...estimateTime(op.moves, op.feeds, state.machine.limits.rapid, { ...dynamics(), caps: op.caps }) };
  updateTotals(); renderTree(); renderProps();
}
function pickFile(accept, fn) {
  const fi = $('#fileInput'); fi.accept = accept; fi.value = '';
  fi.onchange = async () => { if (!fi.files[0]) return; try { await fn(fi.files[0]); } catch (e) { toast(e.message, 'err'); } };
  fi.click();
}
function backupTools() {
  const b = JSON.parse(localStorage.getItem('datum.toolBackups') || '[]');
  const last = b[0];
  if (last && JSON.stringify(last.tools) === JSON.stringify(state.tools)) return;
  b.unshift({ at: Date.now(), tools: structuredClone(state.tools) });
  localStorage.setItem('datum.toolBackups', JSON.stringify(b.slice(0, 10)));
}
async function exportAllProjects() {
  persist();
  const out = { format: 'datum-cam-bundle', version: 1, global: JSON.parse(localStorage.getItem('datum.global') || '{}'), projects: [] };
  for (const p of projects.list) {
    const proj = JSON.parse(localStorage.getItem('datum.project.' + p.id) || '{}');
    const pf = await store.get(partKey(p.id));
    out.projects.push({ name: p.name, folder: projects.folders.find(f => f.id === p.folder)?.name, project: proj, partData: pf ? await blobToB64(pf.blob) : null });
  }
  downloadBlob(new Blob([JSON.stringify(out)], { type: 'application/json' }), `datum-cam-all-projects-${new Date().toISOString().slice(0, 10)}.json`);
  toast(`Exported ${out.projects.length} projects`, 'ok');
}
async function importProjectsBundle(f) {
  const o = JSON.parse(await f.text());
  if (o.format !== 'datum-cam-bundle') throw new Error('Not a Datum CAM projects file');
  let last = null;
  for (const p of o.projects) {
    const id = uid();
    if (typeof p.partData === 'string' && p.partData.startsWith('data:') && p.project?.part) await store.put(partKey(id), { name: p.project.part.name, blob: await (await fetch(p.partData)).blob() });
    localStorage.setItem('datum.project.' + id, JSON.stringify(p.project));
    const fname = cleanName(p.folder, 60); let folder = fname && projects.folders.find(f => f.name === fname);
    if (fname && !folder) projects.folders.push(folder = { id: uid(), name: fname });
    projects.list.push({ id, name: cleanName(p.name, 60) || 'Imported project', open: false, at: Date.now(), ...(folder ? { folder: folder.id } : {}) }); last = id;
  }
  if (last) await switchProject(last);
  toast(`Imported ${o.projects.length} projects`, 'ok');
  warnRawCode({ setups: o.projects.map(p => ({ ops: [...(p.project?.ops || []), ...(p.project?.setups || []).flatMap(s => s?.ops || [])] })) });
}

// ------------------------------------------------------------------ zero point wizard
const ZERO_SPOTS = {
  'top-front-left': { label: 'Top, front-left corner', at: [0, 0, 1], how: 'Jog to the front-left corner of the stock’s top face. Touch off X and Y on the left and front edges (edge finder or probe), and Z on the top surface.' },
  'top-front-right': { label: 'Top, front-right corner', at: [1, 0, 1], how: 'Touch off X on the right edge, Y on the front edge, Z on top.' },
  'top-back-left': { label: 'Top, back-left corner', at: [0, 1, 1], how: 'Touch off X on the left edge, Y on the back edge, Z on top.' },
  'top-back-right': { label: 'Top, back-right corner', at: [1, 1, 1], how: 'Touch off X on the right edge, Y on the back edge, Z on top.' },
  'top-center': { label: 'Top, centre', at: [0.5, 0.5, 1], how: 'Find the centre of the stock (probe both X edges and both Y edges, or measure), Z on the top surface.' },
  'bottom-front-left': { label: 'Bottom, front-left (spoilboard)', at: [0, 0, 0], how: 'X/Y at the front-left corner, Z zeroed on the spoilboard/table — handy when stock thickness varies.' },
  'bottom-center': { label: 'Bottom, centre', at: [0.5, 0.5, 0], how: 'X/Y at the stock centre, Z on the spoilboard/table.' },
  'part origin': { label: 'Part’s own origin', at: null, how: 'Uses the origin of the imported model (its 0,0,0). Only pick this if you know where that is on your stock.' },
};
function zeroSVG(at, on) {
  // little isometric block with the chosen corner marked
  const P = (x, y, z) => [60 + (x - y) * 48, 70 + (x + y) * 22 - z * 38];
  const pts = (a) => a.map(p => P(...p).join(',')).join(' ');
  const top = pts([[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]), front = pts([[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]), side = pts([[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]]);
  // view from the front-left: y goes "into" the screen
  const dot = at ? P(at[0], at[1], at[2]) : null;
  return `<svg viewBox="0 0 130 120" width="130" height="110"><polygon points="${front}" fill="var(--panel3)" stroke="var(--line2)"/><polygon points="${side}" fill="var(--panel2)" stroke="var(--line2)"/><polygon points="${top}" fill="var(--field)" stroke="var(--line2)"/>
    ${dot ? `<circle cx="${dot[0]}" cy="${dot[1]}" r="6" fill="${on ? 'var(--accent)' : '#ffd60a'}" stroke="#000" stroke-width="1"/>` : '<text x="65" y="115" text-anchor="middle" font-size="10" fill="var(--muted)">model origin</text>'}</svg>`;
}
const onPart = () => state.stock.wcsOn === 'part' && state.stock.wcs !== 'part origin';
const originToggle = () => `<div class="seg" role="group" aria-label="Work origin is on">${[['stock', 'Stock'], ['part', 'Part']].map(([k, t]) => `<button type="button" data-on="${k}" class="${(k === 'part') === onPart() ? 'on' : ''}" aria-pressed="${(k === 'part') === onPart()}" ${state.stock.wcs === 'part origin' ? 'disabled' : ''}>${t}</button>`).join('')}</div>`;
// Moving the origin changes the program's numbers, not the toolpaths, so nothing has to be worked out again.
function bindOriginToggle(root, after) {
  root.querySelectorAll('.seg [data-on]').forEach(b => b.onclick = () => { state.stock.wcsOn = b.dataset.on; refreshScene(); renderTree(); persistSoon(); after(); });
}
const zeroHow = () => {
  const z = ZERO_SPOTS[state.stock.wcs]; if (!z) return '';
  if (!onPart()) return z.how;
  const [x, y, top] = z.at, spot = x === 0.5 ? 'centre' : `${y ? 'back' : 'front'}-${x ? 'right' : 'left'} corner`, now = topNow();
  if (top && now !== null && stockBox().zmax - now > 0.05) return `Set X and Y to zero at the ${spot} of the part. Set Z to zero on the top of the part as it is now, after the earlier setups. That is ${posFmt(stockBox().zmax - now)} mm lower than the block’s original top, so a Z zero from an earlier setup is wrong here: set it again.`;
  return `Jog to the place on the stock where you want the ${spot} of the finished part, and set X and Y to zero there. Set Z to zero on ${top ? 'the top of the stock' : 'the spoilboard/table'}. The cutter goes round the outside of the part, so leave more than its diameter of stock (and room for clamps) on every side.`;
};
function openZeroWizard() {
  if (!state.part) return toast('Import a part first', 'warn');
  const cur = state.stock.wcs;
  const dlg = modal({
    title: 'Where will you zero the machine?', iconName: 'pick',
    body: `<p class="muted-p">Pick the spot you’ll touch off on. Datum CAM writes the G-code so that spot is X0 Y0 Z0 (G54). The yellow dot in the 3D view shows it.</p>
      <div class="zero-on"><span>Zero on the</span>${originToggle()}</div>
      <div class="zero-grid">${Object.entries(ZERO_SPOTS).map(([k, z]) => `<div class="zero-card ${k === cur ? 'on' : ''}" data-z="${k}">${zeroSVG(z.at, k === cur)}<b>${esc(z.label)}</b></div>`).join('')}</div>
      <div class="ai-card" id="zeroHow"><b>How to zero:</b> ${esc(zeroHow())}</div>`,
    foot: '<button class="primary" id="zDone">Use this zero point</button>',
  });
  bindOriginToggle(dlg, () => { closeModal(); openZeroWizard(); });
  dlg.querySelectorAll('[data-z]').forEach(c => c.onclick = () => {
    state.stock.wcs = c.dataset.z;
    refreshScene(); renderTree(); persistSoon();
    closeModal(); openZeroWizard();
  });
  dlg.querySelector('#zDone').onclick = () => { closeModal(); for (const op of state.ops) if (op.moves) op.status = 'ok'; renderProps(); toast(`Zero point: ${ZERO_SPOTS[state.stock.wcs].label}${onPart() ? ', of the part' : ''}`, 'ok'); };
}

// ------------------------------------------------------------------ stock thickness
function stockThickness() { const s = stockBox(); return s ? s.zmax - s.zmin : 0; }
function openThicknessDialog() {
  if (!state.part) return toast('Import a part first', 'warn');
  const b = state.part.bounds, partH = b.zmax - b.zmin;
  const dlg = modal({
    title: 'Real stock thickness', iconName: 'cube', narrow: true,
    body: `<p class="muted-p">Measured your board and it’s not what the design says? Type the real thickness — every operation updates, including ones that cut to the bottom of the stock.</p>
      <div class="fields"><label>Current stock thickness</label><b>${stockThickness().toFixed(2)} mm</b>
      <label>Part height</label><span>${partH.toFixed(2)} mm</span>
      <label>Measured thickness</label><div class="unit"><input id="thk" value="${stockThickness().toFixed(2)}" /><span>mm</span></div>
      <label>Extra material goes</label><select id="thkWhere"><option value="top">On top (face it off)</option><option value="bottom">Underneath (part sits higher)</option></select></div>`,
    foot: '<button id="thkNo">Cancel</button><button class="primary" id="thkOk">Update all operations</button>',
  });
  dlg.querySelector('#thkNo').onclick = closeModal;
  dlg.querySelector('#thkOk').onclick = async () => {
    const t = Number(dlg.querySelector('#thk').value);
    if (!(t > 0)) return toast('Type a thickness in mm', 'warn');
    if (t < partH - 1e-6) return toast(`The part is ${partH.toFixed(2)} mm tall — the stock can’t be thinner`, 'err');
    applyThickness(t, dlg.querySelector('#thkWhere').value);
    closeModal();
    await generateAll();
  };
}
function applyThickness(t, where = 'top') {
  const s = state.stock, partH = state.part.bounds.zmax - state.part.bounds.zmin;
  if (s.mode === 'fixed') { s.fixed[2] = t; }
  const extra = t - partH;
  if (where === 'bottom') { s.top = Math.min(Number(s.top) || 0, extra); s.bottom = extra - s.top; }
  else { s.bottom = Math.min(Number(s.bottom) || 0, extra); s.top = extra - s.bottom; }
  if (s.mode === 'fixed') s.top = Math.max(0, t - partH - (Number(s.bottom) || 0));
  setupChanged();
}

// ------------------------------------------------------------------ flip job (two-sided parts)
const TURN = { y: { deg: ['y', 180], how: 'left to right' }, x: { deg: ['x', 180], how: 'front to back' } };
const flipped = (rotation, axis) => turned(rotation, ...TURN[axis].deg);
async function openFlipJob() {
  if (!state.part) return toast('Import a part first', 'warn');
  const side1 = activeSetup(), sb = stockBox(), st = state.settings;
  let holes = []; busy('Looking at the part…');
  try { holes = (await partCheck())?.holes || []; } catch (e) { console.warn('no holes for the pins', e); } finally { busy(null); }
  const cutters = state.ops.filter(o => o.type === 'contour2d' && o.visible !== false).map(o => toolById(o.toolId)?.diameter || 0);
  const mills = state.tools.filter(t => t.type === 'flat').map(t => t.diameter), cutter = cutters.length ? Math.max(...cutters) : isWide(stockMargins(), 6) && mills.length ? (mills.includes(8) ? 8 : Math.min(...mills)) : 0;
  let axis = 'y', pins = cleanPins(st.pins || []), depth = Number(st.pinDepth) || 6, use = !!st.usePins, pick = null, found = null;
  const dlg = modal({
    title: 'Machine the other side', iconName: 'flip', narrow: true,
    body: `<p class="muted-p">Adds a setup with the part and the block turned over together. It starts from what ${esc(side1.name)} leaves.</p>
      <div class="fields">
        <label>Turn it over</label><select id="fAxis"><option value="y">Left to right</option><option value="x">Front to back</option></select>
        <label for="fPins">Line it up with pins<small>Without pins you find the edge or corner again after turning it over</small></label><input type="checkbox" id="fPins" ${use ? 'checked' : ''} style="width:18px;height:18px;justify-self:end" />
      </div>
      <div id="fPinBox"><div class="fields">
        <label class="wide">Pins you have<small>Thickness, or thickness x length: 4, 6x30, 1/4 in x 25. Remembered for next time.</small><input id="fOwn" value="${esc(pinsText(pins))}" placeholder="4, 6x30, 8x40" style="margin-top:4px" /></label>
        <label>Hole depth in the spoilboard</label><div class="unit"><input id="fDepth" value="${esc(posFmt(depth))}" /><span>mm</span></div>
      </div><div id="fCheck" aria-live="polite"></div></div>`,
    foot: '<button id="fNo">Cancel</button><button class="primary" id="fOk">Add this side</button>',
  });
  const Q = q => dlg.querySelector(q);
  const draw = () => {
    use = Q('#fPins').checked; axis = Q('#fAxis').value; Q('#fPinBox').hidden = !use; Q('#fOk').disabled = false;
    if (!use) return;
    pins = parsePins(Q('#fOwn').value); depth = Math.max(1, parseLen(Q('#fDepth').value) || 6);
    if (!pins.length) { Q('#fCheck').innerHTML = '<p class="muted-p">Type the pins you have, and each one is checked against this part.</p>'; Q('#fOk').disabled = true; return; }
    found = checkPins({ axis, stock: sb, part: state.part.bounds, pins, tools: state.tools, limits: state.machine.limits, holes, fixtures: fixtureBoxes(), depth, cutter });
    if (!found.fits[pick]) pick = found.best;
    const name = p => `${posFmt(p.dia)} mm${p.length ? ` x ${posFmt(p.length)}` : ''}`;
    Q('#fCheck').innerHTML = found.fits.map((p, k) => `<label class="pin-row ${k === pick ? 'on' : ''}"><input type="radio" name="fPick" value="${k}" ${k === pick ? 'checked' : ''} /><span><b class="ok-txt">${name(p)} fits</b><small>${esc([p.how === 'drill' ? `Drilled with T${p.tool.number}` : `Bored with T${p.tool.number}`, p.note].filter(Boolean).join('. '))}</small></span></label>`).join('')
      + found.no.map(p => `<div class="pin-row"><span><b class="bad-txt">${name(p)} doesn’t fit</b><small>${esc(p.why)}</small></span></div>`).join('')
      + (found.fits.length ? '' : '<p class="muted-p">None of your pins fits this way. Turn it over the other way, change the stock, or go without pins.</p>');
    Q('#fOk').disabled = !found.fits.length;
    dlg.querySelectorAll('[name=fPick]').forEach(r => r.onchange = () => { pick = Number(r.value); draw(); });
  };
  Q('#fAxis').onchange = Q('#fPins').onchange = Q('#fOwn').oninput = Q('#fDepth').oninput = () => { pick = null; draw(); };
  draw();
  Q('#fNo').onclick = closeModal;
  Q('#fOk').onclick = async () => {
    const pin = use ? found?.fits[pick] : null; if (use && !pin) return;
    Object.assign(st, { usePins: use, ...(use ? { pins, pinDepth: depth } : {}) }); persist(); closeModal();
    if (pin?.where === 'stock' || pin && !holesMade(pin)) {
      const op = addOp(pin.how === 'drill' ? 'drill' : 'bore', { name: `Pin holes Ø${posFmt(pin.dia)}`, toolId: pin.tool.id, noSelect: true, noGenerate: true, reason: 'Two holes for alignment pins, through the block into the spoilboard',
        params: { holeSelect: 'picked points', holeDia: pin.dia, path: pin.spots.map(p => [+p[0].toFixed(3), +p[1].toFixed(3), sb.zmax]), top: sb.zmax, bottom: +(sb.zmin - depth).toFixed(3), ...(pin.how === 'drill' ? { cycle: 'peck' } : {}) } });
      state.ops.splice(state.ops.indexOf(op), 1); state.ops.unshift(op); // first, while the block is solid
      renderTree(); await generateOp(op);
    }
    const su = addSetup({ flipped: true, rotation: flipped(state.part.rotation, axis), fixtures: [], name: `${side1.name} – side 2` });
    await switchSetup(su.id); persist();
    const steps = [`Run <b>${esc(side1.name)}</b> (${esc(side1.workOffset)}).${pin ? ` It first makes two Ø${posFmt(pin.dia)} pin holes, ${posFmt(depth)} mm into the spoilboard. Use a spoilboard you may drill into.` : ''}`,
      `Unclamp and turn the block over, <b>${TURN[axis].how}</b>.${pin ? ' Push the pins through the block into the spoilboard. <b>Don’t touch the X and Y zero.</b>' : ''}`,
      pin ? `Clamp it down. Set <b>${esc(su.workOffset)}</b> to the same X and Y zero as ${esc(side1.workOffset)}, moved if you use another zero corner, and zero Z on the new top.` : `Clamp it down. Set <b>${esc(su.workOffset)}</b>: find X, Y and Z zero again at the spot shown in the setup. Measure from an edge of the block that ${esc(side1.name)} did not cut.`,
      `<b>${esc(su.name)}</b> is open now and shows what is left. Add toolpaths and run it.`];
    modal({ title: 'The other side is ready', iconName: 'check', narrow: true, body: `<ol class="steps">${steps.map(x => `<li>${x}</li>`).join('')}</ol>`, foot: '<button class="primary" id="flClose">OK</button>' });
    $('#flClose').onclick = closeModal;
  };
  // the part's own holes are only there when an operation of this setup makes them
  function holesMade(pin) {
    return pin.spots.every(([x, y]) => state.ops.some(o => o.visible !== false && ['drill', 'bore', 'circular'].includes(o.type) && !(Number(o.params?.spotOnly) > 0) && o.moves && (() => {
      for (let k = 0; k < o.moves.length; k += 4) if (o.moves[k] !== 0 && o.moves[k] !== 4 && o.moves[k + 3] < sb.zmin + 0.5 && Math.hypot(o.moves[k + 1] - x, o.moves[k + 2] - y) < pin.dia / 2) return true; return false; })()));
  }
}

// ------------------------------------------------------------------ nesting (sheet goods)
function openNesting() {
  if (!state.part) return toast('Import a part first', 'warn');
  const pb = state.part.bounds, w = pb.xmax - pb.xmin, l = pb.ymax - pb.ymin;
  const dlg = modal({
    title: 'Nest copies on a sheet', iconName: 'cube', narrow: true,
    body: `<p class="muted-p">Packs copies of this part onto a sheet in rows (with an optional 90° turn when more fit). Makes a new project with the whole sheet as one job.</p>
      <div class="fields">
        <label>Sheet width (X)</label><div class="unit"><input id="nW" value="600" /><span>mm</span></div>
        <label>Sheet length (Y)</label><div class="unit"><input id="nL" value="400" /><span>mm</span></div>
        <label>Sheet thickness</label><div class="unit"><input id="nT" value="${(pb.zmax - pb.zmin).toFixed(1)}" /><span>mm</span></div>
        <label>Gap between parts<small>At least the bit diameter + 2 mm</small></label><div class="unit"><input id="nG" value="10" /><span>mm</span></div>
        <label>Edge margin</label><div class="unit"><input id="nM" value="10" /><span>mm</span></div>
        <label>How many</label><input id="nN" placeholder="blank = fill the sheet" />
        <label>Allow 90° rotation</label><input type="checkbox" id="nR" checked />
      </div><div id="nInfo" class="box"></div>`,
    foot: '<button id="nNo">Cancel</button><button class="primary" id="nOk">Create nested sheet</button>',
  });
  const calc = () => {
    const W = +dlg.querySelector('#nW').value, L = +dlg.querySelector('#nL').value, G = +dlg.querySelector('#nG').value, M = +dlg.querySelector('#nM').value;
    const fit = (pw, pl) => ({ nx: Math.max(0, Math.floor((W - 2 * M + G) / (pw + G))), ny: Math.max(0, Math.floor((L - 2 * M + G) / (pl + G))) });
    const a = fit(w, l), b = dlg.querySelector('#nR').checked ? fit(l, w) : { nx: 0, ny: 0 };
    const rot = b.nx * b.ny > a.nx * a.ny;
    const g = rot ? b : a;
    const want = Number(dlg.querySelector('#nN').value) || g.nx * g.ny;
    const n = Math.min(want, g.nx * g.ny);
    dlg.querySelector('#nInfo').innerHTML = g.nx * g.ny ? `Fits <b>${g.nx * g.ny}</b> parts (${g.nx} × ${g.ny}${rot ? ', turned 90°' : ''}). Placing <b>${n}</b>.${want > g.nx * g.ny ? ' <span class="warn-txt">Not all requested copies fit.</span>' : ''}` : '<span class="bad-txt">The part doesn’t fit on this sheet.</span>';
    return { ...g, rot, n, W, L, G, M };
  };
  dlg.querySelectorAll('input').forEach(i => i.oninput = calc);
  calc();
  dlg.querySelector('#nNo').onclick = closeModal;
  dlg.querySelector('#nOk').onclick = async () => {
    const c = calc();
    if (!c.n) return;
    const T = +dlg.querySelector('#nT').value;
    const base = state.part.geometry.clone();
    if (c.rot) { base.rotateZ(Math.PI / 2); base.computeBoundingBox(); base.translate(-base.boundingBox.min.x, -base.boundingBox.min.y, 0); }
    base.computeBoundingBox();
    const bw = base.boundingBox.max.x, bl = base.boundingBox.max.y;
    const parts = [];
    for (let k = 0; k < c.n; k++) {
      const i = k % c.nx, j = Math.floor(k / c.nx);
      const g = base.clone(); g.translate(c.M + i * (bw + c.G), c.M + j * (bl + c.G), 0); parts.push(g);
    }
    const merged = mergeGeometries(parts.map(g => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position') n.deleteAttribute(k); return n; }));
    // a tiny marker triangle at the sheet's far corner keeps the full sheet size when the part is re-normalised
    const name = `${activeProject().name} – nested ×${c.n}`;
    closeModal();
    await createProjectFromGeometry(name, merged, {
      stock: { mode: 'fixed', side: 0, top: 0, bottom: Math.max(0, T - (state.part.bounds.zmax - state.part.bounds.zmin)), fixed: [c.W, c.L, T], wcs: 'top-front-left' },
      material: state.material,
    });
    toast(`Nested ${c.n} parts on a ${c.W} × ${c.L} mm sheet`, 'ok');
  };
}

// ------------------------------------------------------------------ 2D drawing import (SVG / DXF) with check-up
function parseDXF(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
  let units = null;
  for (let i = 0; i < pairs.length - 2; i++) if (pairs[i][0] === 9 && pairs[i][1] === '$INSUNITS') { units = { 1: 'inch', 4: 'mm', 5: 'cm', 6: 'm' }[parseInt(pairs[i + 1][1], 10)] || null; break; }
  const polys = [];
  const arcPts = (cx, cy, r, a0, a1) => {
    if (a1 <= a0) a1 += 360;
    const n = Math.max(8, Math.ceil((a1 - a0) / 5)), out = [];
    for (let k = 0; k <= n; k++) { const a = (a0 + (a1 - a0) * k / n) * Math.PI / 180; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
    return out;
  };
  const bulgeArc = (p, q, b) => {
    // arc between p and q with DXF bulge b (tan(θ/4))
    const th = 4 * Math.atan(b), d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (Math.abs(b) < 1e-9 || d < 1e-9) return [q];
    const r = d / (2 * Math.sin(th / 2));
    const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2, h = Math.sqrt(Math.max(0, r * r - d * d / 4)) * Math.sign(b) * (Math.abs(th) > Math.PI ? -1 : 1);
    const ux = -(q[1] - p[1]) / d, uy = (q[0] - p[0]) / d;
    const cx = mx + ux * h, cy = my + uy * h;
    const a0 = Math.atan2(p[1] - cy, p[0] - cx); let a1 = Math.atan2(q[1] - cy, q[0] - cx);
    if (b > 0 && a1 < a0) a1 += 2 * Math.PI; if (b < 0 && a1 > a0) a1 -= 2 * Math.PI;
    const n = Math.max(4, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 36))), out = [];
    for (let k = 1; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; out.push([cx + Math.abs(r) * Math.cos(a), cy + Math.abs(r) * Math.sin(a)]); }
    return out;
  };
  let i = pairs.findIndex(p => p[0] === 2 && p[1] === 'ENTITIES');
  if (i < 0) i = 0;
  while (i < pairs.length) {
    if (pairs[i][0] !== 0) { i++; continue; }
    const type = pairs[i][1]; i++;
    const ent = [];
    while (i < pairs.length && pairs[i][0] !== 0) ent.push(pairs[i++]);
    const g = c => ent.filter(e => e[0] === c).map(e => parseFloat(e[1]));
    const g1 = (c, d = 0) => { const v = g(c); return v.length ? v[0] : d; };
    if (type === 'LINE') polys.push({ pts: [[g1(10), g1(20)], [g1(11), g1(21)]], closed: false });
    else if (type === 'CIRCLE') polys.push({ pts: arcPts(g1(10), g1(20), g1(40), 0, 360).slice(0, -1), closed: true });
    else if (type === 'ARC') polys.push({ pts: arcPts(g1(10), g1(20), g1(40), g1(50), g1(51)), closed: false });
    else if (type === 'LWPOLYLINE') {
      const xs = g(10), ys = g(20), closed = (g1(70) & 1) === 1;
      // bulges follow their vertex; collect in order
      const verts = []; let cur = null;
      for (const [c, v] of ent) { if (c === 10) { cur = { x: +v, y: 0, b: 0 }; verts.push(cur); } else if (c === 20 && cur) cur.y = +v; else if (c === 42 && cur) cur.b = +v; }
      const pts = [];
      verts.forEach((v, k) => { const p = [v.x, v.y]; if (!k) pts.push(p); const nx = verts[k + 1] || (closed ? verts[0] : null); if (nx) pts.push(...bulgeArc(p, [nx.x, nx.y], v.b)); });
      if (closed && pts.length > 1) pts.pop();
      if (xs.length === ys.length && pts.length >= 2) polys.push({ pts, closed });
    } else if (type === 'POLYLINE') {
      const closed = (g1(70) & 1) === 1; const pts = [];
      while (i < pairs.length && !(pairs[i][0] === 0 && pairs[i][1] === 'SEQEND')) {
        if (pairs[i][0] === 0 && pairs[i][1] === 'VERTEX') {
          i++; let x = 0, y = 0;
          while (i < pairs.length && pairs[i][0] !== 0) { if (pairs[i][0] === 10) x = +pairs[i][1]; if (pairs[i][0] === 20) y = +pairs[i][1]; i++; }
          pts.push([x, y]);
        } else i++;
      }
      if (pts.length >= 2) polys.push({ pts, closed });
    } else if (type === 'SPLINE') {
      const xs = g(11).length ? g(11) : g(10), ys = g(21).length ? g(21) : g(20);
      const pts = xs.map((x, k) => [x, ys[k]]).filter(p => isFinite(p[1]));
      if (pts.length >= 2) polys.push({ pts, closed: (g1(70) & 1) === 1 });
    } else if (type === 'EOF') break;
  }
  return { polys, units };
}
async function parseSVG(text) {
  const { SVGLoader } = await import('three/addons/loaders/SVGLoader.js');
  const data = new SVGLoader().parse(text);
  const polys = [];
  for (const path of data.paths) for (const sp of path.subPaths) {
    const pts = sp.getPoints(24).map(v => [v.x, -v.y]); // SVG y goes down
    if (pts.length < 2) continue;
    const closed = sp.autoClose || Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-6;
    if (closed && pts.length > 2) pts.pop();
    polys.push({ pts, closed });
  }
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  const wAttr = doc.getAttribute('width') || '', vb = (doc.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  let units = null, scale = null;
  const m = /^([\d.]+)\s*(mm|cm|in|pt|px)?$/.exec(wAttr.trim());
  if (m && vb.length === 4 && vb[2] > 0) {
    const w = parseFloat(m[1]), u = m[2] || 'px';
    const mm = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, px: 25.4 / 96 }[u] * w;
    scale = mm / vb[2]; units = u === 'px' ? null : 'mm-from-svg';
  }
  return { polys, units, svgScale: scale };
}
// join open pieces whose ends touch (within tol) into longer chains; close chains that meet themselves
function joinPolys(polys, tol) {
  const closed = polys.filter(p => p.closed).map(p => ({ pts: p.pts, closed: true }));
  let open = polys.filter(p => !p.closed).map(p => p.pts.slice());
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let changed = true;
  while (changed) {
    changed = false;
    for (let a = 0; a < open.length && !changed; a++) for (let b = 0; b < open.length && !changed; b++) {
      if (a === b) continue;
      const A = open[a], B = open[b];
      let joined = null;
      if (d(A[A.length - 1], B[0]) <= tol) joined = [...A, ...B.slice(1)];
      else if (d(A[A.length - 1], B[B.length - 1]) <= tol) joined = [...A, ...B.slice(0, -1).reverse()];
      else if (d(A[0], B[0]) <= tol) joined = [...A.slice().reverse(), ...B.slice(1)];
      if (joined) { open = open.filter((_, k) => k !== a && k !== b); open.push(joined); changed = true; }
    }
  }
  const stillOpen = [];
  for (const p of open) {
    if (p.length > 2 && d(p[0], p[p.length - 1]) <= tol) closed.push({ pts: p.slice(0, -1), closed: true });
    else stillOpen.push({ pts: p, closed: false });
  }
  return { closed, open: stillOpen };
}
function polyArea(pts) { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; }
function pointInPoly(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1] + 1e-12) + a[0]) inside = !inside;
  }
  return inside;
}
// closed loops → THREE.Shapes with holes (even nesting depth = solid, odd = hole)
function loopsToShapes(loops) {
  const L = loops.map(p => ({ pts: p.pts, area: Math.abs(polyArea(p.pts)) })).sort((a, b) => b.area - a.area);
  for (const l of L) {
    l.parent = null; l.depth = 0;
    for (const o of L) if (o !== l && o.area > l.area && pointInPoly(l.pts[0], o.pts)) { if (!l.parent || o.area < l.parent.area) l.parent = o; }
  }
  for (const l of L) { let d = 0, p = l.parent; while (p) { d++; p = p.parent; } l.depth = d; }
  const shapes = [];
  for (const l of L.filter(x => x.depth % 2 === 0)) {
    const pts = polyArea(l.pts) < 0 ? l.pts.slice().reverse() : l.pts;
    const sh = new THREE.Shape(pts.map(p => new THREE.Vector2(p[0], p[1])));
    for (const h of L.filter(x => x.parent === l)) {
      const hp = polyArea(h.pts) > 0 ? h.pts.slice().reverse() : h.pts;
      sh.holes.push(new THREE.Path(hp.map(p => new THREE.Vector2(p[0], p[1]))));
    }
    shapes.push(sh);
  }
  return shapes;
}
function extrude(shapes, z0, h) {
  const g = new THREE.ExtrudeGeometry(shapes, { depth: h, bevelEnabled: false, curveSegments: 24 });
  g.translate(0, 0, z0);
  return g;
}
// Build a part from 2D shapes. mode: 'cutout' | 'pockets' | 'raised'
function buildFrom2D(loops, { mode, thickness, depth, margin, mirror }) {
  let pts = loops.map(l => ({ pts: l.pts.map(p => [mirror ? -p[0] : p[0], p[1]]) }));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of pts) for (const p of l.pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  const off = mode === 'cutout' ? 0 : margin;
  pts = pts.map(l => ({ pts: l.pts.map(p => [p[0] - x0 + off, p[1] - y0 + off]) }));
  const W = x1 - x0 + 2 * off, Lh = y1 - y0 + 2 * off;
  const shapes = loopsToShapes(pts);
  const parts = [];
  if (mode === 'cutout') parts.push(extrude(shapes, 0, thickness));
  else if (mode === 'pockets') {
    parts.push(extrude([new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(W, 0), new THREE.Vector2(W, Lh), new THREE.Vector2(0, Lh)])], 0, thickness - depth));
    const board = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(W, 0), new THREE.Vector2(W, Lh), new THREE.Vector2(0, Lh)]);
    for (const s of shapes) board.holes.push(new THREE.Path(s.getPoints().slice().reverse()));
    parts.push(extrude([board], thickness - depth, depth));
    // islands inside letters (e.g. the middle of an "O") stay at full height
    for (const s of shapes) for (const h of s.holes) parts.push(extrude([new THREE.Shape(h.getPoints())], thickness - depth, depth));
  } else {
    parts.push(extrude([new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(W, 0), new THREE.Vector2(W, Lh), new THREE.Vector2(0, Lh)])], 0, thickness - depth));
    parts.push(extrude(shapes, thickness - depth, depth));
  }
  return mergeGeometries(parts.map(g => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position') n.deleteAttribute(k); return n; }));
}
async function readDrawing(file) {
  const text = await file.text();
  const ext = file.name.split('.').pop().toLowerCase();
  return ext === 'svg' ? parseSVG(text) : parseDXF(text);
}
function drawPreview(canvas, closed, open) {
  const ctx = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const all = [...closed, ...open].flatMap(l => l.pts);
  if (!all.length) return;
  const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const s = Math.min((W - 20) / Math.max(1e-9, x1 - x0), (H - 20) / Math.max(1e-9, y1 - y0));
  const T = p => [10 + (p[0] - x0) * s, H - 10 - (p[1] - y0) * s];
  const css = getComputedStyle(document.documentElement);
  const line = (l, color, close) => { ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.beginPath(); l.pts.forEach((p, i) => { const q = T(p); i ? ctx.lineTo(...q) : ctx.moveTo(...q); }); if (close) ctx.closePath(); ctx.stroke(); };
  closed.forEach(l => line(l, css.getPropertyValue('--accent').trim() || '#4aa3d8', true));
  open.forEach(l => { line(l, '#ff453a', false); const a = T(l.pts[0]), b = T(l.pts[l.pts.length - 1]); ctx.fillStyle = '#ff453a'; for (const q of [a, b]) { ctx.beginPath(); ctx.arc(q[0], q[1], 3, 0, 7); ctx.fill(); } });
}
async function openImport2D(file, preset = {}) {
  const parsed = await readDrawing(file);
  const isSvg = file.name.toLowerCase().endsWith('.svg');
  let unit = parsed.svgScale ? 'svg' : parsed.units || (isSvg ? 'px96' : 'mm');
  const scaleOf = u => ({ mm: 1, cm: 10, m: 1000, inch: 25.4, px96: 25.4 / 96, px72: 25.4 / 72, svg: parsed.svgScale || 25.4 / 96 }[u]);
  const dlg = modal({
    title: `Import drawing — ${esc(file.name)}`, iconName: 'upload',
    body: `<div class="cols"><div>
        <canvas id="d2Prev" width="420" height="300" class="d2-canvas"></canvas>
        <div id="d2Info" class="box"></div></div><div>
      <div class="fields">
        <label>Units in the file<small>${parsed.units || parsed.svgScale ? 'Detected from the file' : 'Not stored in the file — check the size'}</small></label>
        <select id="d2U">${[['svg', 'From the SVG (width/viewBox)'], ['mm', 'Millimetres'], ['cm', 'Centimetres'], ['inch', 'Inches'], ['px96', 'Pixels at 96 dpi (Inkscape, Illustrator CC)'], ['px72', 'Pixels at 72 dpi (older Illustrator)'], ['m', 'Metres']].filter(([k]) => k !== 'svg' || parsed.svgScale).map(([k, n]) => `<option value="${k}" ${k === unit ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <label>Close gaps up to<small>Joins lines whose ends almost touch</small></label><div class="unit"><input id="d2Tol" value="0.2" /><span>mm</span></div>
        <label>Scale to width (optional)</label><div class="unit"><input id="d2W" placeholder="keep" /><span>mm</span></div>
        <label>Make</label><select id="d2Mode"><option value="cutout">Cut-out parts (shapes cut from a board)</option><option value="pockets">Pockets / engraving in a board</option><option value="raised">Raised shapes on a board</option></select>
        <label>Board thickness</label><div class="unit"><input id="d2T" value="${preset.thickness ?? 12}" /><span>mm</span></div>
        <label>Pocket / raise depth</label><div class="unit"><input id="d2D" value="${preset.depth ?? 3}" /><span>mm</span></div>
        <label>Board margin around design</label><div class="unit"><input id="d2M" value="${preset.margin ?? 10}" /><span>mm</span></div>
        <label>Mirror (flip left-right)</label><input type="checkbox" id="d2Mir" ${preset.mirror ? 'checked' : ''} />
      </div></div></div>`,
    foot: '<button id="d2No">Cancel</button><button class="primary" id="d2Ok">Import</button>',
  });
  if (preset.mode) dlg.querySelector('#d2Mode').value = preset.mode;
  let cur = null;
  const update = () => {
    unit = dlg.querySelector('#d2U').value;
    let s = scaleOf(unit);
    const tol = Number(dlg.querySelector('#d2Tol').value) || 0;
    const scaled = parsed.polys.map(p => ({ ...p, pts: p.pts.map(q => [q[0] * s, q[1] * s]) }));
    let { closed, open } = joinPolys(scaled, tol);
    const xs = closed.concat(open).flatMap(l => l.pts.map(p => p[0])), ys = closed.concat(open).flatMap(l => l.pts.map(p => p[1]));
    let w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    const want = Number(dlg.querySelector('#d2W').value);
    if (want > 0 && w > 0) { const k = want / w; closed = closed.map(l => ({ ...l, pts: l.pts.map(p => [p[0] * k, p[1] * k]) })); open = open.map(l => ({ ...l, pts: l.pts.map(p => [p[0] * k, p[1] * k]) })); w *= k; h *= k; }
    drawPreview(dlg.querySelector('#d2Prev'), closed, open);
    const sane = w > 0.5 && w < 3000;
    dlg.querySelector('#d2Info').innerHTML = `<div class="stat"><span>Size</span><b>${w.toFixed(1)} × ${h.toFixed(1)} mm</b></div>
      <div class="stat"><span>Closed shapes</span><span>${closed.length}</span></div>
      <div class="stat"><span>Open lines</span><span class="${open.length ? 'bad-txt' : ''}">${open.length}${open.length ? ' (shown in red — can’t be cut as shapes)' : ''}</span></div>
      ${!sane ? '<div class="warn-line">That size looks wrong — try a different unit setting.</div>' : ''}${open.length ? '<div class="warn-line">Raise “Close gaps up to” to join nearly-touching ends, or fix the drawing.</div>' : ''}`;
    cur = { closed, open };
  };
  dlg.querySelectorAll('input, select').forEach(el => el.addEventListener('input', update));
  update();
  dlg.querySelector('#d2No').onclick = closeModal;
  return new Promise(resolve => {
    dlg.querySelector('#d2Ok').onclick = async () => {
      if (!cur.closed.length) return toast('No closed shapes to import', 'warn');
      const opts = { mode: dlg.querySelector('#d2Mode').value, thickness: +dlg.querySelector('#d2T').value, depth: +dlg.querySelector('#d2D').value, margin: +dlg.querySelector('#d2M').value, mirror: dlg.querySelector('#d2Mir').checked };
      const geo = buildFrom2D(cur.closed, opts);
      closeModal();
      if (preset.returnGeometry) return resolve({ geo, opts, loops: cur.closed });
      const name = file.name.replace(/\.[^.]+$/, '');
      await loadPartFile(new File([geometryToSTL(geo)], `${name}.stl`), { units: 'mm' });
      state.stock = { ...state.stock, mode: 'offset', side: opts.mode === 'cutout' ? 6 : 0, top: 0, bottom: 0 };
      setupChanged();
      toast(`Imported ${cur.closed.length} shapes from ${file.name}`, 'ok');
      resolve(true);
    };
  });
}

// ------------------------------------------------------------------ V-carve inlay wizard
async function openInlayWizard() {
  const dlg = modal({
    title: 'Inlay wizard', iconName: 'engrave', narrow: true,
    body: `<p class="muted-p">Makes a matched pair from one drawing: the <b>pocket</b> carved into the base board, and the <b>plug</b> carved (mirrored) from a second board. Glue the plug in upside-down and plane it flush.</p>
      <div class="fields">
        <label>V-bit</label><select id="iBit">${state.tools.filter(t => ['vbit', 'chamfer'].includes(t.type)).map(t => `<option value="${esc(t.id)}">${esc(toolLabel(t))} ${esc(t.name || '')}</option>`).join('') || '<option value="">(a 60° V-bit will be added)</option>'}</select>
        <label>Pocket depth<small>Base board</small></label><div class="unit"><input id="iPd" value="5" /><span>mm</span></div>
        <label>Plug start depth</label><div class="unit"><input id="iSd" value="2.5" /><span>mm</span></div>
        <label>Plug flat depth</label><div class="unit"><input id="iFd" value="3" /><span>mm</span></div>
        <label>Base board thickness</label><div class="unit"><input id="iBt" value="19" /><span>mm</span></div>
        <label>Plug board thickness</label><div class="unit"><input id="iPt" value="10" /><span>mm</span></div>
      </div><div id="iMsg"></div>`,
    foot: '<button id="iNo">Cancel</button><button class="primary" id="iOk">Choose drawing (SVG / DXF)…</button>',
  });
  const check = () => {
    const pd = +dlg.querySelector('#iPd').value, sd = +dlg.querySelector('#iSd').value, fd = +dlg.querySelector('#iFd').value;
    const gap = pd - fd;
    const msgs = [];
    if (gap < 0.2) msgs.push('<div class="err-line">The plug’s flat depth must be at least 0.2 mm less than the pocket depth, or the plug bottoms out with no glue gap.</div>');
    else msgs.push(`<div class="stat"><span>Glue gap at the bottom</span><b>${gap.toFixed(2)} mm</b></div>`);
    if (sd + fd > (+dlg.querySelector('#iPt').value)) msgs.push('<div class="err-line">The plug board is thinner than start depth + flat depth.</div>');
    dlg.querySelector('#iMsg').innerHTML = msgs.join('');
    return gap >= 0.2;
  };
  dlg.querySelectorAll('input').forEach(i => i.oninput = check); check();
  dlg.querySelector('#iNo').onclick = closeModal;
  dlg.querySelector('#iOk').onclick = () => {
    if (!check()) return;
    const v = { bit: dlg.querySelector('#iBit').value, pd: +dlg.querySelector('#iPd').value, sd: +dlg.querySelector('#iSd').value, fd: +dlg.querySelector('#iFd').value, bt: +dlg.querySelector('#iBt').value, pt: +dlg.querySelector('#iPt').value };
    closeModal();
    pickFile('.svg,.dxf', async f => {
      const bit = toolById(v.bit) || ensureTool({ type: 'vbit', diameter: 12.7, angle: 60, name: '60° V-bit (inlay)' });
      const base = await openImport2D(f, { mode: 'pockets', thickness: v.bt, depth: v.pd, margin: 10, returnGeometry: true });
      if (!base) return;
      const name = f.name.replace(/\.[^.]+$/, '');
      const plugGeo = buildFrom2D(base.loops, { mode: 'raised', thickness: v.pt, depth: v.sd + v.fd, margin: 10, mirror: true });
      await createProjectFromGeometry(`${name} – inlay plug`, plugGeo, {
        stock: { ...DEFAULT_STOCK(), side: 0, top: 0, bottom: 0 },
        ops: [opInit('vcarve', bit.id, { region: 'around raised shapes (plug)', startDepth: v.sd, flatDepth: v.fd, margin: 4 }, 'Inlay plug V-carve')],
      });
      await createProjectFromGeometry(`${name} – inlay pocket`, base.geo, {
        stock: { ...DEFAULT_STOCK(), side: 0, top: 0, bottom: 0 },
        ops: [opInit('vcarve', bit.id, { region: 'recessed shapes', flatDepth: v.pd }, 'Inlay pocket V-carve')],
      });
      modal({ title: 'Inlay ready', iconName: 'check', narrow: true,
        body: `<ol class="steps"><li><b>${esc(name)} – inlay pocket</b>: carve the base board (V-carve to ${v.pd} mm).</li><li><b>${esc(name)} – inlay plug</b>: carve the plug board (mirrored, start ${v.sd} mm, flat ${v.fd} mm).</li><li>Glue the plug face-down into the pocket, clamp, let it dry, then cut or plane off the plug board until it’s flush.</li></ol><p class="muted-p">Glue gap: ${(v.pd - v.fd).toFixed(2)} mm. Use the same V-bit for both.</p>`,
        foot: '<button class="primary" id="mOk">OK</button>' }).querySelector('#mOk').onclick = closeModal;
    });
  };
}

// ------------------------------------------------------------------ "how did that cut go?"
function openRateCut(op) {
  const tool = toolById(op.toolId); if (!tool) return;
  const key = cutKey(tool);
  const opts = [
    ['great', '✅ Great', 'Clean cut, good sound'],
    ['chatter', '〰️ Chatter / vibration', 'Screeching or a rough, wavy finish'],
    ['burn', '🔥 Burning / melting', 'Scorch marks, melted plastic, dust instead of chips'],
    ['slow', '🐢 Too timid / slow', 'Easy cut, machine could do more'],
    ['broke', '💥 Broke the bit', 'Snapped or badly chipped'],
  ];
  const dlg = modal({
    title: `How did “${esc(op.name)}” cut?`, iconName: 'tools', narrow: true,
    body: `<p class="muted-p">${esc(toolLabel(tool))} in ${esc(state.material)}. Your answer adjusts the feeds &amp; speeds for this bit + material from now on.</p><div class="rate-grid">${opts.map(([k, t, d]) => `<button class="rate" data-r="${k}"><b>${t}</b><small>${d}</small></button>`).join('')}</div>`,
  });
  dlg.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
    const l = state.cutLog[key] || { feed: 1, rpm: 1, n: 0 };
    const adj = { great: [1, 1], chatter: [0.85, 0.9], burn: [1.15, 0.9], slow: [1.12, 1], broke: [0.7, 1] }[b.dataset.r];
    l.feed = Math.min(2, Math.max(0.3, l.feed * adj[0])); l.rpm = Math.min(1.5, Math.max(0.5, l.rpm * adj[1])); l.n++;
    state.cutLog[key] = l; persistSoon();
    closeModal();
    const same = state.ops.filter(o => { const t = toolById(o.toolId); return t && cutKey(t) === key; });
    for (const o of same) o.feeds = autoFeeds(o, toolById(o.toolId));
    renderProps();
    toast(b.dataset.r === 'great' ? 'Noted — keeping these settings' : `Adjusted feeds for ${same.length} operation(s) using this bit`, 'ok');
    if (b.dataset.r !== 'great' && same.length) for (const o of same) invalidate(o);
  });
}

// ------------------------------------------------------------------ G-code check before saving
// What to change when toolpaths leave the machine's travel.
const travelHint = tr => tr.bad.some(b => /^[XY]/.test(b)) ? 'Move the part on the bed (Setup → Position on machine).'
  : tr.bad.some(b => b.startsWith('Z+')) ? 'The stock and clamps are too tall for the Z travel.' : 'Raise the Bottom height, or put the stock on something.';
function checkGcode(code, postKey) {
  const lim = state.machine.limits, issues = [];
  const P = POSTS[postKey] || {};
  const grblish = ['grbl', 'grblHAL', 'marlin'].includes(postKey);
  const lines = code.split('\n');
  let maxF = 0, maxS = 0, longLines = 0;
  const unsupported = new Set();
  for (const raw of lines) {
    const ln = raw.replace(/\(.*?\)/g, '').replace(/;.*/, '').trim().toUpperCase();
    if (!ln) continue;
    if (ln.length > 80 && postKey === 'grbl') longLines++;
    const f = /F([\d.]+)/.exec(ln); if (f) maxF = Math.max(maxF, +f[1]);
    const s = /S([\d.]+)/.exec(ln); if (s) maxS = Math.max(maxS, +s[1]);
    if (postKey === 'grbl') { if (/\bM6\b/.test(ln) && !(state.settings.toolChange === 'sensor' && state.settings.sensor.by === 'ncsender')) unsupported.add('M6 (tool change)'); if (/\bG43\b/.test(ln)) unsupported.add('G43'); if (/\bG8[1-3]\b/.test(ln)) unsupported.add('drilling cycles G81–G83'); if (/^O\d/.test(ln)) unsupported.add('O program numbers'); if (/^%/.test(ln)) unsupported.add('% lines'); }
  }
  const inch = /\bG20\b/.test(code), k = inch ? 25.4 : 1;
  issues.push(...inspectMotion(code)); // units, G90/G91, spindle state and bad numbers, read line by line like a controller
  if (unsupported.size) issues.push(['bad', `GRBL doesn’t understand: ${[...unsupported].join(', ')}. Switch the post to grblHAL or change the tool-change mode.`]);
  if (longLines) issues.push(['warn', `${longLines} line(s) are longer than GRBL’s 80-character limit.`]);
  if (lim.maxFeedXY && maxF * k > lim.maxFeedXY * 1.001) issues.push(['bad', `Feed F${maxF} is above your machine’s max ${lim.maxFeedXY} mm/min.`]);
  if (lim.maxRPM && maxS > lim.maxRPM) issues.push(['bad', `Spindle S${maxS} is above your max ${lim.maxRPM} rpm.`]);
  const tr = travelStatus();
  if (tr?.bad.length) issues.push(['bad', `Outside the machine’s travel: ${tr.bad.join(', ')} mm, in ${tr.ops.join(', ')}. ${travelHint(tr)}`]);
  if (tr?.below) issues.push(['warn', `Cuts ${tr.below.toFixed(1)} mm below the stock: put a spoilboard under it.`]);
  if (P.toolChange === 'pause' && state.settings.toolChange === 'm6') issues.push(['warn', 'This post can’t do automatic tool changes; it will pause instead.']);
  const st = state.settings;
  if (st.toolChange === 'sensor') {
    const why = postMod.sensorProblem(postKey, st.sensor, st.homed !== false); if (why) issues.push(['bad', why]);
    const mode = st.controller?.toolChange;
    if (!why && st.sensor.by === 'grblhal' && mode != null && mode !== 3) issues.push(['bad', `Your controller is not set to measure tools ($341 is ${mode}, it has to be 3), so tools would not be measured. See the sensor guide.`]);
  }
  if (st.homed !== false && P.g53) {
    const sb = stockBox(), room = travelTop() - (Number(st.topGap) || 0) - Math.max(sb?.zmax ?? -Infinity, ...fixtureBoxes().map(f => f.ztop));
    if (room < 1) issues.push(['warn', 'There is hardly any room between the stock or clamps and the top of the Z travel. Check the first moves by hand.']);
  }
  if (!issues.length) issues.push(['ok', `Looks good for ${P.name || postKey}: units, positioning, spindle, feeds and speeds are all within your machine’s limits.`]);
  return issues;
}

// ------------------------------------------------------------------ resume from here
function resumeFromSim() {
  if (!sim?.ready) return;
  if (sim.key !== simKey(sim.only)) return toast('The toolpaths changed: wait for the new result', 'warn');
  const at = sim.jump ? sim.jump.t : sim.shown.t;
  if (at >= sim.total - 1e-6) return toast('Drag the slider to the point where the job should start again', 'warn');
  const tl = new Timeline(simList(sim.only).map(o => ({ op: o, tool: toolById(o.toolId), moves: o.moves, feeds: o.feeds, seconds: o.stats?.seconds })), state.machine.limits.rapid);
  const s = tl.seg(tl.indexAt(at));
  const e = tl.entries[s.ei];
  const sb = stockBox(), safe = programSafeZ();
  const startPt = s.a || [e.moves[s.i + 1], e.moves[s.i + 2], e.moves[s.i + 3]];
  // what is still to run, with the pauses, messages and own G-code between the operations
  const runs = new Set(tl.entries.slice(s.ei + 1).map(x => x.op)), later = state.ops.slice(state.ops.indexOf(e.op) + 1).filter(o => sim.only ? runs.has(o) : o.visible !== false); // one without a toolpath is named below, never left out
  let entries;
  try { entries = restartEntries(completeEntries([e.op, ...later]), s.i, startPt, { safeZ: safe, stockTop: sb.zmax }); } catch (err) { return toast(err.message, 'err'); }
  if (!entries.some(x => x.tool)) return toast('Nothing is left to cut after this point', 'warn');
  const tool = entries.find(x => x.tool).tool, st = state.settings, wo = activeSetup()?.workOffset || 'G54';
  const byHal = st.toolChange === 'sensor' && st.sensor.by === 'grblhal', byNc = st.toolChange === 'sensor' && !byHal;
  const skipped = state.ops.slice(0, state.ops.indexOf(e.op)).some(o => o.type === 'manual' && o.visible !== false && o.params?.manualKind === 'custom code');
  const dlg = modal({
    title: 'Resume from here', iconName: 'simulate', narrow: true,
    body: `<p class="muted-p">Writes a G-code file that starts at <b>${fmtTime(at)}</b> into the job, in <b>${esc(e.op.name)}</b> (${esc(toolLabel(e.tool))}) at X${startPt[0].toFixed(2)} Y${startPt[1].toFixed(2)} Z${startPt[2].toFixed(2)}, then carries on with the rest of the program.</p>
      ${byHal ? `<div class="fields"><label>Since it stopped</label><select id="rsStart"><option value="zero">I homed, reset or am not sure</option><option value="keep">Not homed, no zero changed</option></select></div>` : ''}
      <ol class="steps"><li>If the machine lost steps, crashed or was switched off, <b>home it first</b>. X and Y zero (${esc(wo)}) then stay as they were.</li><li id="rsTool"></li><li>The file lifts Z to the top, starts the spindle and waits for it, moves over the restart point, comes down to just above the stock, and goes slowly into the cut.</li><li>Tip: scrub the simulation back a little before the point where things went wrong.</li></ol>
      ${skipped ? '<p class="muted-p">Your own G-code from before this point is not in the restart file. Run it by hand if the job needs it.</p>' : ''}<div id="rsCheck"></div>`,
    foot: '<button id="rsNo">Cancel</button><button class="primary" id="rsOk">Save restart file</button>',
  });
  dlg.querySelector('#rsNo').onclick = closeModal;
  const start = dlg.querySelector('#rsStart'), T = `<b>T${esc(tool.number)}</b> ${esc(tool.name || '')}`;
  const zeroAgain = `Load ${T} and <b>set Z zero again with it</b>, on the same surface as before. If that surface is cut away, measure from one that is still there.`;
  const explain = () => { dlg.querySelector('#rsTool').innerHTML = byNc ? `Load ${T}, tell ncSender it is loaded, and measure it on the sensor there. Don’t set zero again.` : byHal && start.value === 'keep' ? `The machine asks for ${T} and measures it on the sensor. Don’t set zero again.` : zeroAgain; };
  explain(); if (start) start.onchange = explain;
  let warned = false;
  dlg.querySelector('#rsOk').onclick = () => {
    let code;
    try { code = postProcess(entries, { ...programOptions(), sensorStart: start?.value || 'zero' }); } catch (err) { return toast(err.message, 'err'); }
    const bad = [...zeroIssues(), ...checkGcode(code, state.post.post)].filter(i => i[0] === 'bad');
    if (bad.length && !warned) { // show the problems first; a second click saves all the same
      warned = true; dlg.querySelector('#rsCheck').innerHTML = bad.map(i => `<div class="chk-line bad">✗ ${esc(i[1])}</div>`).join(''); dlg.querySelector('#rsOk').textContent = 'Save anyway';
      return;
    }
    downloadBlob(new Blob([code], { type: 'text/plain' }), `${programName().replace(/[^\w.-]+/g, '_') || 'program'}_resume_${fmtTime(at).replace(/:/g, '-')}.nc`);
    closeModal(); toast('Restart file saved', 'ok');
  };
}

// The part itself is taped, glued or screwed down in this setup: don't warn when it is cut out of the stock
function setHeld(on) { activeSetup().held = on; persistSoon(); if (state.selected === 'setup') renderProps(); refreshReview(); simFollowEdits(); }
// ------------------------------------------------------------------ simulation report
function simProblems(rep) {
  const items = [];
  for (const [opId, g] of rep.gouges) items.push({ op: opById(opId), kind: 'bad', text: `Cuts into the part in ${g.cells} spot(s), up to ${g.depth.toFixed(2)} mm deep, near X${g.x.toFixed(1)} Y${g.y.toFixed(1)}.`, fix: `The simulation shows this operation cutting up to ${g.depth.toFixed(2)} mm into the finished part near X${g.x.toFixed(1)} Y${g.y.toFixed(1)}. Change it so it leaves the part intact.`, t: g.t });
  for (const c of rep.clamps) items.push({ op: opById(c.opId), kind: 'bad', text: `Tool hits “${c.name}” at ${fmtTime(c.t)} (X${c.x.toFixed(1)} Y${c.y.toFixed(1)} Z${c.z.toFixed(1)}).`, fix: `The tool collides with the clamp/keep-out zone "${c.name}" at X${c.x.toFixed(1)} Y${c.y.toFixed(1)}. Change the operation so it stays clear.`, t: c.t });
  for (const h of rep.holder) items.push({ op: opById(h.opId), kind: 'bad', stick: h, text: `Holder hits the ${h.clamp ? `clamp “${h.clamp}”` : 'stock'} in ${opById(h.opId)?.name || 'this operation'} at X${h.x.toFixed(1)} Y${h.y.toFixed(1)} — needs ${h.needed} mm stickout.`, fix: `The tool holder would hit the ${h.clamp ? 'clamp ' + h.clamp : 'stock'} near X${h.x.toFixed(1)} Y${h.y.toFixed(1)}; about ${h.needed} mm of tool must stick out of the holder. Use a longer tool or change the operation.`, t: h.t });
  for (const h of rep.shank || []) items.push({ op: opById(h.opId), kind: 'warn', text: `Material is deeper than the cutting length (${h.depth.toFixed(1)} mm vs ${h.flute} mm flutes) at ${fmtTime(h.t)} — the shank would rub. Use a longer bit or cut less deep.`, fix: `The bit's flutes (${h.flute} mm) are shorter than the material depth (${h.depth.toFixed(1)} mm) at ${fmtTime(h.t)}; the shank would rub. Pick a longer tool or reduce the depth.`, t: h.t });
  const L = rep.leftover;
  if (L && (L.walls.maxMm > 0.05 || L.floors.maxMm > 0.05)) {
    const parts = [];
    if (L.walls.maxMm > 0.05) parts.push(`${L.walls.maxMm.toFixed(2)} mm of material is still left on the walls`);
    if (L.floors.maxMm > 0.05) parts.push(`${L.floors.maxMm.toFixed(2)} mm is still left on the floors`);
    items.push({ op: null, kind: 'warn', title: 'Material left on the part', finish: { walls: L.walls.maxMm > 0.05, floors: L.floors.maxMm > 0.05 }, text: `${parts.join(' and ')} (amber) — add a finishing pass.` });
  }
  if (rep.hold) {
    const { state: how, later, start, opId, t } = rep.hold, o = opById(opId), more = later ? ` ${later} more operation${later > 1 ? 's cut' : ' cuts'} it after that.` : '';
    items.push({ op: null, kind: 'warn', hold: o, tabs: how === 'free' && o?.type === 'contour2d' && !o.params?.tabs, t, title: how === 'free' ? 'Nothing holds the part' : 'Only tabs hold the part',
      text: how === 'free' ? `“${o?.name || 'An operation'}” cuts the part loose. It can move, jam the cutter or fly off.${more} ${o?.type !== 'contour2d' && cutOutBefore()?.tabs === false ? `“${cutOutBefore().op.name}” in ${cutOutBefore().su.name} leaves no tabs: turn them on there before you cut it` : 'Leave tabs'}, or hold down the part itself.`
        : start ? `From the start of this setup only tabs or a thin skin hold the part, and ${later} operation${later > 1 ? 's cut' : ' cuts'} it. Tape or clamp down the part itself.`
          : `After “${o?.name || 'an operation'}” only tabs or a thin skin hold the part.${more} Tape or clamp down the part itself${later ? ', or do that operation last' : ''}.` });
  }
  const gc = clearanceIssue();
  if (gc) items.push({ op: null, kind: 'warn', text: `Part is too tall to fit under the gantry by ${gc.overBy.toFixed(1)} mm — the beam would hit the top of the stock or clamps.` });
  return items;
}
function showSimReport(rep) {
  const items = simProblems(rep);
  if (!items.length) { toast('Simulation complete — no problems found', 'ok'); return; }
  const dlg = modal({
    title: items.some(i => i.kind === 'bad') ? `Simulation found ${items.length} problem${items.length > 1 ? 's' : ''}` : `Simulation: ${items.length} thing${items.length > 1 ? 's' : ''} to check`, iconName: 'warn', narrow: true,
    body: items.map((it, i) => `<div class="plan-op"><div style="flex:1"><b class="${it.kind === 'bad' ? 'bad-txt' : 'warn-txt'}">${esc(it.title || it.op?.name || 'Operation')}</b><small>${esc(it.text)}</small></div><div style="display:flex;flex-direction:column;gap:4px"><button data-show="${i}">Show</button>${it.op ? `<button class="primary" data-fix="${i}">${icon('ai', 13)}Ask AI to fix</button>` : ''}${it.finish ? `<button class="primary" data-finish="${i}">Add finishing passes</button>` : ''}${it.hold ? `${it.tabs ? `<button class="primary" data-tabs="${i}">Add tabs</button>` : ''}<button data-held="${i}">I hold it down</button>` : ''}${it.stick ? `<button class="primary" data-stick="${i}">Set stickout to ${it.stick.needed} mm</button>` : ''}</div></div>`).join('') + '<p class="muted-p">Red spots on the simulated stock mark where it cut too deep. Small marks along sharp edges can be grid noise.</p>',
  });
  dlg.querySelectorAll('[data-show]').forEach(b => b.onclick = () => { const it = items[+b.dataset.show]; closeModal(); if (sim?.ready && it.t != null) { sim.mode = 'play'; simJump(it.t); } });
  dlg.querySelectorAll('[data-finish]').forEach(b => b.onclick = async () => { const it = items[+b.dataset.finish]; closeModal(); stopSim(); await addFinishingPasses(it.finish); });
  dlg.querySelectorAll('[data-tabs]').forEach(b => b.onclick = async () => { const o = items[+b.dataset.tabs].hold; closeModal(); stopSim(); o.params = { ...o.params, tabs: true, tabCount: tabWish().count, tabMode: 'auto (avoids clamps)', tabPoints: [], tabWidth: tabSize().width, tabHeight: tabSize().height }; persistSoon(); await generateOp(o); renderProps(); if (o.stats?.resolved?.tabs) toast(`${o.stats.resolved.tabs} tabs added to “${o.name}”`, 'ok'); showResult(); });
  dlg.querySelectorAll('[data-held]').forEach(b => b.onclick = () => { closeModal(); setHeld(true); toast('Noted for this setup. Change it under Clamps in the setup menu', 'ok'); });
  dlg.querySelectorAll('[data-stick]').forEach(b => b.onclick = () => { const it = items[+b.dataset.stick]; closeModal(); stopSim(); setStickout(it.stick.tool, it.stick.needed); });
  dlg.querySelectorAll('[data-fix]').forEach(b => b.onclick = async () => { const it = items[+b.dataset.fix]; closeModal(); stopSim(); await aiFixIssue(it.op, it.fix); });
}
// Adds zero-stock-to-leave finishing passes: a waterline (Contour) for walls and a Flat pass for floors.
async function addFinishingPasses({ walls = true, floors = true } = {}) {
  if (!state.part) return;
  const used = [...new Set(state.ops.map(o => toolById(o.toolId)).filter(Boolean))];
  const flats = used.filter(t => t.type === 'flat').sort((a, b) => a.diameter - b.diameter);
  const tool = flats[0] || [...used].sort((a, b) => a.diameter - b.diameter)[0];
  const hasZero = type => state.ops.some(o => o.type === type && Number(o.params.radialLeave || 0) <= 0.001 && Number(o.params.axialLeave || 0) <= 0.001);
  const base = { toolId: tool?.id, params: { radialLeave: 0, axialLeave: 0 }, noSelect: true, noGenerate: true };
  let added = 0;
  if (walls && !hasZero('contour') && addOp('contour', { ...base, name: 'Wall finish (waterline)', reason: 'Removes the material the simulation found left on the walls' })) added++;
  if (floors && !hasZero('flat') && addOp('flat', { ...base, name: 'Floor finish (flat)', reason: 'Removes the material the simulation found left on the floors' })) added++;
  if (!added) return toast('Finishing passes with zero stock-to-leave are already in the job', 'warn');
  if (state.settings.smartOrder !== false) { try { state.orderReasons = applySmartOrder(); } catch (e) { console.warn('smart order failed', e); } }
  renderTree(); persist();
  await generateAll();
  toast('Added finishing passes', 'ok');
}
async function aiFixIssue(op, problem) {
  const panel = new TaskPanel(`Datum CAM is fixing “${op.name}”`);
  try {
    const r = await runAI(panel, { kind: 'fix', prompt: fixPrompt({ op: { id: op.id, type: op.type, name: op.name, toolId: op.toolId, tool: toolById(op.toolId), params: op.params, feeds: op.feeds }, problem, context: chatContext() }) });
    const j = r.json; if (!j) throw new Error('AI did not return JSON');
    const { touched } = applyActions(j.actions || [], { generate: false });
    for (const t of touched) await generateOp(t, { noFix: true });
    panel.finish(j.reply || 'Updated', [['See the result', () => showResult(), true]]);
  } catch (e) { panel.close(); if (!e.cancelled) toast('Fix failed: ' + e.message, 'err'); }
}

// ------------------------------------------------------------------ keyboard shortcuts
const SHORTCUTS = [
  ['G', 'Generate all toolpaths'], ['R', 'See the finished result'], ['S', 'Simulate all'], ['P', 'Post (save G-code)'], ['A', 'AI toolpaths'],
  ['Ctrl + S', 'Save project to a file'], ['Ctrl + N', 'New project'], ['Ctrl + Tab', 'Next project'], ['Ctrl + ,', 'Settings'],
  ['↑ / ↓', 'Previous / next operation'], ['Ctrl + D', 'Duplicate operation'], ['Delete', 'Delete operation'],
  ['Ctrl + K', 'Search commands and operations'], ['Ctrl + Z / Ctrl + Y', 'Undo / redo'], ['Ctrl + Shift + J', 'Job review'],
  ['1 2 3 4', 'Top / Front / Right / Iso view'], ['F', 'Fit view'], ['Space', 'Play / pause simulation'], ['Esc', 'Close / cancel'], ['?', 'Show shortcuts'],
];
function showShortcuts() {
  modal({ title: 'Keyboard shortcuts', iconName: 'gear', narrow: true, body: SHORTCUTS.map(([k, d]) => `<div class="stat"><span>${esc(d)}</span><kbd>${esc(k)}</kbd></div>`).join('') });
}
document.addEventListener('keydown', e => {
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (!$('#modalBack').classList.contains('hidden') || document.querySelector('.aitask')) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && k === 's') { e.preventDefault(); $('#btnSaveProject').click(); }
  else if (e.ctrlKey && k === 'n') { e.preventDefault(); newProject(); }
  else if (e.ctrlKey && k === 'tab') { e.preventDefault(); const tabs = projects.list.filter(isOpen), i = tabs.findIndex(p => p.id === projects.active); switchProject(tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length].id); }
  else if (e.ctrlKey && k === ',') { e.preventDefault(); openSettings(); }
  else if (e.ctrlKey && k === 'k') { e.preventDefault(); openSearch(); }
  else if (e.ctrlKey && e.shiftKey && k === 'j') { e.preventDefault(); reviewJob(); }
  else if (e.ctrlKey && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); restoreEdit('redo'); }
  else if (e.ctrlKey && k === 'z') { e.preventDefault(); restoreEdit('undo'); }
  else if (e.ctrlKey && k === 'd') { e.preventDefault(); const op = opById(state.selected); if (op) { const c = { ...structuredClone({ ...op, moves: null, stats: null }), id: uid(), name: op.name + ' (copy)', status: 'pending' }; state.ops.splice(state.ops.indexOf(op) + 1, 0, c); select(c.id); generateOp(c); } }
  else if (e.ctrlKey || e.altKey) return;
  else if (k === 'g') generateAll();
  else if (k === 's') startSim();
  else if (k === 'r') showResult();
  else if (k === 'p') openPostDialog();
  else if (k === 'a') openPlanDialog();
  else if (k === '?') showShortcuts();
  else if (k === '1') viewer.view('top'); else if (k === '2') viewer.view('front'); else if (k === '3') viewer.view('right'); else if (k === '4') viewer.view('iso');
  else if (k === 'arrowdown' || k === 'arrowup') {
    e.preventDefault();
    const i = state.ops.findIndex(o => o.id === state.selected);
    const n = Math.max(0, Math.min(state.ops.length - 1, i + (k === 'arrowdown' ? 1 : -1)));
    if (state.ops[n]) select(state.ops[n].id);
  }
});

// ------------------------------------------------------------------ job tools: review, undo / redo, search, Strategy Lab
function visibleOps() { return state.ops.filter(o => o.visible !== false); }

// What's left before this setup is ready to post: { block: '' when ready, result: last whole-job simulation if still current }.
// Informational only; the Post dialog runs its own checks.
function jobStatus(ops = visibleOps()) {
  const last = reports.get(state.activeSetup);
  const result = last && last.stamp === jobStamp(ops) ? last : null;
  let block = '';
  if (!state.part) block = 'Import a part';
  else if (!ops.some(o => !toolless(o))) block = 'Add machining operations';
  else {
    const missing = ops.filter(o => !usableForPost(o));
    if (missing.length) block = `Generate or fix: ${missing.map(o => o.name).join(', ')}`;
    else if (travelStatus()?.bad.length) { const tr = travelStatus(); block = `Outside the machine travel: ${tr.bad.join(', ')} mm (${tr.ops.join(', ')}). ${travelHint(tr)}`; }
    else if (!result) block = last ? 'Job changed since it was last checked' : 'Not checked yet';
    else if (result.gouges || result.fixtures || result.holders || result.shanks) block = 'Conflicts found: see the result';
    else if (result.hold === 'free') block = 'Nothing holds the part: see the result';
  }
  return { block, result };
}

function refreshReview() {
  const btn = $('#reviewJob');
  if (!btn || !projects.active) return;
  const { block } = jobStatus();
  btn.dataset.ready = String(!block);
  btn.title = `${block || 'Checked: no conflicts'} · Job review (Ctrl+Shift+J)`;
  renderJobMeter(block);
  updateUndoButtons();
  simFollowEdits();
}

// Job monitor at the bottom of the Browser panel: total time, a bar per operation, the longest one, and the status.
function renderJobMeter(block) {
  const host = $('#jobMeter'); if (!host) return;
  const ops = visibleOps(), secs = o => o.stats?.seconds || 0;
  const total = ops.reduce((a, o) => a + secs(o), 0);
  if (!state.part || !ops.length) { host.innerHTML = ''; return; }
  const longest = ops.reduce((a, o) => secs(o) > secs(a) ? o : a, ops[0]);
  host.innerHTML = `<small>JOB MONITOR</small>
    <div class="meter-numbers"><strong>${fmtTime(total)}</strong><span>${toolChanges(ops)} tool change(s)</span></div>
    <div class="meter-bars">${ops.map((o, i) => `<button data-jump="${i}" title="${esc(o.name)} · ${fmtTime(secs(o))}" style="flex:${Math.max(0.01, secs(o) / Math.max(1, total))}"></button>`).join('')}</div>
    ${total ? `<button class="bottleneck" title="Select the longest operation">Longest: ${esc(longest.name)} · ${Math.round(secs(longest) / total * 100)}%</button>` : ''}
    <button id="meterOpen" class="${block ? 'pending' : 'passed'}" title="Open Job review">${esc(block || 'Checked · open Job review')}</button>`;
  host.querySelectorAll('[data-jump]').forEach(b => b.onclick = () => select(ops[+b.dataset.jump].id));
  host.querySelector('.bottleneck')?.addEventListener('click', () => select(longest.id));
  $('#meterOpen').onclick = reviewJob;
}

function reviewJob() {
  const ops = visibleOps(), { block, result: r } = jobStatus(ops);
  const secs = o => o.stats?.seconds || 0, total = ops.reduce((a, o) => a + secs(o), 0);
  const row = (name, value) => `<div class="review-row"><span>${esc(name)}</span><b>${esc(String(value))}</b></div>`;
  const f = state.summary || {}, holes = f.holes || [], pockets = f.enclosedPockets || [];
  const holeName = h => `${h.through ? 'Through' : 'Blind'} hole Ø${+(+h.diameter).toFixed(3)} mm${h.tapDrillFor ? ` · tap drill for ${h.tapDrillFor}` : ''}`, alike = Map.groupBy(holes, h => holeName(h) + '|' + h.depth);
  const thin = state.part ? detectThinWalls() : [];
  const sim = r ? row('Cutting / rapid / dwell', [r.timing.cut, r.timing.rapid, r.timing.dwell].map(fmtTime).join(' / '))
    + row('Gouges / clamp hits / holder hits / shank hits', [r.gouges, r.fixtures, r.holders, r.shanks].join(' / '))
    + row('Stock left on walls / floors', `${r.wall.toFixed(2)} / ${r.floor.toFixed(2)} mm`)
    + (r.hold ? row('Holding the part', r.hold === 'free' ? 'Cut loose: nothing holds it' : 'Only tabs or a thin skin') : '')
    + row('Simulation grid', `${r.resolution.toFixed(3)} mm`) : '';
  const dlg = modal({
    title: `Job review · ${esc(activeSetup()?.name || 'Setup')}`, iconName: 'simulate',
    body: `<section class="review">
      <div class="review-kpi"><div><small>OPERATIONS</small><strong>${ops.length}</strong></div><div><small>EST. TIME</small><strong>${fmtTime(total)}</strong></div><div><small>TOOL CHANGES</small><strong>${toolChanges(ops)}</strong></div></div>
      <h4 class="${block ? 'warn-txt' : 'ok-txt'}">${esc(block || 'Checked with no conflicts. The G-code check runs when you post.')}</h4>
      ${sim}
      <p class="muted-p">The simulation looks from the top down, so it can’t see undercuts. Always dry-run above the stock first.</p>
      <h5>TIME BY OPERATION</h5>
      ${ops.slice().sort((a, b) => secs(b) - secs(a)).map(o => row(o.name, secs(o) ? `${fmtTime(secs(o))} · ${Math.round(100 * secs(o) / Math.max(1, total))}%` : o.status)).join('') || '<p class="muted-p">No operations yet.</p>'}
      <h5>FEATURES · ${holes.length} HOLES · ${pockets.length} POCKETS</h5>
      ${[...alike.values()].map(l => `<details><summary class="review-row"><span>${esc(holeName(l[0]))}</span><b>${l.length} × ${l[0].depth} mm deep</b></summary>${l.map(h => row(`X ${+(+h.x).toFixed(3)}`, `Y ${+(+h.y).toFixed(3)}`)).join('')}</details>`).join('')}
      ${pockets.map(p => row(`Pocket ${p.area} mm²`, `floor Z ${p.floor}  depth ${p.depth}`)).join('')}
      ${thin?.length ? row('Thin walls found', thin.length) : ''}
      ${!holes.length && !pockets.length ? '<p class="muted-p">No holes or enclosed pockets found.</p>' : ''}
      </section>`,
    foot: `<button id="revUndo">Undo</button><button id="revRedo">Redo</button><button id="revRecover" title="Go back to the autosave before your last edit, even after restarting">Recover</button><button id="revAI">AI review</button><button id="revFix">Test repairs</button><button id="revOrder">Optimize</button><button id="revSim" class="primary">Simulate all</button>`,
  });
  const actions = {
    Undo: () => restoreEdit('undo'), Redo: () => restoreEdit('redo'), Recover: () => restoreEdit('recover'),
    AI: () => { toggleChat(true); sendChat('Review the current simulation findings and operation times. Explain any problems first, then compare a conservative plan with a faster one, and propose only the smallest changes that are justified. Do not change machine limits.'); },
    Fix: () => compareExisting(true), Order: () => compareExisting(), Sim: () => startSim(),
  };
  for (const [key, fn] of Object.entries(actions)) dlg.querySelector(`#rev${key}`).onclick = () => { closeModal(); fn(); };
}

// ---- undo / redo: every saved edit of a project (operations, setup, tools, machine), up to 30 steps back
function historyFor(id) {
  if (!histories.has(id)) histories.set(id, { past: [], future: [], current: null, signature: null });
  return histories.get(id);
}
function editSnapshot(data) { return JSON.stringify({ data, machine: state.machine, tools: state.tools }); }
function recordEdit(id, data) {
  const h = historyFor(id), next = editSnapshot(data);
  // changing the selection or chatting is not an edit
  const signature = editSnapshot(JSON.stringify(JSON.parse(data), (k, v) => k === 'selected' || k === 'chat' ? undefined : v));
  if (h.signature !== signature) {
    if (h.current && !restoringHistory) {
      h.past.push(h.current);
      if (h.past.length > 30) h.past.shift();
      h.future = [];
      store.put('recovery:' + id, h.current).catch(e => console.warn('recovery copy not saved', e)); // for Recover after a restart
    }
    h.signature = signature;
  }
  h.current = next;
  refreshReview();
}
function resetHistory(id) {
  histories.delete(id);
  store.del('recovery:' + id).catch(console.warn);
  updateUndoButtons();
}
function updateUndoButtons() {
  const h = histories.get(projects.active);
  if ($('#undoJob')) $('#undoJob').disabled = !h?.past.length;
  if ($('#redoJob')) $('#redoJob').disabled = !h?.future.length;
}
async function restoreEdit(direction) {
  if (planInProgress || restoringHistory || TaskPanel.current || state.ops.some(o => o.status === 'running')) return toast('Wait for the current task to finish', 'warn');
  clearTimeout(persistT); persist(); // keep any edit that was waiting to be saved
  const id = projects.active, h = historyFor(id);
  const stack = direction === 'redo' ? h.future : h.past;
  const target = direction === 'recover' ? await store.get('recovery:' + id).catch(() => null) : stack.at(-1);
  if (!target) return toast({ undo: 'Nothing to undo', redo: 'Nothing to redo', recover: 'No earlier autosave for this project' }[direction], 'warn');
  const { data, tools, machine } = JSON.parse(target);
  if (JSON.parse(data).part?.name !== state.part?.name) return toast('That autosave belongs to a different part', 'warn');
  if (JSON.stringify([tools, machine]) !== JSON.stringify([state.tools, state.machine])
    && !(await confirmDialog('Also restore tools and machine?', 'This step also changed the tool library or machine settings, which every project shares. Going back puts those back too.', 'Restore'))) return;
  if (direction === 'recover' && !(await confirmDialog('Recover the previous autosave?', 'This puts the project back to how it was before your last saved edit.', 'Recover'))) return;
  restoringHistory = true;
  try {
    if (direction === 'recover') h.future = []; else stack.pop();
    (direction === 'undo' ? h.future : h.past).push(h.current);
    localStorage.setItem('datum.project.' + id, data);
    state.tools = tools; state.machine = machine;
    buildMachineObject();
    runtime.delete(id); projects.active = null; // reload the project from the restored save
    await switchProject(id);
    toast({ undo: 'Undone', redo: 'Redone', recover: 'Recovered the previous autosave' }[direction], 'ok');
  } finally { restoringHistory = false; updateUndoButtons(); }
}

// ---- search (Ctrl+K): commands, operations in this job, and operation types to add
function openSearch() {
  const commands = [
    ['Import part', importPart], ['Machine setup', openMachineDialog], ['Add my machine', () => openMachineWizard()], ['Tool library', openToolDialog],
    ['AI toolpaths', () => openPlanDialog()], ['Instant plan without AI', () => runInstant()], ['Can I make this part?', openPartCheck], ['Plan the sides', openSides], ['Compare AI plans', () => openPlanDialog(true)],
    ['Optimize toolpaths', () => compareExisting()], ['Test AI repairs', () => compareExisting(true)],
    ['Job review', reviewJob], ['Generate all toolpaths', () => generateAll()], ['See the finished result', () => showResult()], ['Simulate all', () => startSim()],
    ['Post (save G-code)', openPostDialog], ['Print setup sheet', () => openSetupSheet(state.setups.length > 1)], ['Undo', () => restoreEdit('undo')], ['Redo', () => restoreEdit('redo')],
    ['Settings', () => openSettings()], ['Keyboard shortcuts', showShortcuts],
    ...state.ops.map(o => [`Go to operation: ${o.name}`, () => select(o.id)]),
    ...Object.entries(OPS).map(([k, d]) => [`Add operation: ${d.name}`, () => addOp(k)]),
  ];
  const d = document.createElement('dialog');
  d.className = 'job-search';
  d.innerHTML = '<input placeholder="Search commands and operations…" aria-label="Search"><div class="results"></div>';
  const input = d.querySelector('input'), list = d.querySelector('.results');
  let index = 0, matches = [];
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    matches = commands.filter(([title]) => words.every(w => title.toLowerCase().includes(w)));
    index = Math.max(0, Math.min(index, matches.length - 1));
    list.innerHTML = matches.length ? '' : '<div class="none">No matches</div>';
    matches.forEach(([title, fn], i) => {
      const b = document.createElement('button');
      b.textContent = title; if (i === index) b.className = 'current';
      b.onclick = () => { d.close(); fn(); };
      list.append(b);
    });
    list.children[index]?.scrollIntoView({ block: 'nearest' });
  };
  input.oninput = () => { index = 0; draw(); };
  input.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); list.querySelectorAll('button')[index]?.click(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); index += e.key === 'ArrowUp' ? -1 : 1; draw(); }
  };
  d.onclose = () => d.remove();
  document.body.append(d); d.showModal(); input.focus(); draw();
}

// ---- Strategy Lab: generate and simulate each candidate off screen, then let the user pick one.
// Trials run on copies of the operations and tools: nothing is saved, posted or added to undo until one is chosen.
async function compareStrategies(candidates, panel, { mode = 'replace', deburr = false, repair = false, tabs = null, quality = '' } = {}) {
  if (planInProgress || !state.part || state.ops.some(o => o.status === 'running')) {
    panel.close(); return toast('Load a part and wait for the toolpaths to finish generating', 'warn');
  }
  stopSim(); persist(); planInProgress = true;
  const capture = () => ({ ops: state.ops, tools: state.tools, selected: state.selected, lastPlan: state.lastPlan, orderReasons: state.orderReasons });
  const original = capture(), prior = reports.get(state.activeSetup), rows = [];
  const cache = new Map(), seen = new Map(), same = []; // shared toolpaths; job signature -> option name; skipped duplicates
  const check = () => { if (panel.cancelled) throw Object.assign(new Error('Comparison stopped'), { cancelled: true }); };
  const swap = data => { for (const o of state.ops) viewer.removeToolpath(o.id); Object.assign(state, data); };
  let chosen = null;
  try {
    for (const candidate of candidates) {
      check();
      const { name } = candidate;
      panel.status(name);
      try {
        const source = candidate.fix ? rows.at(-1)?.data : original; // a repair builds on the previous attempt
        if (!source) break;
        const fresh = source.ops.map(o => ({ ...serializeOp(o), status: 'pending', moves: null, warnings: [] }));
        swap({ ...source, ops: structuredClone(fresh), tools: structuredClone(source.tools) });
        let summary = candidate.summary || '', notes = '';
        if (candidate.plan) ({ summary, notes } = applyTrialPlan(candidate.plan, mode, deburr, { tabs, quality: name === 'Surface finish' && !/roughing only/i.test(quality) ? name : quality }));
        else if (candidate.order) summary = applyTrialTweak(candidate);
        else if (candidate.fix) {
          const last = rows.at(-1);
          if (!last.stats.conflicts) break; // nothing left to repair
          summary = await applyTrialRepair(last.report, panel);
          check();
        }
        const sig = JSON.stringify([state.ops.map(serializeOp), state.tools]);
        if (seen.has(sig)) { panel.status(`${name}: same toolpaths as ${seen.get(sig)}`); same.push(`${name} (same as ${seen.get(sig)})`); continue; }
        seen.set(sig, name);
        const tg = performance.now();
        await generateAll(panel, { cache }); check();
        const tsim = performance.now();
        requireComplete(visibleOps(), usableForPost);
        panel.phase(`Simulating · ${name}`, { from: 0, to: 1, expectedMs: 5000 });
        const stamp = jobStamp(visibleOps()), job = simJob(visibleOps().filter(simUsable), { maxCells: 600000 }); // a coarser grid: quicker to compare
        const { report, moves } = await simClient.run(job, state.part.geometry.attributes.position.array, modelVersion,
          { progress: f => { panel.setFraction(f); if (panel.cancelled) simClient.cancel(); } });
        check();
        if (!moves) throw new Error('No motion to simulate');
        saveReport(stamp, report);
        console.info(`[Strategy Lab] ${name}: toolpaths ${((tsim - tg) / 1000).toFixed(1)} s, simulation ${((performance.now() - tsim) / 1000).toFixed(1)} s (${moves} moves)`);
        const { result, block } = jobStatus();
        if (!result) throw new Error('The job changed during the simulation');
        const stats = metrics(state.ops, result);
        rows.push({ name, summary, notes, stats, block, data: capture(), report: result });
        panel.status(`${name} · ${fmtTime(stats.seconds)} · ${stats.conflicts} conflict(s)`, block ? 'bad' : 'ok');
        if (repair && !stats.conflicts) break;
      } catch (e) {
        check();
        rows.push({ name, error: e.message }); panel.status(`${name} · ${e.message}`, 'bad'); console.info(`[Strategy Lab] ${name}: ${e.message}`);
        if (repair) break;
      }
    }
    check();
    if (!rows.length) throw new Error('No options to compare.');
    const plans = candidates.some(c => c.plan);
    chosen = await chooseTrial(rows, esc, fmtTime, same, plans ? learn.favourite(state.learn) : null); check();
    if (plans && state.settings.learnOn !== false) learn.learnPick(state.learn, chosen?.name, !chosen);
  } finally {
    clearTimeout(persistT);
    swap(chosen?.data || original);
    const result = chosen?.report || prior;
    if (result) reports.set(state.activeSetup, result); else reports.delete(state.activeSetup);
    planInProgress = false; panel.close();
    for (const op of state.ops) if (op.moves) viewer.setToolpath(op.id, op.moves, { visible: op.visible !== false });
    status('Ready'); renderTree(); renderProps(); updateTotals(); persist();
  }
  if (chosen) markPlanned();
  if (chosen) { toast(chosen.block ? `${chosen.name} applied. Still to fix: ${chosen.block}` : `${chosen.name} applied. Check what each operation covers before posting.`, chosen.block ? 'warn' : 'ok'); reviewJob(); autoResult(); }
}
function applyTrialPlan(plan, mode, deburr, more = {}) {
  validTrial(plan, OPS, state.tools);
  if (!plan.operations.some(o => deburr || o.type !== 'chamfer2d')) throw new Error('No usable operations in this option');
  applyPlanOps(plan, mode, { deburr, ...more });
  return { summary: String(plan.summary || ''), notes: String(plan.setupNotes || '') };
}
// Local Optimize options: smart order, plus one change each (hole routes, pass angle, linking).
function applyTrialTweak({ route, rotate, link }) {
  state.orderReasons = applySmartOrder();
  let summary = state.orderReasons.join(' ') || 'The current order already matches smart ordering.';
  if (route) {
    for (const op of visibleOps()) if (OPS[op.type].params.some(p => p.key === 'shortRoute')) op.params.shortRoute = true;
    summary = 'Shorter travel between holes, keeping the first and last hole.';
  }
  if (rotate) {
    for (const op of visibleOps()) if (op.type === 'face' || op.type === 'parallel') op.params.angle = ((Number(op.params.angle) || 0) + rotate) % 180;
    summary = `Face and parallel passes turned ${rotate}°. Check the surface finish direction. ${summary}`;
  }
  if (link) {
    let count = 0;
    for (const op of visibleOps()) if (op.type !== 'face' && op.params.stayDown === 'auto') { op.params.stayDown = Number((toolById(op.toolId).diameter * 2).toFixed(3)); count++; }
    summary = `Keeps the tool down over longer links in ${count} operation(s). Clearance checks still apply.`;
  }
  return summary;
}
// One AI repair attempt: may only update the operation behind the first finding.
async function applyTrialRepair(report, panel) {
  const id = repairTarget(report), op = opById(id);
  if (!op || toolless(op)) throw new Error('No operation to repair');
  const { stamp, ...findings } = report;
  const prompt = 'A generated toolpath has simulation conflicts. Assess them and propose a conservative repair. All distances are mm. '
    + 'Return JSON {"reply":"reason","actions":[{"action":"update","id":"affected operation ID","params":{}}]}. Never change the machining scope. '
    + 'If no supported repair is available, return an empty actions array.\n'
    + JSON.stringify({ operation: serializeOp(op), tool: toolById(op.toolId), findings, fixtures: fixtureBoxes(), context: chatContext() })
    + '\nUpdate only the affected operation using an existing compatible tool. Do not remove operations or change machine limits. Return update actions only.';
  const r = await runAI(panel, { kind: 'fix', label: `Proposing a fix for ${op.name}`, prompt });
  const actions = r.json?.actions;
  validateRepair(actions, id);
  for (const a of actions) {
    if (a.toolId && !OPS[op.type].tools.includes(toolById(a.toolId)?.type)) throw new Error('The AI picked a tool that doesn’t suit this operation');
    if (a.toolId) op.toolId = a.toolId;
    if (a.params) Object.assign(op.params, cleanParams(op.type, a.params));
    if (a.feeds) { Object.assign(op.feeds, cleanFeeds(a.feeds), { coolant: op.feeds.coolant }); op.feedsAuto = false; }
  }
  return r.json.reply || `Changed ${op.name}`;
}
async function compareExisting(repair = false) {
  if (!state.part || !visibleOps().some(o => !toolless(o))) return toast('Add a machining operation first', 'warn');
  if (repair && !(await confirmDialog('Test AI repairs?', `Datum CAM simulates the job. If it finds conflicts, it sends them to ${aiName()} for up to two fix attempts, and simulates each one. You choose which version to keep.`, 'Start'))) return;
  const panel = new TaskPanel(repair ? 'Testing AI repairs' : 'Optimizing toolpaths');
  if (!repair) panel.el.querySelector('small').textContent = 'Runs on this computer · no AI request';
  const ops = visibleOps();
  const tweaks = [{ name: 'Smart order', order: true }];
  if (ops.some(o => OPS[o.type].params.some(p => p.key === 'shortRoute'))) tweaks.push({ name: 'Shorter hole travel', order: true, route: true });
  if (ops.some(o => o.type === 'face' || o.type === 'parallel')) tweaks.push(...[45, 90].map(rotate => ({ name: `Passes turned ${rotate}°`, order: true, rotate })));
  if (ops.some(o => o.type !== 'face' && o.params.stayDown === 'auto')) tweaks.push({ name: 'Longer stay-down links', order: true, link: true });
  try {
    await compareStrategies([{ name: 'Current job', summary: 'Your operations as they are now.' },
      ...(repair ? [{ name: 'Repair 1', fix: true }, { name: 'Repair 2', fix: true }] : tweaks)], panel, { repair });
  } catch (e) { panel.close(); if (!e.cancelled) toast(e.message, 'warn'); }
}

function installJobTools() {
  $('#quickFind').onclick = openSearch;
  $('#undoJob').onclick = () => restoreEdit('undo');
  $('#redoJob').onclick = () => restoreEdit('redo');
  $('#aiVariants').onclick = () => openPlanDialog(true);
  $('#optimize').onclick = () => compareExisting();
  $('#repair').onclick = () => compareExisting(true);
  $('#reviewJob').onclick = reviewJob;
  $('#quickPost').onclick = openPostDialog;
  window.addEventListener('pagehide', () => { learnFromEdits(); if (projects.active && !restoringHistory) persist(); });
  refreshReview();
}

// ------------------------------------------------------------------ boot
buildRibbon(); initProjectPanel();
applyTheme();
renderTree(); renderProps(); refreshScene();
await restore();
// older saved tool libraries: add tools added to the defaults since (new ids/numbers if the old ones are taken)
function addDefaultTools(filter) {
  for (const d of DEFAULT_TOOLS.filter(filter)) {
    const t = structuredClone(d);
    if (state.tools.some(x => x.id === t.id)) t.id = 'T' + uid();
    if (state.tools.some(x => x.number === t.number)) t.number = Math.max(0, ...state.tools.map(x => x.number || 0)) + 1;
    state.tools.push(t);
  }
  persistSoon();
}
if (!state.settings.threadMillsAdded) { // once (v2.6): small single-tooth thread mills
  state.settings.threadMillsAdded = true;
  addDefaultTools(t => t.type === 'thread' && !t.pitch && !state.tools.some(x => x.type === 'thread' && Math.abs(x.diameter - t.diameter) < 0.01));
}
applyTheme();
setProvider(state.provider);
loadModels();
initCliPrompt({ onRefresh: checkAI });
checkAI();
ncPoll();
initUpdater();
installJobTools();
