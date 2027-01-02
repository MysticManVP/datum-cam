// Desktop test for the zero point of a later setup: once an earlier setup has faced the top, "Part" is the top there is now,
// and a zero left on the original top of the block is refused.
// Runs the real app in a hidden Electron window with a throwaway profile. No AI is used.
// Run: npx electron test/desktop-zero.mjs [--shots=folder] [--project=file.datum.json --setup="Setup 3"]
import { app, BrowserWindow } from 'electron';
import { startServer } from '../server/index.js';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const arg = n => (process.argv.find(a => a.startsWith(`--${n}=`)) || '').slice(n.length + 3);
function plate(x, y, z) { // a plain box
  const T = [], quad = (a, b, c, d) => T.push(a, b, c, a, c, d);
  quad([0, 0, z], [x, 0, z], [x, y, z], [0, y, z]); quad([0, 0, 0], [0, y, 0], [x, y, 0], [x, 0, 0]);
  quad([0, 0, 0], [x, 0, 0], [x, 0, z], [0, 0, z]); quad([0, y, 0], [0, y, z], [x, y, z], [x, y, 0]);
  quad([0, 0, 0], [0, 0, z], [0, y, z], [0, y, 0]); quad([x, 0, 0], [x, y, 0], [x, y, z], [x, 0, z]);
  const n = T.length / 3, b = Buffer.alloc(84 + n * 50); b.writeUInt32LE(n, 80); T.forEach((p, i) => p.forEach((v, k) => b.writeFloatLE(v, 84 + Math.floor(i / 3) * 50 + 12 + (i % 3) * 12 + k * 4))); return b;
}

