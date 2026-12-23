// Desktop test for the AI plan check: a new plan is simulated, its problems go back to the AI, and a fix is only kept if
// the simulation says it is better. Runs the real app in a hidden Electron window with a throwaway profile and faked AI answers.
// Run: npx electron test/desktop-plancheck.mjs (part of npm run test:desktop)
import { app, BrowserWindow } from 'electron';
import { startServer } from '../server/index.js';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-plan-')));
app.whenReady().then(async () => {
  const port = await startServer(0);
  const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'plancheck' } });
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
  const shot = async name => { if (!shots) return; await new Promise(r => setTimeout(r, 700)); fs.writeFileSync(path.join(shots, name + '.png'), (await wc.capturePage()).toPNG()); };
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

  const ready = "q('#simbar').classList.contains('on') && !q('#simbar').classList.contains('busy')";
  await run("button('Try the demo part').click()");
  await until("!button('Try the demo part') && button('Face')", 'demo part');
  await new Promise(r => setTimeout(r, 1200));

  // ---- one AI plan: simulated, problems sent back, a fix kept only if it is better
  await run("if (q('#mClose')) click('#mClose')");
  const saved1 = "JSON.parse(localStorage.getItem('datum.project.' + JSON.parse(localStorage.getItem('datum.projects')).active)).ops";
  const planOnce = async (answers, { append = false, act } = {}) => {
    await run(`window.aiCalls = 0; window.prompts = []; window.answers = ${answers};
      window.fakeAI = body => { window.prompts.push(body.prompt); return window.answers[Math.min(window.aiCalls, window.answers.length) - 1](body.prompt); };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))`);
    await until("q('#aRun')", 'plan dialog');
    await run(`q('#aVariants').value = '1'; q('#aRep').value = '${append ? 'append' : 'replace'}'; click('#aRun')`);
    if (act) await act();
    await until("!q('.aitask') && (q('.modal-head')?.innerText.includes('Toolpaths ready') || q('.err-line'))", 'plan checked');
    return run("q('#modal').innerText");
  };
  const deep = "() => ({ summary: 'Too deep', operations: [{ type: 'face', name: 'Deep face', toolId: 'T1', params: { bottom: 12 } }] })";
  const idIn = "(/\\[operation (\\w+) /.exec(p) || [])[1]";

  step('AI plan check: a gouge is sent back and fixed');
  let said = await planOnce(`[${deep}, p => ({ reply: 'Raised the face to the top of the part', actions: [{ action: 'update', id: ${idIn}, params: { bottom: 20 } }] }), () => ({ reply: 'Only facing was planned', actions: [] })]`);
  console.log(said.slice(0, 700).replace(/\n+/g, ' | '));
  assert.match(await run('window.prompts[1]'), /cutting up to [\d.]+ mm into the finished part/, 'the AI gets the measured problem');
  assert.match(said, /Fixed by the AI: Raised the face/);
  assert.equal(await run(saved1 + "[0].params.bottom"), 20, 'the fixed plan is the one saved');
  assert.ok(await run('window.aiCalls') <= 3, 'at most two extra requests');
  await run("click('#rClose')"); await until(ready, 'result of the fixed plan');

  step('AI plan check: a fix that is worse is undone, and it stops after two');
  said = await planOnce(`[${deep}, p => ({ reply: 'Deeper', actions: [{ action: 'update', id: ${idIn}, params: { bottom: 8 } }] })]`);
  assert.equal(await run('window.aiCalls'), 3, 'one plan and two tries');
  assert.equal(await run(saved1 + "[0].params.bottom"), 12, 'the plan before the bad fix is back');
  assert.match(said, /problem/); assert.doesNotMatch(said, /Fixed by the AI/);
  assert.equal(await run("q('#cycleTime').innerText.includes('1/1 ops')"), true, 'its toolpaths are still there');
  await run("click('#mClose')");

  step('AI plan check: your own operations are left alone when you append');
  await run("window.keepId = " + saved1 + "[0].id");
  said = await planOnce(`[() => ({ summary: 'Drill', operations: [{ type: 'drill', name: 'Drill', toolId: 'T6', params: {} }] }), () => ({ reply: 'Changed yours', actions: [{ action: 'update', id: window.keepId, params: { bottom: 20 } }, { action: 'delete', id: window.keepId }] })]`, { append: true });
  assert.deepEqual(await run(saved1 + ".filter(o => o.id === window.keepId).map(o => o.params.bottom)"), [12]);
  await run("click('#mClose')");

  step('AI plan check: Stop keeps the plan; the setting turns it off');
  await run("window.hold = true");
  const fakeFetch = await run(`(() => { const f = window.fetch; window.plainFetch = f; window.fetch = (u, o) => u === '/api/ai/stream' && window.aiCalls >= 1 && window.hold
    ? new Promise((_, no) => { window.waiting = true; o.signal.addEventListener('abort', () => no(new DOMException('stop', 'AbortError'))); }) : f(u, o); return true; })()`);
  assert.ok(fakeFetch);
  said = await planOnce(`[${deep}]`, { act: async () => { await until('window.waiting', 'fix request'); assert.match(await run("q('.tk-cancel').innerText"), /keep this plan/); await run("click('.tk-cancel')"); } });
  assert.match(said, /You stopped the check/);
  assert.equal(await run(saved1 + "[0].name"), 'Deep face');
  await run("window.fetch = window.plainFetch; click('#mClose')");
  await run("click('#btnSettings')"); await until("q('[data-s=autoCheck]')");
  await run("click('[data-s=autoCheck]'); click('#mClose')");
  said = await planOnce(`[${deep}]`);
  assert.equal(await run('window.aiCalls'), 1); assert.doesNotMatch(said, /CHECK\n/);
  await run("click('#mClose')");

  step('The AI only uses your cutters, unless you allow new ones');
  const tools = "JSON.parse(localStorage.getItem('datum.global')).tools", count = await run(tools + '.length');
  const invents = "() => ({ summary: 'Two ops', newTools: [{ id: 'N1', number: 40, type: 'flat', diameter: 5, flutes: 2, fluteLength: 20, stickout: 40, name: 'Long 5 mm' }], operations: [{ type: 'face', name: 'Face', toolId: 'T1', params: {} }, { type: 'adaptive', name: 'Rough long', toolId: 'N1', params: {} }] })";
  said = await planOnce(`[${invents}]`);
  assert.equal(await run(tools + '.length'), count, 'no cutter was added');
  assert.match(said, /Rough long[\s\S]*left out[\s\S]*Long 5 mm/); assert.equal(await run(saved1 + '.length'), 1);
  assert.match(await run('window.prompts[0]'), /only cutters the user owns/);
  await run("click('#mClose')");
  await run(`window.prompts = []; window.fakeAI = b => { window.prompts.push(b.prompt); return { reply: 'ok', actions: [{ action: 'addTool', tool: { id: 'N1', type: 'flat', diameter: 5, name: 'Sneaky' } }] }; }; q('#chatText').value = 'make it faster'; q('#chatForm').requestSubmit()`);
  await until("window.prompts.length && !q('.aitask')"); await new Promise(r => setTimeout(r, 700));
  assert.equal(await run(tools + '.length'), count, 'nor from the chat');
  await run(`q('#chatText').value = 'add a 5 mm end mill to my tools'; q('#chatForm').requestSubmit()`);
  await until(tools + '.length === ' + (count + 1), 'added when asked');

  step('Add tools from a store link: a set, checked by the user');
  await run(`const before = window.fetch; window.fetch = (u, o) => u === '/api/tools/page' ? Promise.resolve(new Response(JSON.stringify(/blocked/.test(o.body) ? { error: 'The shop did not answer.' } : { title: '3 pc set', text: 'x', host: 'shop.example.com' }), { status: /blocked/.test(o.body) ? 502 : 200 })) : before(u, o);
    window.fakeAI = () => ({ tools: [{ name: '6 mm flat 2FL', type: 'flat', diameter: 6, flutes: 2, fluteLength: 18, shankDiameter: 6, listed: '6 x 18' }, { name: '4 mm <b>flat</b>', type: 'flat', diameter: 4, flutes: 3, fluteLength: 12, shankDiameter: 4, listed: '4 x 12' }, { name: '60 V-bit', type: 'vbit', diameter: 6.35, angle: 60, flutes: null, fluteLength: null, shankDiameter: 6.35, listed: '60 degree' }], note: '' });
    click('#btnSettings'); click('#setTools')`);
  await until("q('#tAdd')", 'tool library'); await run("click('#tAdd')"); await until("q('.add-ways')"); await shot('add-tool');
  await run("click('[data-way=link]'); q('#tlLinks').value = 'https://blocked.example.com/x'; click('#tlRead')");
  await until("q('.err-line')", 'a page that can not be read'); assert.match(await run("q('#modal').innerText"), /did not answer/);
  await run("q('#tlLinks').value = 'https://shop.example.com/set'; click('#tlRead')");
  await until("q('.tool-check')", 'sizes to check'); await shot('check-sizes');
  assert.equal(await run(tools + '.length'), count + 1, 'nothing is added before confirming');
  assert.deepEqual(await run("[...document.querySelectorAll('[data-add]')].map(c => c.checked)"), [false, true, true], 'one is already in the library');
  assert.equal(await run("q('.tool-check b b') || q('.tool-check td > b')"), null); assert.ok(await run("document.querySelectorAll('.tool-check .guess').length >= 2"), 'gaps are marked');
  await run("const d = q('.tool-check [data-i=\"1\"][data-k=diameter]'); d.value = '4.1'; d.dispatchEvent(new Event('input')); click('#tcAdd')");
  await until(tools + '.length === ' + (count + 3), 'two tools added');
  assert.deepEqual(await run(tools + ".slice(-2).map(t => [t.type, t.diameter])"), [['flat', 4.1], ['vbit', 6.35]]);
  step('Add a tool by hand');
  await until("q('#tAdd')"); await run("click('#tAdd'); click('[data-way=hand]')"); await shot('by-hand');
  await run("click('#tcAdd')"); assert.ok(await run("!!q('#tcAdd')"), 'needs a diameter');
  await run("const h = q('[data-k=diameter]'); h.value = '8'; h.dispatchEvent(new Event('input')); click('#tcAdd')");
  await until(tools + '.length === ' + (count + 4), 'added by hand'); await run("click('#tDone')");

  step('The result bar stays small while it works');
  const size = await run("(() => { const b = q('#simbar'); b.classList.add('on', 'busy'); q('#simTitle').textContent = 'Updating the result… 77%'; const r = b.getBoundingClientRect(); return [r.width, r.height]; })()");
  console.log('  bar', size); assert.ok(size[1] < 60 && size[0] < 500, 'bar is ' + size); await shot('busy-bar');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('desktop plan check test passed');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
