// Desktop test for the top bar (fits every window, lists) and the projects panel (folders, tabs, search, copy, delete).
// Runs the real app in a hidden Electron window with a throwaway profile. Run: npx electron test/desktop-layout.mjs [--shots=folder]
import { app, BrowserWindow } from 'electron';
import { startServer } from '../server/index.js';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

// a 60 x 40 x 15 plate with a pocket from above and another from below
function twoSided() {
  const T = [], quad = (a, b, c, d) => T.push(a, b, c, a, c, d);
  const lid = (z, up, x0, y0, x1, y1) => { // the top or bottom face with a rectangular opening
    const q = (ax, ay, bx, by) => up ? quad([ax, ay, z], [bx, ay, z], [bx, by, z], [ax, by, z]) : quad([ax, ay, z], [ax, by, z], [bx, by, z], [bx, ay, z]);
    q(0, 0, 60, y0); q(0, y1, 60, 40); q(0, y0, x0, y1); q(x1, y0, 60, y1);
  };
  const pit = (z, floor, x0, y0, x1, y1) => { // walls and floor of the opening, seen from outside the material
    const up = z > floor, w = (a, b) => up ? quad([...a, floor], [...a, z], [...b, z], [...b, floor]) : quad([...a, z], [...a, floor], [...b, floor], [...b, z]);
    w([x0, y0], [x1, y0]); w([x1, y0], [x1, y1]); w([x1, y1], [x0, y1]); w([x0, y1], [x0, y0]);
    if (up) quad([x0, y0, floor], [x1, y0, floor], [x1, y1, floor], [x0, y1, floor]); else quad([x0, y0, floor], [x0, y1, floor], [x1, y1, floor], [x1, y0, floor]);
  };
  lid(15, true, 10, 10, 30, 30); pit(15, 9, 10, 10, 30, 30); lid(0, false, 32, 8, 52, 32); pit(0, 5, 32, 8, 52, 32);
  quad([0, 0, 0], [60, 0, 0], [60, 0, 15], [0, 0, 15]); quad([0, 40, 0], [0, 40, 15], [60, 40, 15], [60, 40, 0]); quad([0, 0, 0], [0, 0, 15], [0, 40, 15], [0, 40, 0]); quad([60, 0, 0], [60, 40, 0], [60, 40, 15], [60, 0, 15]);
  const n = T.length / 3, b = Buffer.alloc(84 + n * 50); b.writeUInt32LE(n, 80); T.forEach((p, i) => p.forEach((v, k) => b.writeFloatLE(v, 84 + Math.floor(i / 3) * 50 + 12 + (i % 3) * 12 + k * 4))); return b;
}

