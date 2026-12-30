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

  step('Plan both sides of a plate with a pocket on each');
  await drop(twoSided(), 'plate.stl'); await until("/plate/.test(q('#tree').innerText)", 'part'); await settle(1200);
  await search('Can I make this part'); await until("q('#pcSides')", 'the check'); await run("click('#pcSides')"); await until("q('#sdOk')"); await run("click('#sdOk')"); await until("q('#aSides')", 'plan dialog');
  await run("q('#aVariants').value = '0'; q('#aVariants').dispatchEvent(new Event('change')); click('#aRun')");
  await until("!q('.aitask') && q('#saOk')", 'both sides planned'); await run("click('#saOk')"); await settle(1000);

  step('Side 1 starts from a full block');
  await toSetup('1 Top'); let r = await simulate(); console.log(r); assert.doesNotMatch(r.said, /Starting from/); await shot('1-side-1');

  step('Side 2 starts from what side 1 left');
  await toSetup('2 Bottom'); r = await simulate(); console.log(r); assert.match(r.said, /Starting from what 1 Top left/); assert.doesNotMatch(r.said, /no toolpath|quarter turn/);
  await run("click('#simResult')"); await settle(1500); await shot('2-side-2');
  await run("click('#simFound')"); await settle(500); const report = await run("q('#modal').innerText"); console.log(report.replace(/\n+/g, ' | ').slice(0, 600)); assert.doesNotMatch(report, /gouge|into the part/i); await run("q('#mClose')?.click(); click('#simClose')");

  step('An operation on side 1 without a toolpath is mentioned');
  await toSetup('1 Top'); await run("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Drill').click()"); await settle(2500);
  await toSetup('2 Bottom'); r = await simulate(); console.log(r); assert.match(r.said, /Starting from what 1 Top left/); assert.match(r.said, /1 Top: some operations have no toolpath/);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('desktop sides test passed');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
