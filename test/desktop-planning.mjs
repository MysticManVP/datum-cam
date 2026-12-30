// Desktop test for planning: "Can I make this?", a part cut from two sides, the instant plan without AI, exact STEP sizes and
// learning from edits, notes and picks. Runs the real app in a hidden Electron window with a throwaway profile and faked AI answers.
// Run: npx electron test/desktop-planning.mjs (part of npm run test:desktop)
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
  const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'planning' } });
  const wc = win.webContents;
  const errors = [];
  wc.on('console-message', d => { if (d.level === 'error') { errors.push(d.message); console.error('page error:', d.message); } });
  // no usage or update lookups from a test
  wc.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/api/ai/usage*', 'http://127.0.0.1/api/update*'] }, (_d, cb) => cb({ cancel: true }));
  await win.loadURL(`http://127.0.0.1:${port}`);
  const run = s => wc.executeJavaScript(s);
  const until = async (expr, what = expr, tries = 200) => {
    for (let i = 0; i < tries; i++) { if (await run(`Boolean(${expr})`)) return; await new Promise(r => setTimeout(r, 150)); }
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

  const drop = (buf, name) => run(`(() => { const b = Uint8Array.from(atob('${buf.toString('base64')}'), c => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([b], '${name}')); q('.viewport-wrap').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
  const saved = "JSON.parse(localStorage.getItem('datum.project.' + JSON.parse(localStorage.getItem('datum.projects')).active))", learned = "JSON.parse(localStorage.getItem('datum.global')).learn";
  const search = words => run(`click('#quickFind'); (() => { const i = q('.job-search[open] input'); i.value = ${JSON.stringify(words)}; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })()`);
  const text = () => run("q('#modal').innerText"), settle = ms => new Promise(r => setTimeout(r, ms));
  // a plan is generated and simulated for real: about 30 s each on a PC without a graphics card, so it gets 3 min
  const planned = async () => { await until("q('.lab-dialog') || !q('.aitask') && (/Toolpaths ready|planned/.test(q('.modal-head')?.innerText || '') || q('.err-line'))", 'plan', 1200); return text(); };

  step('Can I make this? A plate with a pocket on each side');
  await drop(twoSided(), 'plate.stl'); await until("/plate/.test(q('#tree').innerText)", 'part'); await settle(1200);
  await search('Can I make this part'); await until("q('.verdict')", 'the check');
  let t = await text(); console.log(t.replace(/\n+/g, ' | ').slice(0, 700));
  assert.match(t, /Needs 2 sides: top, bottom/); assert.match(t, /Sharp inside corners/); await shot('1-can-i-make-this');

  step('Plan the sides, then the instant plan for both');
  await run("click('#pcSides')"); await until("q('#sdOk')"); await shot('2-sides'); await run("click('#sdOk')"); await until("q('#aSides')", 'plan dialog');
  let p = await run(saved); assert.deepEqual(p.setups.map(s => [s.name, s.workOffset, s.side.id, s.side.floor]), [['1 Top', 'G54', 'top', null], ['2 Bottom', 'G55', 'bottom', 10]], JSON.stringify(p.setups.map(s => s.side)));
  assert.deepEqual(p.setups[1].rotation.map(v => v % 360).filter(v => v).every(v => v === 180), true, String(p.setups[1].rotation)); assert.match(p.setups[1].side.note, /outside walls and the through holes/);
  await until("/cutters|make this/.test(q('#aCheck').innerText)", 'check in the dialog'); await shot('3-plan-dialog');
  await run("q('#aVariants').value = '0'; q('#aVariants').dispatchEvent(new Event('change')); window.aiCalls = 0; click('#aRun')");
  t = await planned(); console.log(t.replace(/\n+/g, ' | ').slice(0, 1500)); await shot('4-both-sides');
  assert.equal(await run('window.aiCalls'), 0, 'no AI used'); assert.match(t, /2 sides planned/i); await run("click('#saOk')"); await settle(600);
  p = await run(saved); const ops = p.setups.map(s => s.ops); assert.ok(ops[0].length >= 3 && ops[1].length >= 2, ops.map(o => o.length).join());
  assert.ok(ops[1].filter(o => ['adaptive', 'contour', 'flat'].includes(o.type)).every(o => o.params.bottom >= 10), 'side 2 stays above its own floor: ' + JSON.stringify(ops[1].map(o => [o.type, o.params.bottom])));
  assert.doesNotMatch(t, /gouge|into the part/i);

  step('A STEP file gives exact sizes');
  const root = 'node_modules/occt-import-js/test/testfiles', step1 = fs.readdirSync(root, { recursive: true }).map(String).find(f => /\.(stp|step)$/i.test(f) && /cube/i.test(f) && fs.statSync(path.join(root, f)).isFile()); assert.ok(step1);
  await run("click('#ptabAdd')"); await until("/Import part/.test(q('#tree').innerText)", 'new project'); await drop(fs.readFileSync(path.join('node_modules/occt-import-js/test/testfiles', step1)), 'part.stp');
  await until("/part\\.stp/.test(q('#tree').innerText)", 'STEP loaded'); await settle(1000); await search('Can I make this part'); await until("q('.verdict')"); assert.match(await text(), /exact, from your CAD file/); await run("click('#pcClose')");

  step('Instant plan, then learning from what is changed');
  await run("click('#ptabAdd')"); await until("button('Try the demo part')"); await run("button('Try the demo part').click()"); await until("!button('Try the demo part')"); await settle(1200);
  const instant = async () => { await search('Instant plan'); const r = await planned(); await run("if (q('#mClose')) click('#mClose'); click('#simClose')"); await settle(500); return r; };
  t = await instant(); console.log(t.replace(/\n+/g, ' | ').slice(0, 900)); assert.match(t, /instant, without AI/); assert.match(t, /Simulated/);
  const change = async v => { // the wall-finishing operation: 3 spring passes
    await run("[...document.querySelectorAll('.tl-chip')].find(c => /Finish walls/.test(c.innerText)).click()"); await run("[...document.querySelectorAll('#propsPanel button, #propsPanel a, #propsPanel .tab')].find(b => b.textContent.trim() === 'Passes').click()");
    await run(`(() => { const l = [...document.querySelectorAll('#propsPanel label')].find(x => /Spring passes/.test(x.innerText)); const i = l.nextElementSibling.matches('input') ? l.nextElementSibling : l.nextElementSibling.querySelector('input'); i.value = '${v}'; i.dispatchEvent(new Event('change')); })()`); await until("!/Generating/.test(q('#status').textContent)"); await settle(1500);
  };
  await change(3); await instant(); let L = await run(learned); assert.deepEqual(Object.values(L.edits).map(e => [e.type, e.key, String(e.to), e.n]), [['contour', 'springPasses', '3', 1]]);
  assert.equal((await run(saved)).ops.find(o => o.type === 'contour').params.springPasses, 1, 'once is not a habit yet');
  await change(3); await instant(); L = await run(learned); assert.equal(Object.values(L.edits)[0].n, 2);
  assert.equal(String((await run(saved)).ops.find(o => o.type === 'contour').params.springPasses), '3', 'twice is: the next plan does it by itself');

  step('Learning from the notes box and from the plan you pick');
  await run(`window.prompts = []; window.fakeAI = b => { window.prompts.push(b.prompt); return /COMPARISON REQUEST/.test(b.prompt) ? { plans: [0, 45, 90].map(angle => ({ summary: 'Face', operations: [{ type: 'face', name: 'Face ' + angle, toolId: 'T1', params: { angle } }] })) } : /^You are an expert CNC/.test(b.prompt) ? { summary: 'Face', operations: [{ type: 'face', name: 'Face', toolId: 'T1', params: {} }], remember: ['Never uses holding tabs'] } : { reply: 'fine', actions: [] }; }; 1`);
  const ai = async (variant, notes) => { await search('AI toolpaths'); await until("q('#aRun')"); await run(`q('#aVariants').value = '${variant}'; q('#aNotes').value = ${JSON.stringify(notes)}; click('#aRun')`); return planned(); };
  await ai(1, 'I never use tabs, I tape parts down'); await run("click('#mClose')"); L = await run(learned);
  assert.deepEqual([L.rules.map(r => r.text), L.notes.map(r => r.text)], [['Never uses holding tabs'], ['I never use tabs, I tape parts down']]);
  assert.match(await run('window.prompts[0]'), /DRAFT PLAN made by fixed rules/); assert.match(await run('window.prompts[0]'), /WHAT THIS USER LIKES[\s\S]*spring passes 3 instead of 1/);
  for (let k = 0; k < 2; k++) { await ai(3, ''); await until("q('.lab-dialog')"); await run("click('.lab-dialog article:nth-child(3) button')"); await until("q('.review')"); await run("click('#mClose')"); await settle(500); }
  L = await run(learned); assert.deepEqual(L.picks, { 'Surface finish': 2 }); assert.match(await run('window.prompts.at(-1)'), /Said: Never uses holding tabs/);
  await ai(3, ''); await until("q('.lab-dialog')"); assert.match(await run("q('.lab-dialog article:nth-child(3)').innerText"), /YOUR USUAL PICK/); await run("click('.lab-dialog header button')"); await until("!q('.aitask')"); assert.equal((await run(learned)).picks['Kept the original'], 1);

  step('Everything learned can be seen and forgotten');
  await run("click('#btnSettings'); click('#openLearned')"); await settle(500); t = await run("q('#learnList').innerText"); console.log(t.replace(/\s+/g, ' ')); await shot('5-learned');
  assert.match(t, /spring passes 3/); assert.match(t, /Surface finish/); const count = await run("document.querySelectorAll('[data-forget]').length");
  await run("click('[data-forget]')"); assert.equal(await run("document.querySelectorAll('[data-forget]').length"), count - 1); assert.deepEqual((await run(learned)).rules, []);
  await run("click('#learnBack'); click('[data-s=learnOn]'); click('#mClose')"); await ai(1, 'something new'); assert.ok(!/WHAT THIS USER LIKES/.test(await run('window.prompts.at(-1)'))); assert.ok(!(await run(learned)).notes.some(n => /something new/.test(n.text)), 'switched off'); await run("click('#mClose')");

  step('When the AI is not available, the instant plan is offered');
  await run("window.fakeAI = () => ({ nothing: 1 }); 1"); t = await ai(1, ''); assert.match(t, /instant/); await run("click('#mInstant')"); t = await planned(); assert.match(t, /instant, without AI/);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('desktop planning test passed');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
