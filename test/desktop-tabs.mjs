// Desktop test for holding tabs, rough-then-finish contours, and coolant per machine, setup and operation.
// Runs the real app in a hidden Electron window with a throwaway profile and faked AI answers.
// Run: npx electron test/desktop-tabs.mjs [--shots=folder] (part of npm run test:desktop)
import { app, BrowserWindow } from 'electron';
import { startServer } from '../server/index.js';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-tabs-')));
app.whenReady().then(async () => {
  const port = await startServer(0);
  const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'tabs' } });
  const wc = win.webContents;
  const errors = [];
  wc.on('console-message', d => { if (d.level === 'error') { errors.push(d.message); console.error('page error:', d.message); } });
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

  // an 80 x 60 x 10 plate in stock with 25 mm to spare front and back, but only 4 mm left and right
  const T = [], q8 = [[0, 0, 0], [80, 0, 0], [80, 60, 0], [0, 60, 0]], up = p => [p[0], p[1], 10], quad = (a, b, c, d) => T.push([a, b, c], [a, c, d]);
  quad(...q8.map(up)); quad(q8[0], q8[3], q8[2], q8[1]); for (let i = 0; i < 4; i++) quad(q8[i], q8[(i + 1) % 4], up(q8[(i + 1) % 4]), up(q8[i]));
  const stl = Buffer.alloc(84 + T.length * 50); stl.writeUInt32LE(T.length, 80); T.forEach((t, i) => t.flat().forEach((v, k) => stl.writeFloatLE(v, 84 + i * 50 + 12 + k * 4)));
  const project = { stock: { mode: 'fixed', side: 2, top: 0, bottom: 0, fixed: [88, 110, 10], wcs: 'top-front-left' }, material: 'Aluminum 6061', chat: [], part: { name: 'plate.stl', units: 'mm', upAxis: 'Z', rotation: [0, 0, 0] },
    ops: [{ id: 'old', type: 'contour2d', name: 'Old cut', toolId: 'T1', feeds: { rpm: 14000, feed: 1100, plunge: 200, ramp: 350, coolant: 'off' }, feedsAuto: false, params: { side: 'outer only', stepdown: 2, bottom: 0, tabs: true, tabCount: 4, tabWidth: 6, tabHeight: 2 } }] };
  await openProject(Buffer.from(JSON.stringify({ format: 'datum-cam-project', version: 1, name: 'Plate', project, partData: 'data:application/octet-stream;base64,' + stl.toString('base64') })), 'Plate.datum.json');
  await until("/Old cut/.test(q('#tree').innerText)", 'project opened'); await settle(1500);
  const ops = async () => run(saved + '.ops'), set = (sel, v) => run(`(() => { const e = q('${sel}'); if (e.type === 'checkbox') e.checked = ${JSON.stringify(v)}; else e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const props = () => run("q('#propsPanel').innerText"), pick = name => run(`[...document.querySelectorAll('#tree .node.op .nm')].find(n => n.textContent === '${name}').click()`), setup = () => run("[...document.querySelectorAll('#tree .node')].find(n => /Setup 1/.test(n.textContent)).click()");
  const machine = async fn => { await run("[...document.querySelectorAll('#tree .node')][0].click(); click('#mEdit')"); await until("q('#mSave')", 'machine window'); await fn(); await run("click('#mSave')"); await settle(700); };
  let list = await ops(); assert.equal(list[0].params.wallFinish, 'off', 'a saved cut keeps its toolpath'); assert.equal(list[0].coolantOwn, false);

  step('The machine has a tab size and a coolant, and the job follows');
  await machine(async () => { await set('[data-k="coolant"]', 'flood'); await set('[data-k="tabs.width"]', '8'); await set('[data-k="tabs.height"]', '3'); await run("q('[data-k=\"tabs.width\"]').scrollIntoView({ block: 'center' })"); await shot('machine'); });
  list = await ops(); assert.deepEqual([list[0].feeds.coolant, list[0].params.tabWidth, list[0].params.tabHeight], ['flood', 8, 3]);
  await setup(); await until("q('#sCool')"); assert.match(await run("q('#sCool').selectedOptions[0].text"), /As the machine \(flood\)/); await shot('setup');
  await set('#sCool', 'mist'); await settle(700); assert.equal((await ops())[0].feeds.coolant, 'mist');

  step('The toolpaths window: tabs with a number, and coolant');
  const plan = async fn => { await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))"); await until("q('#aTabs')", 'plan window'); await until("!/Finding|Small bridges/.test(q('#aToolsNote').innerText + q('#aTabsNote').innerText)", 'notes'); await fn(); await run("click('#aRun')"); await until("!q('.aitask') && /Toolpaths ready|failed|No plan/.test(q('.modal-head')?.innerText || '')", 'plan'); const t = await text(); await run("(q('#rClose') || q('#mOk')).click()"); await settle(1200); return t; };
  await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  let t = await plan(async () => {
    assert.equal(await run("q('#aTabs').checked"), true, 'on by itself: there is room'); assert.equal(await run("q('#aCool').value"), 'mist');
    assert.match(await run("q('#aTabsNote').innerText"), /8 × 3 mm.*front, back$/); await set('#aTabN', '2'); await set('#aCool', 'air'); await set('#aVariants', '0'); await settle(300); await shot('plan');
  });
  assert.ok(!/No tabs/.test(t), t); list = await ops(); console.log('  ' + list.map(o => o.name).join(' | '));
  let cut = list.at(-1); assert.equal(cut.type, 'contour2d', 'the cut-out comes last'); assert.deepEqual([cut.params.tabs, cut.params.tabCount, cut.params.tabWidth, cut.params.tabHeight, cut.params.wallFinish], [true, 2, 8, 3, 'at every depth']);
  assert.ok(list.every(o => o.feeds.coolant === 'air' && !o.coolantOwn)); assert.ok(list.filter(o => ['adaptive', 'contour'].includes(o.type)).every(o => o.params.bottom >= 3), 'nothing before it cuts below the tabs');
  await pick(cut.name); await settle(400); const info = await props(); assert.ok(!/tabs? (were|of)|Cuts away/i.test(info), info);
  await shot('result');

  step('Fine finish: one full-depth pass. Tabs off: none');
  t = await plan(async () => { await set('#aVariants', '0'); await set('#aQ', 'Fine finish (extra finishing passes)'); }); list = await ops(); assert.equal(list.at(-1).params.wallFinish, 'once at full depth'); assert.equal(list.at(-1).params.tabCount, 2, 'the number is remembered');
  await run("window.prompts = []; window.fakeAI = b => { window.prompts.push(b.prompt); return { summary: 's', operations: [{ type: 'contour2d', name: 'Outline', toolId: 'T1', params: { bottom: 0, tabs: true, tabCount: 9 }, feeds: { rpm: 12000, feed: 700, coolant: 'flood' } }] }; }; true");
  t = await plan(async () => { await set('#aVariants', '1'); await set('#aTabs', false); assert.equal(await run("q('#aTabN').disabled"), true); }); list = await ops();
  assert.equal(list[0].params.tabs, false); assert.equal(list[0].feeds.coolant, 'air', 'the AI does not choose the coolant'); assert.match(await run('window.prompts[0]'), /HOLDING TABS[^\n]*no\./);
  t = await plan(async () => { await set('#aVariants', '1'); await set('#aTabs', true); await set('#aTabN', '4'); }); list = await ops(); assert.deepEqual([list[0].params.tabs, list[0].params.tabCount], [true, 4]); assert.match(await run('window.prompts.at(-1)'), /yes, 4 tab\(s\) of 8 x 3 mm/);

  step('One operation can have its own coolant');
  await pick('Outline'); await until("q('#f_coolant')"); assert.match(await run("q('#f_coolant').value"), /as the setup \(air\)/); await set('#f_coolant', 'off'); await settle(700); assert.deepEqual((await ops()).map(o => [o.feeds.coolant, o.coolantOwn])[0], ['off', true]);
  await setup(); await set('#sCool', 'flood'); await settle(700); assert.equal((await ops())[0].feeds.coolant, 'off', 'it keeps its own');
  await pick('Outline'); await run("q('#f_coolant').selectedIndex = 0; q('#f_coolant').dispatchEvent(new Event('change'))"); await settle(700); assert.equal((await ops())[0].feeds.coolant, 'flood');

  step('A later cut that takes the tabs away is reported');
  await run("window.fakeAI = () => ({ reply: 'ok', asked: true, actions: [{ action: 'setup', coolant: 'machine' }, { action: 'add', op: { type: 'contour', name: 'Walls', toolId: 'T1', params: { bottom: 0 } } }] }); q('#chatText').value = 'add a wall pass and use the machine coolant'; q('#chatForm').requestSubmit(); true");
  await until("/Walls/.test(q('#tree').innerText) && !q('.aitask')", 'assistant'); await settle(1500); console.log('  ' + (await run("[...document.querySelectorAll('#chatLog .msg.ai')].at(-1).innerText")).replace(/\n/g, ' | '));
  assert.equal(await run(saved + '.setups[0].coolant'), null); await pick('Walls'); await settle(400); assert.match(await props(), /Cuts away 4 of the 4 tabs/);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('desktop tabs test passed'); app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
