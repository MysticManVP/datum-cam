// Desktop test for several sides: simulating a later setup starts from the stock the earlier ones left.
// Runs the real app in a hidden Electron window with a throwaway profile. No AI is used (the instant plan).
// Run: npx electron test/desktop-sides.mjs [--shots=folder]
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

app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-sides-')));
app.whenReady().then(async () => {
  const port = await startServer(0);
  const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'sides' } });
  const wc = win.webContents;
  const errors = [];
  wc.on('console-message', d => { if (d.level === 'error') { errors.push(d.message); console.error('page error:', d.message); } });
  // no usage or update lookups from a test
  wc.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/api/ai/usage*', 'http://127.0.0.1/api/update*'] }, (_d, cb) => cb({ cancel: true }));
  await win.loadURL(`http://127.0.0.1:${port}`);
  const run = s => wc.executeJavaScript(s);
  const until = async (expr, what = expr) => {
    for (let i = 0; i < 600; i++) { if (await run(`Boolean(${expr})`)) return; await new Promise(r => setTimeout(r, 150)); }
    console.log('on screen:', await run("[...document.querySelectorAll('.aitask, #modal, dialog, .toast')].map(e => e.innerText).join(' || ').slice(0, 900)")); throw new Error(`Timed out waiting for: ${what}`);
  };
  const step = msg => console.log('·', msg);
  const shots = (process.argv.find(a => a.startsWith('--shots=')) || '').slice(8); // folder for screenshots
  const shot = async name => { if (!shots) return; await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'); wc.invalidate(); await new Promise(r => setTimeout(r, 900)); await wc.capturePage(); await new Promise(r => setTimeout(r, 250)); fs.writeFileSync(path.join(shots, name + '.png'), (await wc.capturePage()).toPNG()); };
  await until("document.querySelector('#reviewJob')?.onclick");
  await run("localStorage.setItem('datum.cliPrompt.off', '1'); window.q = s => document.querySelector(s); window.click = s => q(s).click(); window.seen = []; new MutationObserver(l => l.forEach(m => m.addedNodes.forEach(n => window.seen.push(n.textContent)))).observe(q('#toasts'), { childList: true }); true");
  const drop = (buf, name) => run(`(() => { const b = Uint8Array.from(atob('${buf.toString('base64')}'), c => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([b], '${name}')); q('.viewport-wrap').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
  const search = words => run(`click('#quickFind'); (() => { const i = q('.job-search[open] input'); i.value = ${JSON.stringify(words)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })()`);
  const settle = ms => new Promise(r => setTimeout(r, ms));
  const toSetup = async name => { await run(`[...document.querySelectorAll('#tree .nm')].find(e => e.textContent === ${JSON.stringify(name)}).parentElement.click()`); await until(`q('#tree .active-setup .nm')?.textContent === ${JSON.stringify(name)}`); await until("!/Generating/.test(q('#status').textContent)"); await settle(1200); };
  // simulate the setup on screen; returns what the toasts said
  const simulate = async () => {
    await run("if (q('#simbar').classList.contains('on')) click('#simClose'); window.seen = []; click('#simPlay')");
    await until("q('#simbar').classList.contains('on') && !q('#simbar').classList.contains('busy') && /No problems|problem|check/.test(q('#simFound').textContent)", 'simulation');
    await settle(800); return { said: (await run('window.seen')).join(' | '), found: await run("q('#simFound').textContent") };
  };

  let r;
  if (!process.argv.includes('--second')) { // --second: only the second half
  step('Plan both sides of a plate with a pocket on each');
  await drop(twoSided(), 'plate.stl'); await until("/plate/.test(q('#tree').innerText)", 'part'); await settle(1200);
  await search('Can I make this part'); await until("q('#pcSides')", 'the check'); await run("click('#pcSides')"); await until("q('#sdOk')"); await run("click('#sdOk')"); await until("q('#aSides')", 'plan dialog');
  await run("q('#aVariants').value = '0'; q('#aVariants').dispatchEvent(new Event('change')); click('#aRun')");
  await until("!q('.aitask') && q('#saOk')", 'both sides planned'); await run("click('#saOk')"); await settle(1000);

  step('Side 1 starts from a full block');
  await toSetup('1 Top'); r = await simulate(); console.log(r); assert.doesNotMatch(r.said, /Starting from/); await shot('1-side-1');

  step('Side 2 starts from what side 1 left');
  await toSetup('2 Bottom'); r = await simulate(); console.log(r); assert.match(r.said, /Starting from what 1 Top left/); assert.doesNotMatch(r.said, /no toolpath|quarter turn/);
  await run("click('#simResult')"); await settle(1500); await shot('2-side-2');
  await run("click('#simFound')"); await settle(500); const report = await run("q('#modal').innerText"); console.log(report.replace(/\n+/g, ' | ').slice(0, 600)); assert.doesNotMatch(report, /gouge|into the part/i); await run("q('#mClose')?.click(); click('#simClose')");

  step('An operation on side 1 without a toolpath is mentioned');
  await toSetup('1 Top'); await run("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Drill').click()"); await settle(2500);
  await toSetup('2 Bottom'); r = await simulate(); console.log(r); assert.match(r.said, /Starting from what 1 Top left/); assert.match(r.said, /1 Top: some operations have no toolpath/);

  }

  step('Turning the part over by hand turns the block over with it');
  const setups = () => run("(() => { const p = JSON.parse(localStorage.getItem('datum.projects')); return JSON.parse(localStorage.getItem('datum.project.' + p.active)).setups; })()");
  const field = (sel, v) => run(`(() => { const e = q('${sel}'); if (e.type === 'checkbox') e.checked = ${JSON.stringify(v)}; else e.value = ${JSON.stringify(v)}; for (const n of ['input', 'change']) e.dispatchEvent(new Event(n, { bubbles: true })); })()`);
  const menu = async name => { await toSetup(name); if (!(await run("!!q('.setup-body')"))) await toSetup(name); await until("q('.setup-body')", 'setup menu'); }; // (a setup opens on the operation that was selected last)
  const button = text => run(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)}).click()`);
  await run("click('#simClose')").catch(() => {}); await run("click('#ptabAdd')"); await settle(800);
  await drop(twoSided(), 'plate2.stl'); await until("/plate2/.test(q('#tree').innerText)", 'part'); await settle(1200);
  await run("click('[data-mode=fixed]')"); await settle(400); for (const [id, v] of [['#sW', '120'], ['#sL', '80'], ['#sH', '25'], ['#sTop', '1']]) { await field(id, v); await settle(300); }
  await run("click('[data-at=\"left,center\"]')"); await settle(1500); const one = (await setups())[0].stock;
  const instant = async () => { await search('Instant plan'); await until("q('.aitask')", 'plan started'); await until("!q('.aitask')", 'plan'); await settle(1500); await run("q('#modal .primary')?.click()"); await settle(800); };
  await instant(); assert.ok((await setups())[0].ops.some(o => o.type === 'contour2d'), 'side 1 cuts the outside');
  await button('Add setup'); await until("/Setup 2/.test(q('#tree .active-setup')?.innerText)", 'setup 2'); await until("window.__still || true"); await settle(2500); await shot('3-new-setup');
  await run("click('[data-turn=\"y,180\"]')"); await settle(3000); await shot('4-flipped');
  let su = (await setups())[1]; console.log(JSON.stringify(su.stock)); assert.deepEqual(su.stock.fixed, [120, 80, 25]); assert.ok(Math.abs(su.stock.top - 9) < 1e-3, 'the 9 mm that was under the part is on top now: ' + su.stock.top);
  assert.ok(Math.abs(su.stock.at[0] - (120 - 60 - one.at[0])) < 1e-3, 'and the part is near the other end'); assert.match(await run("q('.setup-body').innerText"), /same block as Setup 1/i);

  step('Side 2 is planned from what is left');
  await instant(); su = (await setups())[1]; const names = su.ops.map(o => o.type + ' ' + o.name); console.log(names); assert.ok(names.some(n => /^face/.test(n))); assert.ok(!names.some(n => /^contour2d/.test(n)), 'the outside is not cut again');
  await run("q('#simClose')?.click()"); r = await simulate(); console.log(r); assert.match(r.said, /Starting from what Setup 1 left/); await run("click('#simClose')");

  step('Loose stock can be left out');
  await menu('Setup 2'); await run("window.seen = []; q('#sOnly').click()"); await until("window.seen.some(t => /Nothing is loose|Left out the tabs and loose stock/.test(t))", 'loose stock'); await settle(2500);
  let last = (await run('window.seen')).join(' | '); console.log(last.slice(-300)); assert.match(last, /Nothing is loose/, 'the 9 mm web still holds it'); assert.equal((await setups())[1].stock.only, undefined);
  await menu('Setup 1'); await field('#sH', '17'); await settle(400); await field('#sTop', '1'); await settle(400); await instant(); // 1 mm left below, cut right through next
  await run(`(() => { const o = [...document.querySelectorAll('#tree .nm, #tree .op')].find(e => /Cut out/.test(e.textContent)); o.click(); })()`); await settle(500);
  await run("[...document.querySelectorAll('.tab')].find(t => t.dataset.t === 'Heights')?.click()"); await settle(300);
  await run(`(() => { const l = [...document.querySelectorAll('.props-body label')].find(e => /^Bottom/.test(e.textContent)); const i = l.nextElementSibling.querySelector('input') || l.nextElementSibling; i.value = '-1.5'; i.dispatchEvent(new Event('change', { bubbles: true })); })()`); await settle(9000);
  const cut = (await setups())[0].ops.find(o => /Cut out/.test(o.name)); console.log('tabs in setup 1:', cut?.params.tabs, cut?.params.tabCount, cut?.params.tabHeight); assert.equal(cut?.params.tabs, true, 'tabs hold the part in setup 1');
  await menu('Setup 2'); await settle(1500); await run("window.seen = []; q('#sOnly').click()"); await until("window.seen.some(t => /Nothing is loose|Left out the tabs and loose stock/.test(t))", 'loose stock'); await settle(3000);
  su = (await setups())[1]; console.log(await run('window.seen'), JSON.stringify(su.stock)); assert.equal(su.stock.only, true); assert.deepEqual(su.stock.fixed.slice(0, 2), [60, 40], 'only the part is left, to size'); await shot('6-only-part');
  await run("q('#sOnly').click()"); await settle(1500); assert.deepEqual((await setups())[1].stock.fixed, [120, 80, 17], 'and back');

  step('Each setup has its own program name, and the preview is there right away');
  const programs = [];
  for (const n of ['Setup 1', 'Setup 2']) { await menu(n); await run("click('#quickPost')"); await until("/G5[45]/.test(q('#pPrev')?.innerText || '')", 'preview'); programs.push(await run("q('#pName').placeholder")); { const c = await run("q('#pCheck').innerText"); assert.match(c, /Looks good|⚠/); assert.doesNotMatch(c, /✗/); } await run("click('#mClose')"); }
  console.log(programs); assert.notEqual(programs[0], programs[1]); assert.match(programs[1], /Setup 2$/);

  step('Flip with pins, checked first, and without');
  await toSetup('Setup 1'); await button('Add flipped setup'); await until("q('#fPins')", 'flip dialog'); assert.equal(await run("q('#fPins').checked"), false, 'pins are optional'); assert.equal(await run("q('#fOk').disabled"), false);
  await field('#fPins', true); assert.equal(await run("q('#fOk').disabled"), true); await field('#fDepth', '3'); await field('#fOwn', '4, 6, 20'); await settle(300);
  const pinText = await run("q('#fCheck').innerText"); console.log(pinText.replace(/\n+/g, ' | ')); await shot('5-pins'); assert.match(pinText, /fits/); assert.match(pinText, /20 mm doesn’t fit/);
  await run("click('#fOk')"); await until("q('#flClose')", 'flipped setup'); await run("click('#flClose')"); await settle(2500);
  let all = await setups(); assert.match(all[0].ops[0].name, /^Pin holes/); assert.equal(all.length, 3); assert.ok(all[2].flipped); assert.ok(Math.abs(all[2].stock.top - 1) < 1e-3);
  await toSetup('Setup 1'); assert.ok(await run("!/err/.test(q('#tree .op .st, #tree .st')?.className || '')"), 'the pin holes have a toolpath');
  await button('Add flipped setup'); await until("q('#fPins')"); assert.equal(await run("q('#fPins').checked"), true, 'remembered'); await field('#fPins', false); await run("click('#fOk')"); await until("q('#flClose')", 'flipped without pins'); await run("click('#flClose')"); await settle(1500);
  all = await setups(); assert.equal(all.length, 4); assert.equal(all[0].ops.filter(o => /^Pin holes/.test(o.name)).length, 1, 'no more pin holes');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('desktop sides test passed');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