app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-planning-')));
app.whenReady().then(async () => {
  const port = await startServer(0);
  const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'layout' } });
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
  const saved = "JSON.parse(localStorage.getItem('datum.project.' + JSON.parse(localStorage.getItem('datum.projects')).active))", learned = "JSON.parse(localStorage.getItem('datum.global')).learn";
  const text = () => run("q('#modal').innerText"), settle = ms => new Promise(r => setTimeout(r, ms));


  const wide = async w => { win.setSize(w, 900); await until(`Math.abs(innerWidth - ${w}) < 40`, 'window ' + w); await settle(500); };
  step('The top bar fits every window without scrolling, and its lists hold everything');
  for (const w of [1920, 1440, 1100, 1000]) { await wide(w); for (const t of ['Setup', 'Milling', 'Manage']) {
    await run(`q('#ribbon [data-t=${t}]').click()`); const r = await run("(h => ({ over: h.scrollWidth - h.clientWidth, right: Math.max(...[...h.querySelectorAll('.rgroup')].map(g => g.getBoundingClientRect().right)), w: innerWidth, n: h.querySelectorAll('.rbtn').length, lists: h.querySelectorAll('.rlabel.drop').length }))(q('#ribbon .rib-groups'))");
    assert.ok(r.over <= 1 && r.right <= r.w + 1, `${t} at ${w}: ${JSON.stringify(r)}`); if (t === 'Milling') console.log(`  ${w} px: ${r.n} buttons, ${r.lists} lists`); } }
  await wide(1440); await run("q('#ribbon [data-t=Milling]').click()"); await shot('ribbon');
  await run("[...document.querySelectorAll('.rlabel')].find(l => /3D/.test(l.innerText)).click()"); assert.ok(await run("document.querySelectorAll('.menu .mi').length") >= 8); await shot('ribbon-menu');
  await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); assert.equal(await run("!q('.menu')"), true);
  await run("q('#ribbon [data-t=Setup]').click()"); await shot('ribbon-setup');

  step('Projects panel: folders, search, rename, copy, close and delete');
  const index = "JSON.parse(localStorage.getItem('datum.projects'))", item = n => `[...document.querySelectorAll('.pp-item')].find(i => i.querySelector('.pp-name')?.textContent === '${n}')`, choose = async (n, what) => { await run(`${item(n)}.querySelector('.pp-more').click(); [...document.querySelectorAll('.menu .mi')].find(m => m.querySelector('b').textContent === '${what}').click()`); await settle(500); };
  await run("if (q('#projectPanel').classList.contains('hidden')) click('#btnProjects')"); assert.ok(await run("q('#projectPanel').getBoundingClientRect().right <= q('.workspace').getBoundingClientRect().left + 1"), 'beside the 3D view, not over it');
  await run("button('Try the demo part').click()"); await until("!button('Try the demo part')", 'demo'); await until("q('.pp-item.on img')", 'a picture of the part');
  await run("click('#projectPanel [title=\"New folder\"]')"); await run("(i => { i.value = 'Brackets'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })(q('.pp-edit'))"); await settle(200);
  await choose('Project 1', 'Move to Brackets'); let ix = await run(index); assert.equal(ix.list[0].folder, ix.folders[0].id);
  await choose('Project 1', 'Duplicate'); assert.ok(await run(`!!${item('Project 1 copy')}`)); assert.equal(await run("document.querySelectorAll('.ptab').length"), 1, 'a copy does not open a tab');
  await choose('Project 1 copy', 'Rename'); await run("(i => { i.value = 'Bracket B'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })(q('.pp-edit'))"); await settle(200);
  await run(`${item('Bracket B')}.querySelector('.pp-main').click()`); await until("/bracket|demo|\\.stl/i.test(q('#tree').innerText) && document.querySelectorAll('.ptab').length === 2", 'the copy opens with its part'); await settle(1500); await shot('projects');
  await run("q('.ptab.on .px').click()"); await settle(900); assert.equal(await run("document.querySelectorAll('.ptab').length"), 1); assert.equal((await run(index)).list.length, 2, 'closing a tab keeps the project'); assert.equal(await run("q('.ptab .px').classList.contains('hidden')"), true, 'the last tab stays');
  await run("(i => { i.value = 'cket b'; i.dispatchEvent(new Event('input')); })(q('.pp-tools input'))"); assert.deepEqual(await run("[...document.querySelectorAll('.pp-item .pp-name')].map(n => n.textContent)"), ['Bracket B']); await run("(i => { i.value = ''; i.dispatchEvent(new Event('input')); })(q('.pp-tools input'))");
  await run(`(() => { const dt = new DataTransfer(), a = ${item('Bracket B')}; a.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true })); const g = [...document.querySelectorAll('.pp-group')].at(-1); g.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`); assert.equal((await run(index)).list.find(p => p.name === 'Bracket B').folder, undefined, 'dragged out of the folder');
  await choose('Bracket B', 'Delete'); await until("q('#cYes')"); await run("click('#cYes')"); await settle(700); assert.deepEqual((await run(index)).list.map(p => p.name), ['Project 1']);
  await run("click('#btnProjects')"); assert.equal(await run("q('#projectPanel').classList.contains('hidden')"), true); await settle(600);
  await win.loadURL(`http://127.0.0.1:${port}`); await until("document.querySelector('.ptab') && document.querySelector('#reviewJob')?.onclick"); assert.equal(await run("document.querySelector('#projectPanel').classList.contains('hidden')"), true, 'stays hidden after a restart'); assert.equal((await run(index)).folders[0].name, 'Brackets');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('desktop layout test passed');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
