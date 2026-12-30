// Desktop workflow test for the job tools: Job review, undo / redo, search, GPU replay, Optimize,
// Compare AI plans, Test repairs and the Add Machine wizard. Runs the real app in a hidden Electron window with a throwaway profile.
// AI answers are faked inside the page, so no AI account is used.
// Run: npm run test:desktop
import { app, BrowserWindow } from 'electron';
import { startServer } from '../server/index.js';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { zipSync } from 'three/examples/jsm/libs/fflate.module.js';
import { exported, R0, at } from './machine-fixture.mjs';

app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-smoke-')));
app.whenReady().then(async () => {
  const port = await startServer(0);
  const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'smoke' } });
  const wc = win.webContents;
  const errors = [];
  wc.on('console-message', d => { if (d.level === 'error') { errors.push(d.message); console.error('page error:', d.message); } });
  // no usage or update lookups from a test
  wc.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/api/ai/usage*', 'http://127.0.0.1/api/update*'] }, (_d, cb) => cb({ cancel: true }));
  await win.loadURL(`http://127.0.0.1:${port}`);
  const run = s => wc.executeJavaScript(s);
  const until = async (expr, what = expr) => {
    for (let i = 0; i < 200; i++) { if (await run(`Boolean(${expr})`)) return; await new Promise(r => setTimeout(r, 150)); }
    throw new Error(`Timed out waiting for: ${what}`);
  };
  const step = msg => console.log('·', msg);
  const shots = (process.argv.find(a => a.startsWith('--shots=')) || '').slice(8); // folder for screenshots
  const shot = async name => { if (!shots) return; wc.invalidate(); await new Promise(r => setTimeout(r, 700)); await wc.capturePage(); await new Promise(r => setTimeout(r, 250)); fs.writeFileSync(path.join(shots, name + '.png'), (await wc.capturePage()).toPNG()); };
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
      return Promise.resolve(new Response(JSON.stringify({ type: 'done', json: window.fakeAI() }) + String.fromCharCode(10)));
    };
    true;`);

  step('Job review with no part');
  await run("click('#reviewJob')");
  assert.match(await run("q('.review').innerText"), /Import a part/);
  await run("click('#mClose'); button('Try the demo part').click()");
  await until("!button('Try the demo part') && button('Face')", 'demo part');
  await new Promise(r => setTimeout(r, 1200));

  step('Add a Face operation');
  await run("button('Face').click()");
  await until("q('#cycleTime').innerText.includes('Total cycle time')", 'face generated');
  await new Promise(r => setTimeout(r, 800));
  assert.equal(await run('opCount()'), 1);
  assert.equal(await run("q('#undoJob').disabled"), false, 'undo available');
  assert.match(await run("q('#jobMeter').innerText"), /JOB MONITOR/);

  step('GPU replay');
  await run("click('#replayBtn')");
  await until("q('.stock-film canvas')", 'replay dialog');
  assert.ok(await run("q('.stock-film canvas').width > 100"));
  const cut = await run(`(() => { const gl = q('.stock-film canvas').getContext('webgl2'), v = new Uint8Array(4);
    gl.readPixels(gl.drawingBufferWidth / 2, gl.drawingBufferHeight / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, v); return [...v]; })()`);
  assert.ok(cut[1] > 125, `replay shows cut (teal) stock in the middle, got ${cut}`);
  await run("q('.stock-film input').value = 4000; q('.stock-film input').dispatchEvent(new Event('input')); click('.stock-film header button')");
  await until("!q('.stock-film')", 'replay closed');

  step('Search');
  await run("click('#quickFind')");
  await run("q('.job-search input').value = 'optim'; q('.job-search input').dispatchEvent(new Event('input'))");
  assert.match(await run("q('.job-search .results').innerText"), /Optimize toolpaths/);
  await run("q('.job-search input').value = 'zzzz'; q('.job-search input').dispatchEvent(new Event('input'))");
  assert.match(await run("q('.job-search .results').innerText"), /No matches/);
  await run("q('.job-search').close()");

  step('Undo and redo');
  await run("click('#undoJob')");
  await until("opCount() === 0 && !q('#cycleTime').innerText.includes('Total cycle time')", 'undo removes Face');
  await new Promise(r => setTimeout(r, 600));
  assert.equal(await run("q('#redoJob').disabled"), false, 'redo available');
  await run("click('#redoJob')");
  await until('opCount() === 1', 'redo brings Face back');
  await until("q('#cycleTime').innerText.includes('Total cycle time')", 'face regenerated');
  await new Promise(r => setTimeout(r, 800));

  step('Generate all shows the finished result by itself');
  const ready = "q('#simbar').classList.contains('on') && !q('#simbar').classList.contains('busy')";
  assert.equal(await run("q('#simbar').classList.contains('on')"), false);
  await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }))");
  await until(ready + " && q('#simSlider').value === '1000'", 'result shown'); // the view goes to the end just after the bar is ready
  assert.equal(await run("q('#simTitle').textContent"), 'Result: all operations');
  assert.equal(await run("q('#simFound').textContent"), '1 to check'); // faced only: the rest of the part is still in the stock
  assert.deepEqual(await run("[q('#simSlider').value, q('#simCmp').checked, q('#simPaths').checked, !!q('#modal').innerHTML, q('#reviewJob').dataset.ready]"), ['1000', true, false, false, 'true'], 'at the end, coloured, no lines or pop-ups in the way');
  // play, pause, and straight back to the result
  await run("click('#simPlay')"); await until("+q('#simSlider').value > 0 && +q('#simSlider').value < 900 && /Simulating/.test(q('#simTitle').textContent)", 'playing');
  await run("click('#simPlay')"); await new Promise(r => setTimeout(r, 500));
  const paused = await run("q('#simTime').textContent"); await new Promise(r => setTimeout(r, 400));
  assert.equal(await run("q('#simTime').textContent"), paused, 'stays paused');
  await run("click('#simResult')"); await until("q('#simSlider').value === '1000' && /^Result/.test(q('#simTitle').textContent)", 'back at the result');
  await run("q('#simSlider').value = 400; q('#simSlider').dispatchEvent(new Event('input')); q('#simSlider').dispatchEvent(new Event('change')); q('#simCmp').click()");
  await until("q('#simSlider').value === '400' && !q('#simCmp').checked", 'slider');
  await run("click('#simResume')"); await until("q('#rsOk')", 'restart file from the middle'); await run("click('#rsNo')");

  step('Tool length sensor: settings, guides, program and restart file');
  await run("window.saved = null; window.realUrl = URL.createObjectURL; URL.createObjectURL = b => { if (b.type === 'text/plain') b.text().then(t => window.saved = t); return realUrl.call(URL, b); }; true");
  const pick = (sel, v) => run(`q('${sel}').value = '${v}'; q('${sel}').dispatchEvent(new Event('change'))`);
  await run("click('#quickPost')"); await until("q('#pTc')", 'post dialog');
  await pick('#pPost', 'grblHAL'); await pick('#pTc', 'sensor');
  await run("click('#pGuide')"); await until("/EVERY JOB/.test(q('.modal-body').textContent) && /\\$341=3/.test(q('.modal-body').textContent)", 'sensor guide'); await shot('sensor-guide'); await run("click('#gdOk')");
  await until("q('#pPauseGuide')", 'back in the post dialog'); await run("click('#pPauseGuide')"); await until("/PAUSE BUTTON/.test(q('.modal-body').textContent)", 'pause guide'); await shot('pause-guide'); await run("click('#gdOk')");
  await until("q('#pTc')?.value === 'sensor'", 'choice kept'); await run("click('#pPreview')"); await until("/M30/.test(q('#pPrev').textContent)", 'program');
  const prog = await run("q('#pPrev').textContent"); await shot('post-sensor');
  assert.match(prog, /height check[\s\S]*M0[\s\S]*G49\nG10 L20 P1 Z\S+\n[\s\S]*M61 Q0[\s\S]*T1 M6\n\$TLR\nG49/); assert.match(prog, /^G53 G0 Z-3$/m); assert.doesNotMatch(prog, /^G53 G0 Z0$/m);
  assert.equal(await run("document.querySelectorAll('#pCheck .bad').length"), 0, await run("q('#pCheck').textContent"));
  await run("click('#pCancel'); click('#simResume')"); await until("q('#rsStart')", 'restart asks what happened');
  assert.match(await run("q('#rsTool').textContent"), /set Z zero again/); await shot('restart');
  await pick('#rsStart', 'keep'); assert.match(await run("q('#rsTool').textContent"), /Don.t set zero again/);
  await run("click('#rsOk')"); await until('window.saved', 'restart file'); const again = await run('window.saved');
  assert.match(again, /M61 Q0[\s\S]*T1 M6/); assert.doesNotMatch(again, /G10|TLR/); assert.match(again, /M30\s*$/);
  await run("click('#quickPost')"); await until("q('#pTc')"); await pick('#pTc', 'pause'); await run("click('#pPreview')"); await until("/M30/.test(q('#pPrev').textContent)");
  await run("click('#pCancel'); URL.createObjectURL = realUrl; true");

  step('The result follows edits, and closes when nothing is left');
  await run("button('Drill').click()");
  await until("/Updating/.test(q('#simTitle').textContent)", 'worked out again after adding a hole');
  await until(ready + " && /^Result/.test(q('#simTitle').textContent)", 'new result');

  step('Every operation in its own file');
  await run("window.showDirectoryPicker = async () => { const d = await navigator.storage.getDirectory(); return d; }; click('#quickPost')");
  await until("q('#pEach')"); await run("click('#pEach')");
  const saved = "[...document.querySelectorAll('.toast')].some(t => /^Saved 2 operations and a run-order sheet/.test(t.textContent))";
  await until(saved, 'files saved');
  const read = `(async () => { const out = {}; for await (const [d, h] of (await navigator.storage.getDirectory()).entries()) { out[d] = {}; for await (const [n, f] of h.entries()) out[d][n] = await (await f.getFile()).text(); } return out; })()`;
  let sets = await run(read);
  const [folder] = Object.keys(sets), names = Object.keys(sets[folder]).sort(), job = folder.replace(/_G-code$/, '');
  console.log('  ', folder, names.join(' '));
  assert.deepEqual(names.map(n => n.slice(job.length)), ['_00_run-order.txt', '_01_Face_T1_6mm-flat.nc', '_02_Drill_T6_5mm-drill.nc']);
  for (const n of names.slice(1)) {
    const g = sets[folder][n].split('\n').filter(l => l && !l.startsWith('('));
    const s = g.findIndex(l => /M3$/.test(l));
    assert.ok(/^G53 G0 Z-?\d/.test(g[s - 1]) && /^G4 P/.test(g[s + 1]) && /^G0 X\S+ Y\S+$/.test(g[s + 2]), n + ' starts safely by itself');
    assert.equal(g.filter(l => l === 'M30').length, 1);
  }
  await run("document.querySelectorAll('.toast').forEach(t => t.remove()); click('#pEach')"); await until(saved, 'saved again');
  sets = await run(read); assert.deepEqual(Object.keys(sets).sort(), [folder, folder + '_2'], 'a new folder each time, never mixed');
  // no folder access: one ZIP
  await run(`window.showDirectoryPicker = () => Promise.reject(new DOMException('no', 'NotAllowedError')); window.zipped = null;
    HTMLAnchorElement.prototype.click = function () { window.zipped = this.download; }; click('#pEach')`);
  await until('window.zipped', 'ZIP'); assert.equal(await run('window.zipped'), folder + '.zip');
  await run("delete HTMLAnchorElement.prototype.click; click('#pCancel'); click('#simClose'); click('#undoJob')");
  await until("document.querySelectorAll('.tl-chip').length === 1 && q('#cycleTime').innerText.includes('1/1 ops')", 'hole removed again');
  await new Promise(r => setTimeout(r, 1000));

  step('Simulate all: Job review turns ready');
  assert.equal(await run("q('#reviewJob').dataset.ready"), 'false');
  await run("q('#simSpeed').value = 500; button('Simulate all operations').click()");
  await until("q('#reviewJob').dataset.ready === 'true' || /conflicts/.test(q('#reviewJob').title)", 'simulation finished');
  assert.equal(await run("q('#reviewJob').dataset.ready"), 'true', await run("q('#reviewJob').title"));
  await run("if (q('#mClose')) click('#mClose'); click('#simClose')");

  step('Optimize (no AI)');
  await run("click('#optimize')");
  await until("q('.lab-dialog')", 'Strategy Lab dialog');
  console.log(await run("q('.lab-dialog').innerText.slice(0, 400)"));
  assert.ok(await run("document.querySelectorAll('.lab-dialog article button:enabled').length >= 3"));
  assert.equal(await run('window.aiCalls'), 0, 'Optimize uses no AI');
  await run("click('.lab-dialog header button')"); // Keep original
  await until("!q('.aitask')", 'lab closed');
  assert.equal(await run("q('#reviewJob').dataset.ready"), 'true', 'original job and its simulation are kept');

  // the demo's through hole: the drill tip goes 2 mm below the part, which must not lock the user out of the plans,
  // and an AI that gives the clearance height as an absolute Z (95 on a 100 mm machine) must not leave the travel
  step('Compare AI plans that drill through the part');
  await run(`window.fakeAI = () => ({ plans: [0, 45, 90].map(angle => ({ summary: 'Face and drill', operations: [
      { type: 'face', name: 'Face', toolId: 'T1', params: { angle, clearance: 95 } }, { type: 'drill', name: 'Drill through', toolId: 'T6', params: {} }] })) });
    click('#aiVariants')`);
  await until("q('#aRun')", 'plan dialog');
  await run("click('#aRun')");
  await until("q('.lab-dialog') || q('.err-line')", 'comparison with a through hole');
  console.log('  envelope:', await run("q('#envCheck').innerText"), '| cards:', await run("[...document.querySelectorAll('.lab-dialog article > p:first-of-type')].map(p => p.innerText).join(' / ')"));
  assert.equal(await run("document.querySelectorAll('.lab-dialog article button:enabled').length"), 3, 'every plan can be chosen');
  assert.doesNotMatch(await run("q('#envCheck').innerText"), /Outside/, 'stays inside the machine travel');
  assert.match(await run("q('#envCheck').innerText"), /2\.0 mm below/, 'says it cuts below the part');
  await run("click('.lab-dialog header button')");
  await until("!q('.aitask')", 'lab closed');

  step('A plan with a real problem can still be picked, and the app stays usable');
  await run(`window.fakeAI = () => ({ plans: [0, 45, 90].map(angle => ({ summary: 'Too deep', operations: [{ type: 'face', name: 'Deep face', toolId: 'T1', params: { angle, bottom: 12 } }] })) });
    click('#aiVariants')`);
  await until("q('#aRun')", 'plan dialog');
  await run("click('#aRun')");
  await until("q('.lab-dialog')", 'comparison with conflicts');
  assert.equal(await run("q('.lab-dialog article button').innerText"), 'Use anyway');
  await run("click('.lab-dialog article button')");
  await until("q('.review') && !q('.aitask')", 'review after picking it');
  await run("click('#mClose')");
  assert.equal(await run("q('.tl-chip').innerText.includes('Deep face')"), true, 'the plan was applied');
  await run("click('#undoJob')");
  await until("!q('#timeline').innerText.includes('Deep face')", 'undo still works afterwards');
  await until("q('#cycleTime').innerText.includes('Total cycle time')", 'previous job regenerated');
  await new Promise(r => setTimeout(r, 1000));

  step('Compare AI plans (faked AI)');
  await run(`window.fakeAI = () => ({ plans: [0, 45, 90].map(angle => ({ summary: 'Face at ' + angle, operations: [{ type: 'face', name: 'Face ' + angle, toolId: 'T1', params: { angle } }] })) });
    click('#aiVariants')`);
  await until("q('#aVariants')?.value === '3'", 'plan dialog preset to compare');
  await run("click('#aRun')");
  await until("q('.lab-dialog') || q('.err-line')", 'comparison');
  console.log(await run("q('.lab-dialog, .err-line').innerText.slice(0, 300)"));
  assert.equal(await run("document.querySelectorAll('.lab-dialog article button:enabled').length"), 3);
  await run("q('.lab-dialog article:nth-child(2) button').click()"); // the 45° option
  await until("q('.review')", 'review opens after choosing');
  assert.equal(await run("JSON.parse(localStorage.getItem('datum.project.' + JSON.parse(localStorage.getItem('datum.projects')).active)).ops[0].name"), 'Face 45');
  assert.equal(await run("q('#reviewJob').dataset.ready"), 'true', 'chosen option keeps its simulation');
  await run("click('#mClose')");

  step('Test repairs (faked AI)');
  await run(`const id = JSON.parse(localStorage.getItem('datum.project.' + JSON.parse(localStorage.getItem('datum.projects')).active)).ops[0].id;
    window.aiCalls = 0;
    window.fakeAI = () => ({ reply: 'Set the face bottom', actions: [{ action: 'update', id, params: { bottom: window.aiCalls === 1 ? 12 : 20 } }] });
    q('#chatText').value = 'Change the face bottom'; q('#chatForm').requestSubmit();`);
  await new Promise(r => setTimeout(r, 2500)); // chat edit cuts too deep, then regenerates
  await run("click('#repair')");
  await until("q('#cYes')", 'repair confirmation');
  await run("click('#cYes')");
  await until("q('.lab-dialog')", 'repair results');
  console.log(await run("q('.lab-dialog').innerText.slice(0, 500)"));
  assert.equal(await run('window.aiCalls'), 2, 'one chat edit and one repair request');
  assert.equal(await run("q('.lab-dialog article button').innerText"), 'Use anyway', 'current job is marked as having a problem');
  assert.equal(await run("q('.lab-dialog article:nth-child(2) button').innerText"), 'Use this option', 'the repair is clean');
  await run("click('.lab-dialog article:nth-child(2) button')");
  await until("q('.review')", 'review after repair');

  step('Add Machine wizard: import, AI edits (faked), motion, save');
  await run("if (q('#mClose')) click('#mClose')");
  const bytes = Buffer.from(zipSync(exported(R0.yUp))).toString('base64');
  const drop = () => run(`(() => { const b = Uint8Array.from(atob('${bytes}'), c => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([b], 'Test CNC.datummachine'));
    q('.viewport-wrap').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
  const machine = () => run("JSON.parse(localStorage.getItem('datum.global')).machine");
  const before = await machine(), opsBefore = await run('opCount()');
  await drop(); await until("q('.mwiz-tree')", 'machine imported');
  assert.match(await run("q('.mwiz-tree').innerText"), /Z Axis[\s\S]*Enclosure/);
  await run("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))");
  assert.equal(await run('opCount()'), opsBefore, 'shortcuts do not reach the job');
  await run("click('.mwiz [data-a=close]')"); await until("!q('.mwiz')");
  assert.deepEqual(await machine(), before, 'closing without saving changes nothing');
  await drop(); await until("q('.mwiz-tree')");
  await run(`window.fakeAI = () => ({ reply: 'Done <b>x</b>', actions: [{ action: 'look', parts: [${at('Table:1')}], opacity: 40, button: true }, { action: 'set', field: 'spoilboard', value: 18 }, { action: 'set', field: 'controller', value: 'grblHAL' }, { action: 'set', field: 'xTravel', value: 280 }] });
    q('.mwiz textarea').value = 'table 40%, 18 mm board'; q('.mwiz form').requestSubmit()`);
  await until("/Spoilboard 18 mm/.test(q('.mwiz-log').innerText)", 'AI edits applied');
  assert.equal(await run("q('.mwiz-log b')"), null, 'AI text is shown as text');
  await run("button('3. Motion').click()");
  assert.match(await run("q('.mwiz-axis[data-x=x]').innerText"), /280 mm[\s\S]*set by you/);
  await run("button('5. Check').click(); button('Save machine').click()"); await until("!q('.mwiz')", 'saved');
  const m = await machine();
  assert.deepEqual([m.envelope.max[0] - m.envelope.min[0], m.envelope.max[1] - m.envelope.min[1], m.envelope.max[2] - m.envelope.min[2]].map(Math.round), [280, 400, 100]);
  assert.equal(m.limits.controller, 'grblHAL'); assert.equal(m.tableZ, 868); assert.equal(m.ai, null);
  assert.deepEqual(await run("[...document.querySelectorAll('.machine-part')].map(b => b.textContent)"), ['Panels', 'Table']);
  // Machine setup shows heights from the top of the bed in the model (850), not from the floor
  await run("q('#ribbon [data-t=Setup]').click(); button('Machine').click()"); await until("q('#mWizard')");
  const field = k => run(`q('#modal [data-k="${k}"]').value`);
  assert.deepEqual([await field('tableZ'), await field('env.min.2'), await field('env.max.2')], ['18', '50', '150']);
  await run(`q('#modal [data-k="tableZ"]').value = '12.7'; click('#mSave')`);
  let after = await machine();
  assert.deepEqual([after.tableZ, after.cad.spoilboard, after.envelope], [862.7, 12.7, m.envelope], 'only the spoilboard changed');
  await run(`window.fakeAI = () => ({ machineName: 'Named by AI', travel: { x: 1, y: 2, z: 3 }, suggestedLimits: { maxFeedXY: 4321 } }); q('#ribbon [data-t=Setup]').click(); button('Machine').click(); q('#mDesc').value = 'my cnc'; click('#mDescribe')`);
  await until("!q('.aitask') && q('#mWizard')", 'AI limits for a CAD machine'); after = await machine();
  assert.deepEqual([after.tableZ, after.envelope, after.limits.maxFeedXY], [862.7, m.envelope, 4321], 'the AI sets limits but keeps the measured travel and bed');
  await run("click('#mCancel')");
  await run("click('.machine-part')"); assert.equal(await run("q('.machine-part').classList.contains('off')"), true);
  await new Promise(r => setTimeout(r, 700)); await wc.reload(); await new Promise(r => setTimeout(r, 1500));
  await until("document.querySelector('#undoJob')?.onclick && document.querySelectorAll('.machine-part').length === 2", 'machine is back after a restart');
  assert.equal(await run("document.querySelector('.machine-part').classList.contains('off')"), true, 'and remembers what was hidden');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('desktop smoke test passed');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
