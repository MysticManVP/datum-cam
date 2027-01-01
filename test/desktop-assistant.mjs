// Desktop test for the assistant (every change checked and reported), the work origin on stock or part, and the load graph.
// Runs the real app in a hidden Electron window with a throwaway profile and faked AI answers.
// Run: npx electron test/desktop-assistant.mjs [--shots=folder] (part of npm run test:desktop)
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
  const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'assistant' } });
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

  // a plate with a cut-out whose tab positions were saved as {x, y} by an older version, which left no tabs at all
  const T = [], q8 = [[0, 0, 0], [60, 0, 0], [60, 89, 0], [0, 89, 0]], up = p => [p[0], p[1], 12.7], quad = (a, b, c, d) => T.push([a, b, c], [a, c, d]);
  quad(...q8.map(up)); quad(q8[0], q8[3], q8[2], q8[1]); for (let i = 0; i < 4; i++) quad(q8[i], q8[(i + 1) % 4], up(q8[(i + 1) % 4]), up(q8[i]));
  const stl = Buffer.alloc(84 + T.length * 50); stl.writeUInt32LE(T.length, 80); T.forEach((t, i) => t.flat().forEach((v, k) => stl.writeFloatLE(v, 84 + i * 50 + 12 + k * 4)));
  const project = { stock: { mode: 'fixed', side: 2, top: 0, bottom: 0, fixed: [100, 120, 12.7], wcs: 'top-front-left' }, material: 'Aluminum 6061', chat: [], part: { name: 'plate.stl', units: 'mm', upAxis: 'Z', rotation: [0, 0, 0] },
    ops: [{ id: 'cutout', type: 'contour2d', name: 'Cut out', toolId: 'T1', feeds: { rpm: 14000, feed: 1100, plunge: 200, ramp: 350, coolant: 'off' }, feedsAuto: false, params: { side: 'outer only', stepdown: 2, bottom: -0.2, tabs: true, tabCount: 2, tabWidth: 10, tabHeight: 3, tabMode: 'picked', tabPoints: [{ x: 0, y: 44.5 }, { x: 60, y: 44.5 }] } }] };
  await openProject(Buffer.from(JSON.stringify({ format: 'datum-cam-project', version: 1, name: 'Plate', project, partData: 'data:application/octet-stream;base64,' + stl.toString('base64') })), 'Plate.datum.json');
  await until("/Cut out/.test(q('#tree').innerText)", 'project opened'); await settle(1500);
  const ops = saved + '.ops', op = `${ops}.find(o => o.id === 'cutout')`;
  assert.deepEqual(await run(op + '.params.tabPoints'), [[0, 44.5], [60, 44.5]], 'old tab positions are repaired');

  const last = "[...document.querySelectorAll('#chatLog .msg.ai')].at(-1)";
  const say = async (words, answers) => {
    await run(`window.prompts = []; window.fakeAI = b => { window.prompts.push(b.prompt); const a = ${answers}; return a[Math.min(window.prompts.length, a.length) - 1]; }; window.nAi = document.querySelectorAll('#chatLog .msg.ai').length; if (q('#chatPanel').classList.contains('hidden')) button('Assistant').click(); q('#chatText').value = ${JSON.stringify(words)}; q('#chatForm').requestSubmit()`);
    await until("document.querySelectorAll('#chatLog .msg.ai').length > window.nAi && !q('.aitask')", 'answer to: ' + words); await settle(1100); // (saving waits a moment)
    return { said: await run(last + '.innerText'), asked: await run('window.prompts.length') };
  };
  const act = a => JSON.stringify([{ reply: 'ok', asked: true, actions: a }]);
  let r;

  step('The assistant: a change is listed from the job itself, and the tabs are really there');
  r = await say('only use 2 tabs', act([{ action: 'update', id: 'cutout', params: { tabWidth: 8, tabPoints: [{ x: 0, y: 44.5 }, { x: 60, y: 44.5 }], tabMode: 'picked' } }]));
  assert.equal(r.asked, 1); assert.match(r.said, /✓ Cut out: Tab width 10 → 8/); assert.match(r.said, /leaves 2 tabs/); assert.doesNotMatch(r.said, /✗/);
  r = await say('use 5 tabs', act([{ action: 'update', id: 'cutout', params: { tabCount: 5 } }]));
  assert.match(r.said, /Tab count 2 → 5/); assert.match(r.said, /leaves 5 tabs/); assert.match(await run(op + '.params.tabMode'), /^auto/);

  step('The assistant: what does not work goes back once, with the reason');
  r = await say('stepdown 1.5 and conventional', JSON.stringify([
    { reply: 'Done!', asked: true, actions: [{ action: 'update', id: 'cutout', params: { stepDown: 1.5, direction: 'backwards' } }, { action: 'update', id: 'nope', params: {} }, { action: 'explode' }] },
    { reply: 'Fixed the names', asked: true, actions: [{ action: 'update', id: 'cutout', params: { stepdown: '1.5 mm', direction: 'Conventional' } }] }]));
  assert.equal(r.asked, 2); const again = await run('window.prompts[1]'); for (const re of [/no setting called “stepDown”/, /climb, conventional/, /no operation with id “nope”/, /can’t do “explode”/, /What really changed: nothing/]) assert.match(again, re);
  assert.match(r.said, /Max stepdown 2 → 1.5/); assert.match(r.said, /Cut direction climb → conventional/); assert.doesNotMatch(r.said, /✗/);
  assert.deepEqual(await run(`(p => [p.stepdown, p.direction])(${op}.params)`), [1.5, 'conventional']);

  step('The assistant: says so when nothing happened');
  r = await say('make it faster', JSON.stringify([{ reply: 'I made it faster!', asked: true, actions: [] }])); await shot('assistant-not-done');
  assert.equal(r.asked, 2); assert.match(r.said, /✗ Not done/);
  r = await say('make it blue', JSON.stringify([{ reply: 'That is not possible.', asked: true, actions: [], notDone: ['Colours can’t be changed'] }]));
  assert.equal(r.asked, 1); assert.match(r.said, /✗ Not done: Colours/);
  r = await say('what is climb milling?', JSON.stringify([{ reply: 'The cutter turns with the feed.', asked: false, actions: [] }])); assert.equal(r.asked, 1); assert.doesNotMatch(r.said, /✗|✓|Nothing/);
  r = await say('use the 99 mm cutter', JSON.stringify([{ reply: 'ok', asked: true, actions: [{ action: 'update', id: 'cutout', toolId: 'T99' }] }])); assert.match(r.said, /no tool “T99”/);

  step('The assistant: feeds, material, stock, new and deleted operations');
  r = await say('feed 900, stock 110 x 130, 7075, add facing', act([{ action: 'update', id: 'cutout', feeds: { feed: 900 } }, { action: 'setup', material: '7075', stock: { fixed: [110, 130, 12.7] } }, { action: 'add', op: { type: 'face', name: 'Skim', toolId: 'T1', params: { top: 13.2, bottom: 12.7 } } }]));
  assert.doesNotMatch(r.said, /✗ Not done: (Stock|Material)/); assert.match(r.said, /Feed 1100 → 900/); assert.match(r.said, /Stock size 110 × 130 × 12.7/); assert.match(r.said, /Added “Skim”/);
  assert.equal(await run(op + '.feeds.feed'), 900); assert.deepEqual(await run(saved + '.stock.fixed'), [110, 130, 12.7]); assert.match(await run(saved + '.material'), /7075/);
  r = await say('remove the facing', JSON.stringify([{ reply: 'ok', asked: true, actions: [{ action: 'delete', id: 'ID' }] }]).replace('"ID"', `${ops}.find(o => o.name === 'Skim').id`));
  assert.match(r.said, /Deleted “Skim”/); assert.equal(await run(ops + '.length'), 1);
  // the list is still there after opening the project again
  assert.match(await run(saved + ".chat.at(-1).extra"), /Deleted/);

  step('Tools are dragged into another order and the numbers follow');
  const lib = "JSON.parse(localStorage.getItem('datum.global')).tools", was = await run(lib + '.map(t => [t.id, t.number])'), used = await run(op + '.toolId');
  await run("click('#btnSettings'); click('#setTools')"); await until("q('[data-grip]')", 'tool library'); await settle(300);
  // real mouse input, in small steps: a faked drag once hid that the row could only move one place
  const ids = was.map(t => t[0]), n = ids.length, now = () => run(lib + '.map(t => [t.id, t.number])');
  const mid = (i, what = 'data-row') => run(`(() => { const e = q('[${what}="${i}"]'); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
  const drag = async (from, to, picture) => {
    wc.invalidate(); await wc.capturePage(); await settle(250); // a hidden window takes no mouse input until this view has been drawn
    await run("window.downs = 0; q('[data-grip]').closest('table').addEventListener('pointerdown', () => window.downs++, { once: true }); true");
    const a = await mid(from, 'data-grip'), b = await mid(to), y1 = b.y + Math.sign(b.y - a.y) * 6, mouse = (type, y, x = a.x) => wc.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, modifiers: type === 'mouseUp' ? [] : ['leftButtonDown'] });
    mouse('mouseMove', a.y); mouse('mouseDown', a.y);
    for (let s = 1; s <= 40; s++) { mouse('mouseMove', Math.round(a.y + (y1 - a.y) * s / 40), a.x + (s % 3) * 40); await settle(8); }
    if (picture) await shot(picture); mouse('mouseUp', y1); await settle(1100); assert.equal(await run('window.downs'), 1, 'the mouse reached the list');
  };
  const numbered = list => list.map((id, i) => [id, i + 1]);
  await drag(0, n - 1, 'tool-drag'); assert.deepEqual(await now(), numbered([...ids.slice(1), ids[0]]), 'from the top to the very bottom in one drag');
  await drag(n - 1, 0); assert.deepEqual(await now(), numbered(ids), 'and back to the top in one drag');
  await drag(1, 6); assert.deepEqual(await now(), numbered([ids[0], ...ids.slice(2, 7), ids[1], ...ids.slice(7)]), 'five places down'); await drag(6, 1); assert.deepEqual(await now(), numbered(ids));
  assert.equal(await run(op + '.toolId'), used, 'the operation keeps its cutter');
  await run(`q('[data-grip="2"]').focus(); for (const _ of [1, 2]) document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))`); await settle(1100);
  assert.deepEqual(await now(), numbered([ids[2], ids[0], ids[1], ...ids.slice(3)]), 'the keyboard works too'); await drag(0, 2);
  // a list that starts at 3 is put right with the button, and deleting a tool leaves no gap
  await run(`document.querySelectorAll('[data-k=number]').forEach((e, i) => { e.value = i + 3; e.onchange(); })`); await settle(1100); assert.equal((await now())[0][1], 3);
  await run("click('#tNumber')"); await settle(1100); assert.deepEqual(await now(), numbered(ids));
  const free = ids.findIndex((id, i) => i > 2 && id !== used); await run(`click('[data-del="${free}"]')`); await settle(1100); assert.deepEqual(await now(), numbered(ids.filter((_, i) => i !== free)), 'no gap after deleting');
  await run("click('#tDone')");

  step('Tools for the plan: suggested ones are ticked, and only ticked ones are used');
  await run("if (!q('#chatPanel').classList.contains('hidden')) click('#chatClose'); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))"); await until("q('#aTools')", 'plan dialog'); await until("/Suggested/.test(q('#aToolsNote').innerText)", 'suggestion');
  await run("click('#aTools')"); const ticked = "[...document.querySelectorAll('#aToolList [data-t]:checked')].map(c => c.dataset.t)", good = await run(ticked), all = await run("document.querySelectorAll('#aToolList [data-t]').length");
  console.log(`  suggested ${good.length} of ${all}`); assert.ok(good.length > 0 && good.length < all); await shot('tool-pick');
  await run("click('[data-pick=none]')"); assert.equal(await run("q('#aRun').disabled"), true, 'a plan needs a tool');
  await run(`q('[data-t=T1]').click()`); assert.deepEqual(await run(ticked), ['T1']); assert.match(await run("q('#aTools').innerText"), /1 of/);
  await run("window.prompts = []; window.fakeAI = b => { window.prompts.push(b.prompt); return { summary: 's', operations: [{ type: 'contour2d', name: 'Outline', toolId: 'T1', params: { bottom: 0 } }, { type: 'face', name: 'Other tool', toolId: 'T2', params: {} }] }; }; click('#aRun')");
  await until("!q('.aitask') && (/Toolpaths ready/.test(q('.modal-head')?.innerText || '') || q('.err-line'))", 'plan'); const planText = await run("q('#modal').innerText");
  assert.match(planText, /Other tool” was left out: it needs T2/); assert.deepEqual([...new Set(await run(ops + '.map(o => o.toolId)'))], ['T1']);
  const sent = await run('window.prompts[0]'); assert.match(sent, /other cutter\(s\) were left out on purpose/); assert.ok(sent.includes('"id":"T1"') && !sent.includes('"id":"T2"'), 'the AI only sees the picked tools');
  await run("click('#mClose')");

  step('What the assistant changes is not taken for a habit of the user');
  const outline = `${ops}.find(o => o.name === 'Outline')`, learnt = "JSON.parse(localStorage.getItem('datum.global')).learn";
  await say('3 finishing passes', JSON.stringify([{ reply: 'ok', asked: true, actions: [{ action: 'update', id: 'ID', params: { finishPasses: 3 } }] }]).replace('"ID"', `${outline}.id`));
  assert.equal(await run(outline + '.params.finishPasses'), 3);
  await run("click('#chatClose'); button('Post').click()"); await until("q('#pCancel')"); await run("click('#pCancel')"); await settle(1100); // (posting is when changes are counted)
  assert.doesNotMatch(JSON.stringify(await run(learnt)), /finishPasses/);

  step('Work origin on the stock or on the part');
  await run("click('#chatClose'); [...document.querySelectorAll('#tree .node')].find(n => /WCS/.test(n.innerText)).click()"); await until("q('.seg [data-on=part]')", 'origin switch');
  const post = async () => { await run("button('Post').click()"); await until("q('#pPreview')", 'post dialog'); await run("click('#pPreview')"); await until("/G1/.test(q('#pPrev').innerText)", 'program'); const code = await run("q('#pPrev').innerText"); await run("click('#pCancel')"); const xs = [...code.matchAll(/X(-?[\d.]+)/g)].map(m => +m[1]), ys = [...code.matchAll(/Y(-?[\d.]+)/g)].map(m => +m[1]); return [Math.min(...xs), Math.min(...ys)]; };
  const onStock = await post(); await run("click('.seg [data-on=part]')"); await settle(400); await shot('origin'); const onPart = await post();
  console.log('  program starts at', onStock, 'from the stock,', onPart, 'from the part');
  assert.ok(Math.abs(onStock[0] - onPart[0] - 25) < 0.01 && Math.abs(onStock[1] - onPart[1] - 20.5) < 0.01, 'moved by the gap between part and stock');
  assert.equal(await run(saved + '.stock.wcsOn'), 'part');
  await run("click('#zeroBtn')"); await until("q('.zero-grid')"); assert.match(await text(), /front-left corner of the finished part/); await shot('zero-dialog'); await run("click('#zDone')");

  step('Cutting load in the simulation');
  await run("button('Simulate All').click()"); await until("q('#simbar').classList.contains('on') && !q('#simbar').classList.contains('busy') && !q('#simLoad').classList.contains('hidden')", 'load strip');
  await run("q('#simSpeed').value = '100'; q('#simSpeed').dispatchEvent(new Event('change'))"); await settle(2500); await shot('load-strip');
  assert.match(await run("q('.load-num').innerText"), /\d+%/); assert.ok(parseFloat(await run("q('.load-now').style.left")) > 0);
  await run("click('#simLoad')"); await until("q('.load-big')"); await settle(400); await shot('load-big');
  await run("q('[aria-label=\"Zoom in\"]').click(); q('[aria-label=\"Zoom in\"]').click(); q('[aria-label=\"Zoom in\"]').click()"); assert.ok(await run("q('.load-scroll').scrollWidth > q('.load-scroll').clientWidth * 7"));
  await run("if (q('#simPlay')) { const s = q('.load-scroll'); s.scrollLeft = s.scrollWidth / 2; const b = s.getBoundingClientRect(); s.dispatchEvent(new MouseEvent('click', { clientX: b.left + 50, clientY: b.top + 50, bubbles: true })); }"); await settle(1500); await shot('load-zoomed');
  const slider = +(await run("q('#simSlider').value")); assert.ok(slider > 480 && slider < 540, 'clicking the graph moves the simulation there: ' + slider);
  await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); assert.equal(await run("!q('.load-big') && q('#simbar').classList.contains('on')"), true, 'Escape closes only the graph');

  step('The app never adds taps, also not after a restart');
  await wc.reload(); await settle(1500); await until("document.querySelector('#btnSettings')", 'the app again'); await settle(1500);
  assert.ok(!(await run(lib)).some(t => t.type === 'tap'), 'no taps added');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('desktop assistant test passed');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
