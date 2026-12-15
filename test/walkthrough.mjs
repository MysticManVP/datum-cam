// End-to-end walkthrough on the harder test part, in a real (hidden) app window with a throwaway profile:
// import, clamps, AI toolpaths (real AI with --ai, otherwise a built-in job), generate, simulate to the end,
// job review, Strategy Lab, GPU replay and post, with screenshots of each step.
// Run: node scripts/make-test-part.mjs && npx electron test/walkthrough.mjs [--ai] [--out=folder]
import { app, BrowserWindow } from 'electron';
import { startServer } from '../server/index.js';
import fs from 'node:fs';
import path from 'node:path';

const useAI = process.argv.includes('--ai');
const outDir = (process.argv.find(a => a.startsWith('--out=')) || '--out=walkthrough-shots').slice(6);
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-walk-')));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

app.whenReady().then(async () => {
  const port = await startServer(0);
  const win = new BrowserWindow({ show: false, width: 1600, height: 1000, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'walk' } });
  const wc = win.webContents;
  const errors = [];
  wc.on('console-message', d => {
    if (d.level === 'error') { errors.push(d.message); log('page error:', d.message.slice(0, 300)); }
    else if (/^\[Strategy Lab\]/.test(d.message)) log(d.message);
  });
  wc.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/api/update*'] }, (_d, cb) => cb({ cancel: true }));
  await win.loadURL(`http://127.0.0.1:${port}`);
  const run = s => wc.executeJavaScript(s);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (expr, what = expr, secs = 60) => {
    for (let i = 0; i < secs * 5; i++) { if (await run(`Boolean(${expr})`)) return; await sleep(200); }
    throw new Error(`Timed out (${secs}s) waiting for: ${what}`);
  };
  const shot = async name => {
    if (await run("document.querySelectorAll('.job-search[open]').length")) throw new Error('a search box was left open before ' + name);
    await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))');
    wc.invalidate(); await sleep(1500);
    const img = await wc.capturePage();
    fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG());
    log('screenshot', name);
  };
  const text = s => run(`(document.querySelector(${JSON.stringify(s)})?.innerText || '').trim()`);
  await until("document.querySelector('#reviewJob')?.onclick");
  await run(`window.q = s => document.querySelector(s); window.click = s => q(s).click();
    window.button = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t);
    window.search = (words) => { click('#quickFind'); const i = q('.job-search[open] input'); i.value = words; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); };
    window.allDone = () => { const m = /(\\d+)\\/(\\d+) ops/.exec(q('#cycleTime').innerText); return !!m && +m[1] + document.querySelectorAll('.tl-chip.err').length >= +m[2] && !q('.aitask'); };
    window.ops = () => [...document.querySelectorAll('.tl-chip')].map(c => ({ name: c.innerText.trim(), err: c.classList.contains('err'), title: c.title }));
    true;`);

  // ---- import
  const bytes = fs.readFileSync('samples/test-bracket.stl').toString('base64');
  await run(`(() => { const b = Uint8Array.from(atob('${bytes}'), c => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([b], 'test-bracket.stl'));
    q('.viewport-wrap').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
  await until("/test-bracket/.test(q('#tree').innerText)", 'part loaded');
  await sleep(2500);
  log('features:', (await text('#propsPanel')).match(/FEATURE RECOGNITION[\s\S]{0,240}/)?.[0].replace(/\s+/g, ' '));
  // two clamps on the stock edges
  await run("button('Clamp')?.click()"); await sleep(300);
  await run(`(() => { const set = (k, v) => { const i = q('[data-fx="0"][data-k="' + k + '"]'); i.value = v; i.dispatchEvent(new Event('change', { bubbles: true })); };
    set('x', -14); set('y', 30); set('w', 15); set('l', 20); set('h', 12); })()`);
  await sleep(500);
  await run("q('[data-v=\"iso\"]').click()");
  await shot('01-part-and-clamp');

  // ---- toolpaths
  const t0 = Date.now();
  if (useAI) {
    log('asking the AI for a plan (real request)…');
    await run("search('AI toolpaths')");
    await until("q('#aRun')", 'plan dialog');
    await run("click('#aRun')");
    await until("!q('.aitask') && (q('.modal-head')?.innerText.includes('Toolpaths ready') || q('.err-line'))", 'AI plan', 900);
    log('AI plan:', (await text('#modal')).slice(0, 1500).replace(/\n+/g, ' | '));
    await shot('02-ai-plan');
    await run("if (q('#mClose')) click('#mClose')");
  } else {
    for (const op of ['Face', 'Adaptive Clearing', 'Flat', 'Steep and Shallow', 'G-code / Pause', 'Bore', 'Thread', '2D Chamfer']) {
      await run(`search('Add operation: ${op}')`); await sleep(400);
    }
  }
  await sleep(1000);
  await until('allDone()', 'all generated', 900);
  await sleep(1500);
  log(`toolpaths in ${((Date.now() - t0) / 1000).toFixed(0)} s:`, JSON.stringify(await run('ops()')));
  log('cycle:', await text('#cycleTime'));
  await shot('03-toolpaths');

  // ---- simulate to the end
  const t1 = Date.now();
  await run("q('#simSpeed').value = 500; button('Simulate all operations').click()");
  await until("q('#simbar').classList.contains('on')", 'simulation started');
  await until("q('.modal-head')?.innerText.includes('Simulation') || [...document.querySelectorAll('.toast')].some(t => t.innerText.includes('Simulation complete'))", 'simulation finished', 900);
  log(`simulated in ${((Date.now() - t1) / 1000).toFixed(0)} s`);
  log('report:', (await text('#modal')).replace(/\n+/g, ' | ').slice(0, 1500));
  await shot('04-simulation-report');
  await run("if (q('#mClose')) click('#mClose')");
  await run("q('#simPaths').checked = false; q('#simPaths').dispatchEvent(new Event('change'))");
  await run("if (q('#simCmp')?.checked) { q('#simCmp').checked = false; q('#simCmp').dispatchEvent(new Event('change')); }"); // plain stock first
  await run("q('[data-v=\"iso\"]').click()"); await shot('05-end-simulation-iso');
  await run("q('[data-v=\"top\"]').click()"); await shot('06-end-simulation-top');
  await run("q('[data-v=\"front\"]').click()"); await shot('07-end-simulation-front');
  await run("if (q('#simCmp')) { q('#simCmp').checked = true; q('#simCmp').dispatchEvent(new Event('change')); } q('[data-v=\"iso\"]').click()");
  await shot('08-end-simulation-compare');

  // ---- job review, replay, post
  await run("click('#simClose'); click('#reviewJob')");
  await until("q('.review')");
  log('review:', (await text('.review')).replace(/\n+/g, ' | ').slice(0, 1200));
  await shot('09-job-review');
  await run("click('#mClose'); click('#replayBtn')");
  await until("q('.stock-film canvas') || [...document.querySelectorAll('.toast')].length", 'replay');
  await shot('10-gpu-replay');
  await run("q('.stock-film')?.close()");
  await run("click('#quickPost')"); await until("q('#pPreview')");
  await run("click('#pPreview')"); await until("q('#pPrev').innerText.includes('G90') || q('#pCheck .bad')", 'post preview', 300);
  log('post check:', (await text('#pCheck')).replace(/\n+/g, ' | '));
  log('post lines:', (await text('#pPrev')).split('\n').length);
  await shot('11-post');
  await run("click('#pCancel')");

  // ---- Strategy Lab: Optimize (local)
  const t2 = Date.now();
  await run("click('#optimize')");
  await until("q('.lab-dialog') || (!q('.aitask') && [...document.querySelectorAll('.toast')].length)", 'optimize', 900);
  log(`optimize in ${((Date.now() - t2) / 1000).toFixed(0)} s:`, (await text('.lab-dialog')).replace(/\n+/g, ' | ').slice(0, 1500));
  await shot('12-strategy-lab');
  await run("q('.lab-dialog header button')?.click()");
  await until("!q('.aitask')", 'lab closed', 60);

  log(errors.length ? `${errors.length} page error(s)` : 'no page errors');
  log('screenshots in', path.resolve(outDir));
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
