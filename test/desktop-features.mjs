// Desktop test for the view cube, the missing tool helper, the vise, the "what holds the part" warning and the setup sheet.
// Runs the real app in a hidden Electron window with a throwaway profile.
// Run: npx electron test/desktop-features.mjs [--shots=folder]
import { app, BrowserWindow } from 'electron';
import { startServer } from '../server/index.js';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-features-')));
app.whenReady().then(async () => {
  const port = await startServer(0);
  const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'features' } });
  const wc = win.webContents, errors = [];
  wc.on('console-message', d => { if (d.level === 'error') { errors.push(d.message); console.error('page error:', d.message); } });
  // no usage or update lookups from a test
  wc.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/api/ai/usage*', 'http://127.0.0.1/api/update*'] }, (_d, cb) => cb({ cancel: true }));
  const run = s => wc.executeJavaScript(s), wait = ms => new Promise(r => setTimeout(r, ms)), step = msg => console.log('·', msg);
  const until = async (expr, what = expr) => { for (let i = 0; i < 300; i++) { if (await run(`Boolean(${expr})`)) return; await wait(150); } throw new Error(`Timed out waiting for: ${what}`); };
  const shots = (process.argv.find(a => a.startsWith('--shots=')) || '').slice(8);
  const shot = async name => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); wc.invalidate(); await wait(700); await wc.capturePage(); await wait(250); fs.writeFileSync(path.join(shots, name + '.png'), (await wc.capturePage()).toPNG()); };
  const url = `http://127.0.0.1:${port}`, ready = () => until("document.querySelector('#reviewJob')?.onclick", 'app');
  await win.loadURL(url); await ready();
  // one end mill: too thick for the small holes of the demo part
  const g = JSON.parse(await run("localStorage.getItem('datum.global')") || '{}');
  g.tools = [{ id: 'A', number: 1, type: 'flat', diameter: 8, flutes: 3, fluteLength: 25, stickout: 35, shankDiameter: 8, material: 'carbide', name: '8 mm flat' }];
  await win.loadURL(`${url}/css/app.css`); await run(`localStorage.setItem('datum.cliPrompt.off', '1'); localStorage.setItem('datum.global', ${JSON.stringify(JSON.stringify(g))}); 1`);
  await win.loadURL(url); await ready();
  await run(`window.q = s => document.querySelector(s); window.button = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t); window.sheets = [];
    // keep what would be printed instead of opening the print window
    new MutationObserver(l => l.forEach(m => m.addedNodes.forEach(n => { if (n.className === 'print-frame') { const w = n.contentWindow; w.print = () => sheets.push(n.contentDocument.documentElement.outerHTML); const o = n.contentDocument.open.bind(n.contentDocument); setTimeout(() => { n.contentWindow.print = w.print; }, 0); } }))).observe(document.body, { childList: true }); true`);
  const search = async w => { await run(`q('#quickFind').click(); (() => { const i = q('.job-search[open] input'); i.value = ${JSON.stringify(w)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })(); 1`); };
  const quiet = async () => { for (let last = '', same = 0; same < 6;) { const n = await run("q('#status').textContent + [...document.querySelectorAll('#tree .state')].map(e => e.className).join() + (q('.aitask') ? 'x' : '')"); same = n === last && !/run|x$/.test(n) ? same + 1 : 0; last = n; await wait(150); } };
  const names = () => run("[...document.querySelectorAll('#tree .node.op .nm')].map(e => e.textContent)");
  const open = async n => { await run(`[...document.querySelectorAll('#tree .nm')].find(e => ${n}.test(e.textContent)).parentElement.click(); 1`); await wait(500); };

  await run("button('Try the demo part').click()"); await until("!button('Try the demo part') && button('Face')", 'demo part'); await quiet();

  step('View cube: there, not under a panel, and it turns the view');
  const box = await run("(() => { const r = q('.vcube').getBoundingClientRect(), p = q('.props').getBoundingClientRect(); return { right: r.right, left: p.left, w: r.width, hit: !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.vcube') }; })()");
  assert.ok(box.w > 40 && box.right < box.left && box.hit, 'the cube can be reached: ' + JSON.stringify(box));
  const turn = () => run("q('.vcube-box').style.transform"), before = await turn();
  await run("q('.vcube button[data-zone=top]').click(); 1"); await until(`q('.vcube-box').style.transform !== ${JSON.stringify(before)}`, 'looking from the top'); await wait(1500); await shot('cube');

  step('Cut direction: picked under Passes, and the toolpath follows');
  await run("button('Face').click(); 1"); await until("q('.props .tab[data-t=Passes]')", 'the new Face operation'); await quiet();
  const passes = () => run("q('.props .tab[data-t=Passes]').click(); (() => { const d = q('#f_direction'); return { at: d.value, all: [...d.options].map(o => o.value), label: q('label[for=f_direction]').firstChild.textContent }; })()");
  const cutTime = () => run("[...document.querySelectorAll('.props .stat')].find(e => /machining time/.test(e.textContent))?.textContent");
  assert.deepEqual(await passes(), { at: 'both', all: ['climb', 'conventional', 'both'], label: 'Cut direction' });
  if (!await cutTime()) { await run("q('#genOne').click(); 1"); await until("/machining time/.test(q('.props').textContent)", 'the Face toolpath'); await quiet(); }
  const bothTime = await cutTime(); await passes(); await shot('direction');
  await run("(() => { const d = q('#f_direction'); d.value = 'climb'; d.dispatchEvent(new Event('change')); })(); 1"); await wait(600); await quiet();
  assert.equal((await passes()).at, 'climb'); assert.notEqual(await cutTime(), bothTime, 'one way takes another time than back and forth'); await shot('direction-climb');
  await run("[...document.querySelectorAll('#tree .node.op')].at(-1).click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })); 1"); await wait(400); assert.deepEqual(await names(), [], 'the trial operation is gone again');

  step('Holes without a tool: which one to get, added with one click');
  await search('Instant plan'); await until("!q('.aitask') && q('#modal .modal-foot')", 'plan'); await wait(400);
  assert.match(await run("q('#modal').innerText"), /HOLES? YOU HAVE NO TOOL FOR/); assert.doesNotMatch(await run("q('#modal').innerText"), /holes are left out/, 'said once');
  await shot('tools'); const had = (await names()).length;
  await run("(q('[data-buy].primary') || q('[data-buy]')).click(); 1"); await wait(800); await quiet();
  const now = await names(); assert.ok(now.length > had && now.some(n => /^(Drill|Bore) /.test(n)), 'operations for the holes: ' + now.join(', '));
  assert.ok(JSON.parse(await run("localStorage.getItem('datum.global')")).tools.length > 1, 'the new tool is in the library');

  step('Vise: added, drawn on the stock, saved with the setup, and removed');
  await open('/^Setup 1$/'); await until("q('[data-add=vise]')", 'setup panel'); await run("q('[data-add=vise]').click(); 1"); await until("q('[data-vise=grip]')", 'vise'); await quiet();
  const saved = () => run("JSON.parse(localStorage.getItem('datum.project.' + JSON.parse(localStorage.getItem('datum.projects')).active)).setups[0].vise");
  await run("(() => { const e = q('[data-vise=grip]'); e.value = '4'; e.dispatchEvent(new Event('change')); })(); 1"); await wait(1500); await quiet();
  assert.equal((await saved())?.grip, 4); assert.equal(await run("Boolean(q('[data-add=vise]'))"), false, 'one vise per setup'); await run("q('.fx-dot.vise').scrollIntoView({ block: 'center' }); 1"); await shot('vise');
  // a grip deeper than the vise allows is refused in words
  await run("(() => { const e = q('[data-vise=grip]'); e.value = '150'; e.dispatchEvent(new Event('change')); })(); 1"); await wait(1200); await quiet(); assert.ok(await run("Boolean(q('.fx-card .chk-line.bad'))"), 'too deep');
  await run("(() => { const e = q('[data-vise=grip]'); e.value = '4'; e.dispatchEvent(new Event('change')); })(); 1"); await wait(1200); await quiet();

  step('Setup sheet: drawing, picture, vise, tools and sizes on paper');
  await run("q('#quickPost').click(); 1"); await until("q('#pSheet')", 'post window'); await run("q('#pSheet').click(); 1"); await until('sheets.length', 'setup sheet');
  const sheet = await run('sheets[0]'); if (shots) fs.writeFileSync(path.join(shots, 'sheet.html'), sheet);
  assert.match(sheet, /data:image\/jpeg/); assert.match(sheet, /<svg class="plan"/); assert.match(sheet, /vise, jaws on the/); assert.match(sheet, /holding 4 mm/); assert.match(sheet, /Measured after cutting/); assert.match(sheet, /setup 1 of 1/); assert.match(sheet, /Pocket depth|Recess depth/); assert.doesNotMatch(sheet, /has not been simulated/, 'checked before printing'); assert.match(sheet, /\.nc</); assert.match(sheet, /G54/); for (const n of now) assert.ok(sheet.includes(n.replace('&', '&amp;')), n + ' is on the sheet');
  await run("q('#pCancel').click(); 1"); await open('/^Setup 1$/'); await until("q('#viseDel')", 'vise card'); await run("q('#viseDel').click(); 1"); await wait(1500); await quiet(); assert.equal(await saved(), null);

  assert.deepEqual(errors, []);
  console.log('Desktop feature tests passed'); app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
