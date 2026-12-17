// Add Machine wizard: import a CAD machine, choose how its parts look, check what moves and how far, answer what's missing.
// Works on a draft; nothing is saved until "Save machine". All geometry and rules live in machinecad.js.
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import * as M from './machinecad.js';

const STEPS = ['Import', 'Parts', 'Motion', 'Bed & limits', 'Check'];
const SOURCE = { joint: 'from your Fusion joint', rails: 'measured from the rails', you: 'set by you', guess: 'placeholder' };
const ENDS = { x: ['Left', 'Right'], y: ['Front', 'Back'], z: ['Down', 'Up'] };
export const isWizardFile = name => /\.(datummachine|step|stp)$/i.test(name || '');

export async function readMachineFile(file, signal) {
  const buf = await file.arrayBuffer();
  if (/\.datummachine$/i.test(file.name)) {
    let files; try { files = unzipSync(new Uint8Array(buf)); } catch { throw new Error('This machine file is damaged or incomplete. Export it again'); }
    return M.machineFromExport(files, file.name);
  }
  return new Promise((resolve, reject) => {
    const w = new Worker('/js/cadworker.js');
    const end = (fn, v) => { w.terminate(); fn(v); };
    signal?.addEventListener('abort', () => end(reject, Object.assign(new Error('Cancelled'), { cancelled: true })));
    w.onmessage = e => e.data.error ? end(reject, new Error(e.data.error)) : end(resolve, e.data.data);
    w.onerror = e => end(reject, new Error(e.message || 'The STEP reader stopped'));
    w.postMessage({ buf, file: file.name }, [buf]);
  });
}