app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-zero-')));
app.whenReady().then(async () => {
  const port = await startServer(0);
  const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'zero' } });
  const wc = win.webContents, errors = [];
  wc.on('console-message', d => { if (d.level === 'error') { errors.push(d.message); console.error('page error:', d.message); } });
  wc.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/api/ai/usage*', 'http://127.0.0.1/api/update*'] }, (_d, cb) => cb({ cancel: true }));
  await win.loadURL(`http://127.0.0.1:${port}`);
  const run = s => wc.executeJavaScript(s), settle = ms => new Promise(r => setTimeout(r, ms)), step = m => console.log('·', m);
  const until = async (expr, what = expr) => {
    for (let i = 0; i < (arg('project') ? 6000 : 800); i++) { if (await run(`Boolean(${expr})`)) return; await settle(150); }
    console.log('on screen:', await run("document.body.innerText.slice(0, 3000)")); throw new Error(`Timed out waiting for: ${what}`);
  };
  const shot = async name => { if (!arg('shots')) return; wc.invalidate(); await settle(900); fs.writeFileSync(path.join(arg('shots'), name + '.png'), (await wc.capturePage()).toPNG()); };
  await until("document.querySelector('#reviewJob')?.onclick");
  await run("localStorage.setItem('datum.cliPrompt.off', '1'); window.q = s => document.querySelector(s); window.click = s => q(s).click(); window.button = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t); true");
  const give = (buf, name, how) => run(`(() => { const b = Uint8Array.from(atob('${buf.toString('base64')}'), c => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([b], '${name}')); ${how} })()`);
  const drop = (buf, name) => give(buf, name, "q('.viewport-wrap').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));");
  const field = (sel, v) => run(`(() => { const e = q('${sel}'); e.value = ${JSON.stringify(v)}; for (const n of ['input', 'change']) e.dispatchEvent(new Event(n, { bubbles: true })); })()`);
  const quiet = async () => { await settle(1500); await until("q('#busy').classList.contains('hidden') && !/Generating/.test(q('#status').textContent)", 'toolpaths'); await settle(1000); };
  const toSetup = async name => { for (let i = 0; i < 2; i++) { await run(`[...document.querySelectorAll('#tree .nm')].find(e => e.textContent === ${JSON.stringify(name)}).parentElement.click()`); await quiet(); } await until(`q('#tree .active-setup .nm')?.textContent === ${JSON.stringify(name)} && q('.setup-body')`, name); };
  const post = async () => {
    await run("click('#quickPost')"); await until("q('#pPreview')", 'post dialog'); await run("q('#pPrev').textContent = ''; click('#pPreview')"); await until("/G[01]/.test(q('#pPrev').innerText)", 'program'); await settle(300);
    const r = { code: await run("q('#pPrev').innerText"), check: await run("q('#pCheck').innerText") }; await run("click('#pCancel')"); await settle(300);
    r.low = Math.min(...[...r.code.replace(/\([^)]*\)|;.*|G53.*/g, '').matchAll(/Z(-?[\d.]+)/g)].map(m => +m[1])); r.g0 = Math.min(...r.code.split('\n').filter(l => /\bG0?0\b/.test(l) && !/G53/.test(l)).map(l => +(/Z(-?[\d.]+)/.exec(l)?.[1] ?? Infinity))); return r;
  };
  // on the block's own top, and then on the part
  const both = async (what, gone, depth) => {
    await run("click('.seg [data-on=stock]')"); await settle(500); await shot(what + '-stock');
    const panel = await run("q('.setup-body').innerText"), a = await post(); console.log('on the block:', a.low, a.check); assert.match(panel, /already cut/); assert.match(a.check, /too deep and crashes/); assert.doesNotMatch(a.check, /Looks good/);
    await run("click('#zeroPart')"); await settle(500); await shot(what + '-part');
    const b = await post(); console.log('on the part: ', b.low, b.check); console.log(b.code.split('\n').slice(0, 45).join('\n'));
    assert.ok(Math.abs(b.low - a.low - gone) < 0.02, `Z zero moved down ${gone} mm: ${a.low} to ${b.low}`); assert.ok(Math.abs(b.low + depth) < 0.02, `cuts ${depth} mm deep: ${b.low}`); assert.ok(b.g0 > 0, 'no fast move below the top: ' + b.g0);
    assert.doesNotMatch(b.check, /✗/); assert.equal(await run("!!q('#zeroPart')"), false);
  };

  if (arg('project')) { // a real job, by hand
    step('A saved project, with stand-ins for its tools (a project file does not hold them)');
    const job = JSON.parse(fs.readFileSync(arg('project'), 'utf8')), need = new Map(job.project.setups.flatMap(su => su.ops).map(o => [o.toolId, o.type]));
    await run(`(() => { const g = JSON.parse(localStorage.getItem('datum.global')), flat = g.tools.find(t => t.type === 'flat'), spot = g.tools.find(t => t.type === 'spot') || g.tools.find(t => t.type === 'drill');
      ${JSON.stringify([...need])}.forEach(([id, type], i) => g.tools.push(type === 'drill' ? { ...spot, id, number: 50 + i } : { ...flat, id, number: 50 + i, diameter: 8, flutes: 3, fluteLength: 30, stickout: 35, name: '8 mm flat' })); window.__g = JSON.stringify(g); })()`);
    const g = await run('window.__g'); await wc.loadURL('about:blank'); await win.loadURL(`http://127.0.0.1:${port}/favicon.ico`).catch(() => {}); await run(`localStorage.setItem('datum.global', ${JSON.stringify(g)})`); await win.loadURL(`http://127.0.0.1:${port}`);
    await until("document.querySelector('#reviewJob')?.onclick"); await run("window.q = s => document.querySelector(s); window.click = s => q(s).click(); window.button = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t); true");
    await give(fs.readFileSync(arg('project')), 'job.datum.json', "const old = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type !== 'file') return old.call(this); HTMLInputElement.prototype.click = old; Object.defineProperty(this, 'files', { value: dt.files }); setTimeout(() => this.onchange ? this.onchange({ target: this }) : this.dispatchEvent(new Event('change')), 0); }; click('#btnOpenProject');");
    await until("/Setup/.test(q('#tree').innerText)", 'project'); console.log(await run("q('#tree').innerText.replace(/\\n+/g, ' | ')")); await settle(4000); await quiet(); await toSetup(arg('setup')); await until("/already cut|on its top as it is now/.test(q('.setup-body').innerText)", 'what is left');
    await both('project', +arg('gone'), +arg('depth')); return app.exit(0);
  }

  step('Setup 1 faces 6 mm off the block');
  await drop(plate(60, 40, 15), 'plate.stl'); await until("/plate/.test(q('#tree').innerText)", 'part'); await settle(1200);
  await run("click('[data-mode=fixed]')"); await settle(400); for (const [id, v] of [['#sW', '60'], ['#sL', '40'], ['#sH', '21'], ['#sTop', '6']]) { await field(id, v); await settle(300); }
  await run("button('Face').click()"); await quiet();

  step('Setup 2, not turned over: the top is 6 mm lower now');
  await run("button('Add setup').click()"); await until("/Setup 2/.test(q('#tree .active-setup')?.innerText)", 'setup 2'); await quiet();
  await run("button('2D Contour').click()"); await quiet();
  await toSetup('Setup 2'); await until("/already cut/.test(q('.setup-body').innerText)", 'the warning');
  const first = await post(), depth = -(first.low + 6); await both('plate', 6, depth);

  step('The same after the project is opened again, straight into setup 2');
  const helpers = "window.q = s => document.querySelector(s); window.click = s => q(s).click(); window.button = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t); true";
  await settle(1500); await win.loadURL(`http://127.0.0.1:${port}`); await until("document.querySelector('#reviewJob')?.onclick"); await run(helpers); await until("/Setup 2/.test(q('#tree .active-setup')?.innerText)", 'setup 2 again'); await quiet();
  await run("[...document.querySelectorAll('#tree .node')].find(n => /WCS/.test(n.innerText)).click()"); await until("/on its top as it is now/.test(q('.setup-body')?.innerText)", 'the top after opening'); const reopened = await post(); assert.ok(Math.abs(reopened.low + depth) < 0.02, 'same zero: ' + reopened.low);

  step('The zero wizard says how');
  await run("click('#zeroBtn')"); await until("q('#zeroHow')"); const how = await run("q('#zeroHow').innerText"); console.log(how); assert.match(how, /top of the part as it is now/); assert.match(how, /6 mm lower/); await run("click('#zDone')");

  step('In setup 1 the top is still the top of the block');
  await toSetup('Setup 1'); const s = await post(); await run("click('.seg [data-on=part]')"); await settle(500); const p = await post(); assert.equal(s.low, p.low); assert.doesNotMatch(p.check, /✗/);

  step('After a change to setup 1, setup 2 follows');
  await field('#sH', '19'); await settle(300); await field('#sTop', '4'); await quiet(); await toSetup('Setup 2'); const again = await post(); console.log(again.low, again.check); assert.ok(Math.abs(again.low + depth) < 0.02); assert.doesNotMatch(again.check, /✗/);

  assert.deepEqual(errors, [], 'no page errors'); console.log('desktop zero test passed'); app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
