// Desktop test for the setup screen (part placed in a plate, clamps dragged with the mouse) and for plans in a big plate:
// only the picked tools, spotting last, and the rest of the plate left alone.
// Runs the real app in a hidden Electron window with a throwaway profile and faked AI answers.
// Run: npx electron test/desktop-setup.mjs [--shots=folder] [--part=file.step] (part of npm run test:desktop)
import { app, BrowserWindow } from 'electron';
import * as THREE from 'three';
import { startServer } from '../server/index.js';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-setup-')));
app.whenReady().then(async () => {
  const port = await startServer(0);
  const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'setup' } });
  const wc = win.webContents;
  const errors = [];
  wc.on('console-message', d => { if (d.level === 'error') { errors.push(d.message); console.error('page error:', d.message); } });
  wc.on('console-message', d => { if (/^\[Ways/.test(d.message)) console.log('  ' + d.message); });
  // no usage or update lookups from a test
  wc.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/api/ai/usage*', 'http://127.0.0.1/api/update*'] }, (_d, cb) => cb({ cancel: true }));
  await win.loadURL(`http://127.0.0.1:${port}`);
  const run = s => wc.executeJavaScript(s);
  const until = async (expr, what = expr) => {
    for (let i = 0; i < 200; i++) { if (await run(`Boolean(${expr})`)) return; await new Promise(r => setTimeout(r, 150)); }
    console.log('on screen:', await run("[...document.querySelectorAll('.aitask, #modal, dialog, .toast')].map(e => e.innerText).join(' || ').slice(0, 900)")); throw new Error(`Timed out waiting for: ${what}`);
  };
  const step = msg => console.log('·', msg);
  const shots = (process.argv.find(a => a.startsWith('--shots=')) || '').slice(8); // folder for screenshots
  const shot = async name => { if (!shots) return; await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'); wc.invalidate(); await new Promise(r => setTimeout(r, 900)); await wc.capturePage(); await new Promise(r => setTimeout(r, 250)); fs.writeFileSync(path.join(shots, name + '.png'), (await wc.capturePage()).toPNG()); };
  await until("document.querySelector('#reviewJob')?.onclick");
  { // the user's own tools: an 8 mm end mill, a spot drill, and one more end mill that is not picked for the job
    const tools = [{ id: 'T1', number: 1, type: 'flat', diameter: 8, flutes: 3, fluteLength: 22, stickout: 34, shankDiameter: 8, material: 'carbide', name: '8 mm flat' }, { id: 'SP', number: 7, type: 'spot', diameter: 4, angle: 60, flutes: 2, fluteLength: 8, stickout: 30, shankDiameter: 4, material: 'carbide', name: 'Spot 60' }, { id: 'T7', number: 2, type: 'flat', diameter: 6, flutes: 2, fluteLength: 18, shankDiameter: 6, material: 'carbide', name: '6 mm flat' }];
    await win.loadURL(`http://127.0.0.1:${port}/css/app.css`); // (the app saves its own on the way out)
    await win.webContents.executeJavaScript(`localStorage.setItem('datum.global', JSON.stringify({ ...JSON.parse(localStorage.getItem('datum.global') || '{}'), tools: ${JSON.stringify(tools)} })); localStorage.setItem('datum.cliPrompt.off', '1'); true`); // (no "set up your AI helper" card: where a tool is missing it covers the map)
    await win.loadURL(`http://127.0.0.1:${port}`); await until("document.querySelector('#reviewJob')?.onclick");
  }
  await run(`window.q = s => document.querySelector(s); window.click = s => q(s).click();
    window.button = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t);
    window.opCount = () => JSON.parse(localStorage.getItem('datum.project.' + JSON.parse(localStorage.getItem('datum.projects')).active) || '{"ops":[]}').ops.length;
    // fake AI: each test sets window.fakeAI = () => json
    const realFetch = window.fetch.bind(window);
    window.aiCalls = 0;
    window.fetch = (url, opts) => {
      if (url !== '/api/ai/stream' || !window.fakeAI) return realFetch(url, opts);
      window.aiCalls++;
      return Promise.resolve(new Response(JSON.stringify({ type: 'done', json: window.fakeAI(JSON.parse(opts.body)) }) + String.fromCharCode(10)));
    };
    true;`);

  const openProject = (buf, name) => run(`(() => { const b = Uint8Array.from(atob('${buf.toString('base64')}'), c => c.charCodeAt(0)), fi = q('#fileInput'), dt = new DataTransfer(); dt.items.add(new File([b], '${name}')); fi.click = () => {}; click('#btnOpenProject'); fi.files = dt.files; fi.dispatchEvent(new Event('change')); delete fi.click; })()`);
  const saved = "JSON.parse(localStorage.getItem('datum.project.' + JSON.parse(localStorage.getItem('datum.projects')).active))";
  const text = () => run("q('#modal').innerText"), settle = ms => new Promise(r => setTimeout(r, ms));

  // a plate 100 x 74 x 12 with a recess open to the right and six holes, or a real CAD file
  const file = (process.argv.find(x => x.startsWith('--part=')) || '').slice(7), real = !!file;
  const slab = (x1, z0, h, holes) => { const sh = new THREE.Shape([[0, 0], [x1, 0], [x1, 74], [0, 74]].map(v => new THREE.Vector2(...v))); for (const [x, y] of holes) sh.holes.push(new THREE.Path().absarc(x, y, 3.25, 0, Math.PI * 2, true)); return new THREE.ExtrudeGeometry(sh, { depth: h, bevelEnabled: false, curveSegments: 24 }).translate(0, 0, z0).attributes.position.array; };
  const hi = [[10, 10], [10, 64], [60, 10], [60, 64]], V = [...slab(100, 0, 5, [...hi, [88, 20], [88, 54]]), ...slab(75, 5, 7, hi)], stl = Buffer.alloc(84 + V.length / 9 * 50); stl.writeUInt32LE(V.length / 9, 80);
  for (let i = 0; i < V.length; i++) stl.writeFloatLE(V[i], 84 + Math.floor(i / 9) * 50 + 12 + (i % 9) * 4);
  const plate = real ? [304.8, 152.4, 19.05] : [180, 80, 15], project = { stock: { mode: 'fixed', side: 2, top: 3, bottom: 0, fixed: plate, wcs: 'top-front-left' }, material: 'Aluminum 6061', chat: [], part: { name: real ? 'part.step' : 'plate.stl', units: 'mm', upAxis: 'Z', rotation: real ? [180, 0, 90] : [0, 0, 0] }, ops: [] };
  await openProject(Buffer.from(JSON.stringify({ format: 'datum-cam-project', version: 1, name: 'Plate', project, partData: 'data:application/octet-stream;base64,' + (real ? fs.readFileSync(file) : stl).toString('base64') })), 'Plate.datum.json');
  await until("q('#plateMap svg')", 'project opened'); await settle(2500);
  const ops = async () => run(saved + '.ops'), set = (sel, v) => run(`(() => { const e = q('${sel}'); if (e.type === 'checkbox') e.checked = ${JSON.stringify(v)}; else e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const props = () => run("q('#propsPanel').innerText"), pick = name => run(`[...document.querySelectorAll('#tree .node.op .nm')].find(n => n.textContent === '${name}').click()`), setup = () => run("[...document.querySelectorAll('#tree .node')].find(n => /Setup 1/.test(n.textContent)).click()");
  const machine = async fn => { await run("[...document.querySelectorAll('#tree .node')][0].click(); click('#mEdit')"); await until("q('#mSave')", 'machine window'); await fn(); await run("click('#mSave')"); await settle(700); };
  const st = () => run(saved + '.stock'), fx = () => run(saved + '.fixtures'), press = sel => run(`q(${JSON.stringify(sel)}).click()`);
  const mouse = async (from, to, mid = 6) => { // a real mouse drag on the page
    const ev = (type, p, extra = {}) => wc.sendInputEvent({ type, x: Math.round(p[0]), y: Math.round(p[1]), button: 'left', clickCount: 1, ...extra });
    ev('mouseMove', from); await settle(60); ev('mouseDown', from); for (let i = 1; i <= mid; i++) { ev('mouseMove', from.map((v, k) => v + (to[k] - v) * i / mid), { modifiers: ['leftButtonDown'] }); await settle(40); } return async () => { ev('mouseUp', to); await settle(900); };
  };
  const center = sel => run(`(() => { const e = q('${sel}'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  const near = (x, y, t, what) => assert.ok(Math.abs(x - y) <= t, `${what}: ${x}, expected about ${y}`);
  const size = real ? [200.067, 148] : [100, 74], free = plate[0] - size[0], gy = (plate[1] - size[1]) / 2;

  step('The part goes to the left side of the plate with one click');
  assert.equal(await run("q('[data-at=\"center,center\"]').classList.contains('on')"), true); await shot('1-middle');
  await press('[data-at="left,center"]'); await settle(700); assert.deepEqual((await st()).at.map(v => v === null ? null : +v), [5, null]); near(Number(await run("q('#m_left').value")), 5, 0.01, 'left'); near(Number(await run("q('#m_right').value")), free - 5, 0.02, 'right');
  await shot('2-left'); await run("viewer = 0; q('[data-v=\"top\"]').click()"); await settle(600); await shot('3-left-from-above');

  step('A distance can be typed, also in inches, and never puts the part outside');
  await set('#m_right', '1/2 in'); await settle(600); near((await st()).at[0], free - 12.7, 0.01, 'typed'); await set('#m_left', '9999'); await settle(600); near((await st()).at[0], free, 0.01, 'kept inside');
  await set('#sW', '12 in'); await settle(600); near((await st()).fixed[0], 304.8, 0.001, 'inches'); await set('#sW', String(plate[0])); await settle(500);

  step('The part can be dragged on the map');
  await press('[data-at="center,center"]'); await settle(600);
  { const c = await center('.pm-part'), w = await run("(() => { const r = q('.pm-stock').getBoundingClientRect(); return r.width; })()"), up = await mouse([c[0] - 20, c[1] + 12], [c[0] - 20 - w * (free / 2 + 20) / plate[0], c[1] + 12]); await up(); near((await st()).at[0], 0, 0.01, 'snapped to the left edge'); }

  step('...and in the 3D view');
  await press('[data-at="left,center"]'); await settle(600); await run("q('[data-v=\"top\"]').click()"); await settle(700); await press('#partDrag'); await settle(300);
  const view = await run("(() => { const r = q('#viewport canvas').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })()"), was = (await st()).at[0];
  { const c = [view[0] + view[2] / 2 - 40, view[1] + view[3] / 2 + 14], up = await mouse(c, [c[0] + 60, c[1]]); await shot('4-dragging-the-part'); await up(); assert.ok((await st()).at[0] > was + 3, 'moved right: ' + (await st()).at); }
  await press('#partDrag'); await press('[data-at="left,center"]'); await settle(700);

  step('A clamp starts in a free place, and is moved and resized with the mouse');
  await press('[data-add="toe"]'); await settle(900); let f = (await fx())[0]; assert.ok(f.x > size[0], 'on the free side of the plate: ' + JSON.stringify(f)); assert.equal(await run("q('[data-clash=\"0\"]').textContent"), '');
  await run("q('[data-v=\"top\"]').click()"); await settle(800); await run("q('.setup-body').scrollTop = 0");
  const spot = (x, y) => run(`window.__px(${x}, ${y})`); // where a point of the plate is on the screen
  await run(`import('/js/setupedit.js').then(m => { const o = m.SetupEditor.prototype.show; m.SetupEditor.prototype.show = function () { window.__ed = this; return o.call(this); }; })`); await press('[data-fxsel="0"]'); await settle(200); if (!(await run("!!q('.fx-card.sel')"))) await press('[data-fxsel="0"]'); await settle(200); await run("window.__px = (x, y) => window.__ed.px(x, y, window.__ed.box().zmax); true");
  { const a = await spot(f.x + f.w / 2 - 6, f.y + f.l / 2 - 6), b = await spot(f.x + f.w / 2 - 6, f.y + f.l / 2 - 26), up = await mouse(a, b); await shot('5-dragging-a-clamp'); await up(); const g = (await fx())[0]; near(g.y, f.y - 20, 4, 'dragged forward'); near(g.x, f.x, 4, 'not sideways'); f = g; }
  { const a = await run("(() => { const h = window.__ed.handles().find(h => h.id === 'w'); return window.__ed.px(h.x, h.y, h.z); })()"), b = [a[0] + 14, a[1]], up = await mouse(a, b); await up(); const g = (await fx())[0]; assert.ok(g.w < f.w - 1 && Math.abs(g.x + g.w - f.x - f.w) < 0.01, 'the other side stays: ' + JSON.stringify(g)); }
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Right' }); await settle(700); await run("document.activeElement.blur()");

  step('A keep-out zone is drawn on the stock');
  await press('#fxDraw'); await settle(300);
  { const x = plate[0] - 28, a = await spot(x, 6), b = await spot(x + 20, 30), up = await mouse(a, b); await up(); const z = (await fx())[1]; assert.equal(z.kind, 'keep-out'); near(z.w, 20, 2, 'width'); near(z.l, 24, 2, 'depth'); await shot('6-zone'); }
  await press('[data-fxdel="1"]'); await settle(700); assert.equal((await fx()).length, 1);
  await press('[data-fxdel="0"]'); await settle(700);

  step('A plan uses only the picked tools, marks the holes last, and leaves the rest of the plate alone');
  await run("window.prompts = []; window.fakeAI = b => { window.prompts.push(b.prompt); return window.answer; }; true");
  await run(`window.answer = { summary: 's', keepOrder: true, added: ['Cut out the part: it has to come free'], operations: [{ type: 'drill', name: 'Spot the holes', toolId: 'SP', params: { spotOnly: true } }, { type: 'face', name: 'Face', toolId: 'T1', params: { area: 'whole stock' } },
    { type: 'adaptive', name: 'Rough the recess, level 1 of 2', toolId: 'T1', params: { radialLeave: 0.3, axialLeave: 0.2, top: 12, bottom: 8 } }, { type: 'adaptive', name: 'Rough the recess, level 2 of 2', toolId: 'T1', params: { radialLeave: 0.3, axialLeave: 0.2, top: 8, bottom: 0 } },
    { type: 'contour', name: 'Recess walls', toolId: 'T1', params: {} }, { type: 'flat', name: 'Recess floor', toolId: 'T1', params: {} }, { type: 'flat', name: 'Extra with a tool you did not pick', toolId: 'T7', params: {} }] }; true`);
  await run("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))"); await until("q('#aRun') && !q('#aRun').disabled", 'plan window'); await settle(real ? 6000 : 2500);
  await run("click('#aTools'); document.querySelectorAll('[data-t]').forEach(c => { c.checked = ['T1', 'SP'].includes(c.dataset.t); }); q('#aToolList').dispatchEvent(new Event('change')); true");
  await set('#aTabs', false); await set('#aNotes', 'Use only my two tools. Spotting should be the final op, 0.5 mm deep.'); await shot('7-plan-window'); const t0 = Date.now(); await press('#aRun');
  for (let i = 0; i < 4 && !(await run("Boolean(q('#rClose'))")); i++) await until("q('#rClose') || q('.err-line')", 'the plan').catch(e => { if (i === 3) throw e; });
  console.log(`  planned in ${((Date.now() - t0) / 1000).toFixed(0)} s: ` + (await text()).replace(/\n+/g, ' | ').slice(0, 1700)); await shot('8-plan');
  let list = await ops(); console.log('  ' + list.map(o => `${o.type}/${o.toolId}`).join(' '));
  assert.ok(list.every(o => ['T1', 'SP'].includes(o.toolId)), 'only the picked tools'); assert.equal(list.at(-1).toolId, 'SP', 'spotting is last'); assert.equal(list.at(-1).params.spotOnly, 0.5);
  assert.equal(list.filter(o => /Rough the recess/.test(o.name)).length, 1, 'one operation, not one for each depth'); assert.ok(list.some(o => o.type === 'contour2d'), 'the outside is cut'); assert.ok(list.filter(o => 'area' in o.params).every(o => o.params.area === 'around the part'));
  assert.match(await run('window.prompts[0]'), /A spot drill only marks holes/); assert.ok(!/"T7"/.test(await run('window.prompts[0]')), 'the AI is not even shown the other tool');
  await press('#rClose'); await settle(4000); await run("q('[data-v=\"iso\"]').click()"); await settle(1500); await shot('9-result');

  step('The assistant keeps to the same tools');
  await run("window.answer = { reply: 'ok', asked: true, actions: [{ action: 'add', op: { type: 'flat', name: 'Sneaky', toolId: 'T7', params: {} } }] }; q('#chatText').value = 'add another floor pass'; q('#chatForm').requestSubmit(); true");
  await until("!q('.aitask') && /not one of the tools picked/.test(q('#chatLog').innerText)", 'refused'); assert.ok(!(await ops()).some(o => o.toolId === 'T7')); assert.ok(!/"T7"/.test(await run('window.prompts.at(-1)')));
  assert.deepEqual((await run(saved + '.rules')).tools.sort(), ['SP', 'T1']);

  step('The assistant can place the part');
  await run("window.answer = { reply: 'ok', asked: true, actions: [{ action: 'setup', stock: { place: 'back-right', gap: 0 } }] }; q('#chatText').value = 'put the part in the back right corner'; q('#chatForm').requestSubmit(); true");
  await until("!q('.aitask') && /back-right/.test(q('#chatLog').innerText)", 'placed'); near((await st()).at[0], free - 5, 0.01, 'right');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('desktop setup test passed'); app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