// ctx: what the app lends the wizard (see openMachineWizard in app.js)
export function openWizard(ctx, { file = null, current = null } = {}) {
  const { icon, esc, toast, viewer, controllers } = ctx;
  let data = null, cfg = null, rig = null, step = 0, selected = -1, log = [], busy = null, closed = false;
  let hidden = {}, limits = { ...ctx.limits }, name = ctx.name || '';
  const open = new Set(), pos = { x: 0, y: 0, z: 0 };
  const el = document.createElement('aside');
  el.className = 'panel mwiz'; el.id = 'machineWizard';
  el.innerHTML = `<div class="panel-head">${icon('machine', 16)} Add my machine<button class="ghost x" data-a="close" title="Close without saving">${icon('close')}</button></div>
    <nav class="mwiz-steps"></nav><div class="mwiz-body"></div>
    <div class="mwiz-chat hidden"><div class="mwiz-log"></div><form><textarea rows="2" placeholder="Tell the AI about your machine, e.g. “make the panels 30% and give them an on/off button”"></textarea><button class="primary" title="Send">${icon('send')}</button></form></div>
    <div class="props-actions mwiz-foot"></div>`;
  document.querySelector('.workspace').appendChild(el);
  document.body.classList.add('mwiz-open');
  const $ = s => el.querySelector(s), body = $('.mwiz-body');
  ctx.onOpen();

  // the app's own shortcuts (undo, delete, search…) wait until the wizard is closed
  const keys = e => { if (!el.contains(e.target) && !e.target.closest?.('.modal')) e.stopImmediatePropagation(); };
  window.addEventListener('keydown', keys, true);
  el.addEventListener('keydown', e => e.stopPropagation());

  const close = () => { if (closed) return; closed = true; window.removeEventListener('keydown', keys, true); busy?.abort(); document.body.classList.remove('mwiz-open'); el.remove(); rig?.dispose(); ctx.onClose(); };
  $('[data-a=close]').onclick = close;

  // ---- model
  const home = () => cfg.nose.map((v, k) => k === 2 ? v - cfg.stickout : v);
  const pose = () => { const h = home(); rig?.pose(h[0] + pos.x, h[1] + pos.y, h[2] + pos.z); };
  function redraw() {
    if (!cfg) return;
    for (const a of M.AXES) pos[a] = Math.min(cfg.range[a][1], Math.max(cfg.range[a][0], pos[a]));
    rig.refresh(cfg, hidden, selected); pose();
    const n = M.machineNumbers(cfg);
    viewer.setMachineOffset({ x: 0, y: 0, z: 0 });
    viewer.setEnvelope(n.envelope.min, n.envelope.max, true);
  }
  function load(d, c) {
    data = d; cfg = c; rig?.dispose(); rig = ctx.buildRig(d, c, hidden); selected = -1; open.clear();
    const T = M.indexTree(d); open.add(T.root);
    viewer.setMachineRig(rig); redraw(); viewer.fitMachine();
    log = [];
    const q = M.openQuestions(c).filter(x => !x.info && !x.key.startsWith('travel-'));
    say('ai', `I found ${d.meshes.length} shapes in ${d.nodes.length} parts${d.source === 'fusion' ? ` and ${d.joints.length} sliding joint(s)` : ''}.${q.length ? '\n\nI still need to know:\n' + q.map(x => '• ' + x.text).join('\n') : ''}\n• Your controller, spindle speed range and top feeds, if you haven't set them yet.\n\nAnswer here in your own words, or use the steps above.`);
  }
  async function importFile(f) {
    if (!isWizardFile(f.name)) { close(); return ctx.otherFile(f); }
    busy?.abort(); busy = new AbortController(); const mine = busy, t0 = Date.now();
    step = 0; render();
    const tick = () => { const p = body.querySelector('.mwiz-wait'); if (p) p.textContent = `Reading ${f.name}… ${Math.round((Date.now() - t0) / 1000)} s${/\.st(e?)p$/i.test(f.name) ? ' (a big STEP can take a minute; only this first time)' : ''}`; };
    const timer = setInterval(tick, 500); tick();
    try {
      const d = await readMachineFile(f, mine.signal);
      if (closed || mine !== busy) return;
      busy = null; hidden = Object.fromEntries(M.referenceParts(d).map(id => [id, true])); name = M.cleanLabel(f.name.replace(/\.[^.]+$/, '')); pos.x = pos.y = pos.z = 0;
      load(d, M.analyzeMachine(d)); step = 1;
    } catch (e) { if (mine === busy) busy = null; if (!e.cancelled && !closed) toast('Could not read the machine: ' + e.message, 'err'); console.warn(e); }
    finally { clearInterval(timer); if (!closed) render(); }
  }

  // ---- assistant
  const say = (role, text, extra = '') => { log.push({ role, text, extra }); drawLog(); };
  function drawLog() {
    const l = $('.mwiz-log');
    l.innerHTML = log.map(m => `<div class="msg ${m.role}">${esc(m.text)}${m.extra ? `<div class="acts-applied">${esc(m.extra)}</div>` : ''}</div>`).join(''); l.scrollTop = 1e9;
  }
  async function ask(text) {
    if (busy || !cfg) return;
    say('user', text); busy = new AbortController(); const mine = busy;
    const wait = { role: 'sys', text: `${ctx.aiName()} is thinking…`, extra: '' }; log.push(wait); drawLog(); render();
    const drop = () => { log = log.filter(m => m !== wait); };
    try {
      const n = M.machineNumbers(cfg);
      const j = await ctx.ask({
        message: text, signal: mine.signal, onStatus: s => { wait.text = s; if (!closed) drawLog(); },
        tree: M.treeForAI(data, cfg),
        machine: { name, kind: cfg.type, spindlePart: cfg.spindle ? M.indexTree(data).byId.get(cfg.spindle) : null, travel: n.travel, travelFrom: cfg.rangeFrom, spoilboard: cfg.spoilboard, toolStickout: cfg.stickout, bedToGantry: n.clearance, limits },
        open: M.openQuestions(cfg).map(q => q.text), history: log.filter(m => m !== wait && m.role !== 'sys').slice(-9, -1),
      });
      if (closed) return;
      drop();
      if (!j) throw new Error('the AI did not give a usable answer. Try again');
      const r = M.applyMachineActions(data, cfg, j.actions, { controllers: Object.keys(controllers) });
      Object.assign(limits, r.limits); Object.assign(hidden, r.hidden); if (r.name) name = r.name;
      redraw();
      say('ai', String(j.reply || 'Done.').slice(0, 2000), [r.done.length ? '✓ ' + r.done.join(' · ') : '', r.skipped.length ? 'Not changed: ' + r.skipped.join(', ') : ''].filter(Boolean).join('\n'));
    } catch (e) { drop(); if (!closed) say('sys', e.cancelled || e.name === 'AbortError' ? 'Stopped.' : 'That did not work: ' + e.message); }
    finally { if (mine === busy) busy = null; if (!closed) render(); }
  }
  $('.mwiz-chat form').onsubmit = e => { e.preventDefault(); if (busy) { busy.abort(); return; } const t = $('textarea'), v = t.value.trim(); if (v) { t.value = ''; ask(v); } };
  $('textarea').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('.mwiz-chat form').requestSubmit(); } };

  // ---- steps
  const partName = i => data.nodes[i].name;
  const num = v => v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v);
  function importStep() {
    const waiting = !!busy && !cfg || !!busy && step === 0;
    body.innerHTML = `<h4>Bring in your machine</h4>
      ${waiting ? `<div class="mwiz-loading"><div class="spinner"></div><p class="mwiz-wait">Reading…</p><button data-a="stop">Cancel</button></div>` : `
      <div class="drop-zone" data-a="drop">${icon('upload', 22)}<div style="margin-top:4px"><b>Drop your machine here, or click to choose it</b></div><small>Fusion export (.datummachine) or STEP</small></div>
      <div class="ai-card" style="margin-top:12px"><b>Using Fusion? Get exact travel limits</b>
        <p>A STEP file can't hold your joints. This adds a small export script to Fusion that saves your machine with its joints and limits. It only reads your design.</p>
        <button data-a="fusion">${icon('download', 15)}Add the script to Fusion</button>
        <ol class="mwiz-how hidden"><li>In Fusion, open your machine.</li><li>Go to <b>Utilities → Add-Ins → Scripts and Add-Ins</b> (Shift+S).</li><li>Pick <b>DatumCAMExport</b> and click <b>Run</b>.</li><li>Save the file, then drop it here.</li></ol></div>
      <p class="muted-p">With a plain STEP, travel is measured from your linear rails and you check it. For STL, OBJ or GLB files, drop them here too: they are shown as one solid model that doesn't move.</p>`}`;
    const z = body.querySelector('[data-a=drop]');
    if (z) {
      z.onclick = () => ctx.pickFile('.datummachine,.step,.stp,.iges,.igs,.stl,.obj,.glb,.3mf', importFile);
      z.ondragover = e => { e.preventDefault(); z.classList.add('over'); }; z.ondragleave = () => z.classList.remove('over');
      z.ondrop = e => { e.preventDefault(); e.stopPropagation(); z.classList.remove('over'); if (e.dataTransfer.files[0]) importFile(e.dataTransfer.files[0]); };
    }
    const s = body.querySelector('[data-a=stop]'); if (s) s.onclick = () => { busy?.abort(); busy = null; render(); };
    const f = body.querySelector('[data-a=fusion]');
    if (f) f.onclick = async () => {
      f.disabled = true;
      try {
        const r = await fetch('/api/fusion/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), j = await r.json();
        if (!j.ok) throw new Error(j.error);
        toast('The export script is in Fusion', 'ok'); body.querySelector('.mwiz-how')?.classList.remove('hidden');
      } catch (e) { toast('Could not add the script: ' + e.message, 'err'); } finally { f.disabled = false; }
    };
  }
  function partsStep() {
    const T = M.indexTree(data);
    body.innerHTML = `<h4>Parts</h4><p class="muted-p">This is the tree from your CAD file. Click a part to highlight it. Set how solid it looks, or tick <b>Button</b> for an on/off button in the main view.</p><div class="mwiz-tree"></div>
      <div class="btn-row"><span class="muted-p">Wrong way up?</span><button data-t="x">Tip forward / back</button><button data-t="y">Tip sideways</button><button data-t="z">Turn</button></div>`;
    const tree = body.querySelector('.mwiz-tree');
    const row = (i, d) => {
      const n = data.nodes[i], kids = T.kids[i], look = M.lookOf(data, cfg, i), own = cfg.look[n.id] || {}, shapes = T.under(i).length;
      const r = document.createElement('div'); r.className = `mwiz-row${selected === i ? ' sel' : ''}${shapes ? '' : ' none'}`; r.style.setProperty('--d', d);
      r.innerHTML = `<button class="ghost tw" ${kids.length ? '' : 'disabled'}>${kids.length ? (open.has(i) ? '▾' : '▸') : ''}</button><button class="ghost" data-a="eye" title="Show / hide">${icon(hidden[n.id] ? 'eyeOff' : 'eye', 14)}</button><span class="nm" title="${esc(n.name)}">${esc(n.name)}</span>
        ${shapes ? `<label class="op"><input type="number" min="5" max="100" step="5" value="${Math.round(look.opacity * 100)}" aria-label="Opacity of ${esc(n.name)}" />%</label><label class="bt"><input type="checkbox" ${own.button ? 'checked' : ''} />Button</label>` : '<small>no shape</small>'}`;
      r.querySelector('.tw').onclick = e => { e.stopPropagation(); open.has(i) ? open.delete(i) : open.add(i); partsStep(); };
      r.querySelector('[data-a=eye]').onclick = e => { e.stopPropagation(); hidden[n.id] = !hidden[n.id]; redraw(); partsStep(); };
      const op = r.querySelector('.op input');
      if (op) { op.onchange = () => { const v = num(op.value); if (v != null) M.applyMachineActions(data, cfg, [{ action: 'look', parts: [i], opacity: v }]); redraw(); partsStep(); }; r.querySelector('.bt input').onchange = e => { cfg.look[n.id] = { ...own, button: e.target.checked }; }; }
      r.onclick = e => { if (e.target.closest('label')) return; selected = selected === i ? -1 : i; redraw(); partsStep(); };
      tree.appendChild(r);
      if (open.has(i)) for (const k of kids) row(k, d + 1);
    };
    const top = body.scrollTop;
    row(T.root, 0); body.scrollTop = top;
    body.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { M.turnMachine(data, cfg, b.dataset.t); redraw(); viewer.fitMachine(); partsStep(); });
  }
  const choices = () => {
    const T = M.indexTree(data), out = [];
    const walk = (i, d) => { if (i !== T.root && T.under(i).length && (d <= 2 || T.kids[i].length || data.nodes[i].id === cfg.spindle)) out.push([i, d]); if (d < 4) for (const k of T.kids[i]) walk(k, d + 1); };
    walk(T.root, 0); return out;
  };
  const partSelect = (attr, sel, none) => `<select ${attr}>${none ? `<option value="-1">${none}</option>` : ''}${choices().map(([i, d]) => `<option value="${i}" ${i === sel ? 'selected' : ''}>${' '.repeat(Math.max(0, d - 1))}${esc(partName(i))}</option>`).join('')}</select>`;
  function motionStep() {
    const T = M.indexTree(data), n = M.machineNumbers(cfg);
    const movers = a => Object.keys(cfg.label).filter(k => cfg.label[k] === a).map(k => T.byId.get(k)).filter(i => i != null);
    body.innerHTML = `<h4>Motion</h4><p class="muted-p">Drag each slider. The right parts should move, and stop where your real machine stops.</p>
      <div class="fields"><label>What moves in Y</label><select data-a="type"><option value="gantry" ${cfg.type === 'gantry' ? 'selected' : ''}>The gantry</option><option value="moving-table" ${cfg.type !== 'gantry' ? 'selected' : ''}>The table</option></select>
      <label>Spindle</label>${partSelect('data-a="spindle"', cfg.spindle ? T.byId.get(cfg.spindle) : -1, 'Choose…')}</div>
      ${M.AXES.map(a => { const mv = movers(a), [b, f] = cfg.range[a]; return `<section class="mwiz-axis" data-x="${a}"><header><b>${a.toUpperCase()}</b><span>${n.travel[a]} mm</span><small class="${cfg.rangeFrom[a] === 'guess' ? 'warn-txt' : ''}">${SOURCE[cfg.rangeFrom[a]]}</small></header>
        ${partSelect('data-a="mover"', mv[0] ?? -1, 'Nothing yet')}${mv.length > 1 ? `<small>also: ${esc(mv.slice(1).map(partName).join(', '))}</small>` : ''}
        <div class="sl"><span>${ENDS[a][0]}</span><input type="range" min="${b}" max="${f}" step="any" value="${pos[a]}" aria-label="${a.toUpperCase()} position" /><span>${ENDS[a][1]}</span></div>
        <div class="rg"><label>${ENDS[a][0]} <input type="number" min="0" step="1" data-e="0" value="${Math.round(-b * 10) / 10}" /></label><label>${ENDS[a][1]} <input type="number" min="0" step="1" data-e="1" value="${Math.round(f * 10) / 10}" /></label><button data-a="flip" title="Swap the two ends if it moves the wrong way">Reverse</button></div></section>`; }).join('')}
      <p class="muted-p">The two numbers are how far it can move each way from where your CAD model was drawn.</p>`;
    body.querySelector('[data-a=type]').onchange = e => { cfg.type = e.target.value; M.measure(data, cfg); redraw(); motionStep(); };
    body.querySelector('[data-a=spindle]').onchange = e => { if (+e.target.value >= 0) { M.setSpindle(data, cfg, +e.target.value); redraw(); motionStep(); } };
    body.querySelectorAll('.mwiz-axis').forEach(s => {
      const a = s.dataset.x;
      s.querySelector('[data-a=mover]').onchange = e => { M.setMover(data, cfg, +e.target.value, a); M.measure(data, cfg); redraw(); motionStep(); };
      s.querySelector('[type=range]').oninput = e => { pos[a] = +e.target.value; pose(); };
      s.querySelectorAll('[data-e]').forEach(i => i.onchange = () => {
        const v = num(i.value); if (v == null || v < 0) return motionStep();
        const r = [...cfg.range[a]]; r[+i.dataset.e] = +i.dataset.e ? v : -v + 0;
        if (r[1] - r[0] < 1) { toast('The travel has to be more than 1 mm', 'warn'); return motionStep(); }
        cfg.range[a] = r; cfg.rangeFrom[a] = 'you'; M.measure(data, cfg); redraw(); motionStep();
      });
      s.querySelector('[data-a=flip]').onclick = () => { M.flipTravel(cfg, a); M.measure(data, cfg); redraw(); motionStep(); };
    });
  }
  function bedStep() {
    const n = M.machineNumbers(cfg), L = limits;
    const row = (k, label, unit, v) => `<label>${label}</label><div class="unit"><input data-k="${k}" value="${esc(v ?? '')}" /><span>${unit}</span></div>`;
    body.innerHTML = `<h4>Bed</h4><div class="fields">${row('spoilboard', `Spoilboard on top of the ${esc(cfg.bedPart || 'frame')} <small>0 if there is none</small>`, 'mm', cfg.spoilboard)}${row('stickout', 'Tool sticks out of the spindle by about', 'mm', cfg.stickout)}</div>
      <p class="muted-p">${cfg.bedFound || cfg.bedByYou ? '' : '<span class="warn-txt">I could not find the bed in the model, so its height is a guess.</span> '}${cfg.bedPart ? `Measured from the top of <b>${esc(cfg.bedPart)}</b> in your model. ` : ''}Space under the gantry: <b>${n.clearance ?? '?'} mm</b>. ${n.envelope.min[2] > n.tableZ + 1 ? `The tool tip stops ${(n.envelope.min[2] - n.tableZ).toFixed(1)} mm above the bed.` : 'The tool tip reaches the bed.'}</p>
      <h4>Machine and cutting limits</h4><div class="fields"><label>Name</label><input data-k="name" value="${esc(name)}" />
      <label>Controller</label><select data-k="controller">${Object.entries(controllers).map(([k, p]) => `<option value="${k}" ${k === L.controller ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      ${row('minRPM', 'Slowest spindle speed', 'rpm', L.minRPM)}${row('maxRPM', 'Fastest spindle speed', 'rpm', L.maxRPM)}${row('maxFeedXY', 'Max feed XY', 'mm/min', L.maxFeedXY)}${row('maxFeedZ', 'Max feed Z', 'mm/min', L.maxFeedZ)}${row('rapid', 'Rapid rate', 'mm/min', L.rapid)}${row('maxDOC', 'Max depth of cut', 'mm', L.maxDOC)}${row('maxWOC', 'Max width of cut', 'mm', L.maxWOC)}${row('maxToolDiameter', 'Max tool diameter', 'mm', L.maxToolDiameter)}</div>`;
    body.querySelectorAll('[data-k]').forEach(i => i.onchange = () => {
      const k = i.dataset.k, v = i.value;
      if (k === 'name') name = v.trim() || name;
      else if (k === 'spoilboard' && v.trim() === '') cfg.spoilboard = null;
      else {
        const r = M.applyMachineActions(data, cfg, [{ action: 'set', field: k, value: k === 'controller' ? v : num(v) }], { controllers: Object.keys(controllers) });
        if (r.skipped.length) toast('That value is outside the usable range', 'warn');
        Object.assign(limits, r.limits);
      }
      redraw(); bedStep();
    });
  }
  function checkStep() {
    const n = M.machineNumbers(cfg), q = M.openQuestions(cfg), buttons = Object.keys(cfg.look).filter(k => cfg.look[k].button).map(k => partName(M.indexTree(data).byId.get(k)));
    body.innerHTML = `<h4>${esc(name)}</h4>
      <div class="mwiz-sum"><span>Travel</span><b>${n.travel.x} × ${n.travel.y} × ${n.travel.z} mm</b><span>Space under the gantry</span><b>${n.clearance ?? '?'} mm</b><span>Controller</span><b>${esc(controllers[limits.controller]?.name || limits.controller)}</b><span>Spindle</span><b>${esc(limits.minRPM)}–${esc(limits.maxRPM)} rpm</b><span>Max feed XY / Z</span><b>${esc(limits.maxFeedXY)} / ${esc(limits.maxFeedZ)} mm/min</b><span>On/off buttons</span><b>${esc(buttons.join(', ') || 'none')}</b></div>
      ${q.length ? `<h4 class="warn-txt">Not confirmed yet</h4><ul class="mwiz-open-q">${q.map(x => `<li><button data-s="${x.key === 'spoilboard' || x.key === 'reach' ? 3 : x.key === 'up' ? 1 : 2}">${esc(x.text)}</button></li>`).join('')}</ul><p class="muted-p">You can save now and come back to these. Until then, check travel carefully before you cut.</p>` : '<p class="ok-txt">✓ Everything is confirmed.</p>'}`;
    body.querySelectorAll('[data-s]').forEach(b => b.onclick = () => go(+b.dataset.s));
  }
  const go = s => { if (s > 0 && !cfg) return; if (step !== s) body.scrollTop = 0; step = s; if (s !== 1) selected = -1; redraw(); render(); };
  function render() {
    $('.mwiz-steps').innerHTML = STEPS.map((s, i) => `<button class="${i === step ? 'on' : ''}" ${i && !cfg ? 'disabled' : ''}>${i + 1}. ${s}</button>`).join('');
    [...$('.mwiz-steps').children].forEach((b, i) => b.onclick = () => go(i));
    [importStep, partsStep, motionStep, bedStep, checkStep][step]();
    $('.mwiz-chat').classList.toggle('hidden', !cfg || !step);
    $('.mwiz-chat form button').innerHTML = icon(busy ? 'close' : 'send');
    const f = $('.mwiz-foot');
    f.innerHTML = cfg ? `${step ? '<button data-a="back">Back</button>' : ''}<span style="flex:1"></span>${step < 4 ? `<button class="primary" data-a="next">Next: ${STEPS[step + 1]}</button>` : `<button class="primary" data-a="save">${icon('save', 15)}Save machine</button>`}` : '';
    f.querySelector('[data-a=back]')?.addEventListener('click', () => go(step - 1));
    f.querySelector('[data-a=next]')?.addEventListener('click', () => go(step + 1));
    f.querySelector('[data-a=save]')?.addEventListener('click', async e => {
      e.target.disabled = true;
      try { await ctx.save({ data, cfg, hidden: Object.fromEntries(Object.entries(hidden).filter(([, v]) => v)), limits, name }); close(); toast('Machine saved. Regenerate toolpaths to apply the new limits', 'ok'); }
      catch (err) { e.target.disabled = false; toast('Could not save the machine: ' + err.message, 'err'); }
    });
    drawLog();
  }
  if (current) { hidden = { ...current.hidden }; load(current.data, structuredClone(current.cfg)); step = 1; }
  render();
  if (file) importFile(file);
  return { close };
}
