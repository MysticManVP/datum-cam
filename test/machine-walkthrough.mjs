// Takes a real CAD machine through the Add Machine wizard in a hidden app window with a throwaway profile, with screenshots.
// Run: npx electron test/machine-walkthrough.mjs --file=machine.step [--ai] [--out=folder]
import { app, BrowserWindow } from 'electron';
import { startServer } from '../server/index.js';
import fs from 'node:fs';
import path from 'node:path';

const arg = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const file = arg('file'), outDir = arg('out') || 'walkthrough-shots', useAI = process.argv.includes('--ai');
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-machine-')));
const t00 = Date.now(), log = (...a) => console.log(((Date.now() - t00) / 1000).toFixed(1) + 's', ...a);
app.whenReady().then(async () => {
  const port = await startServer(0), url = `http://127.0.0.1:${port}`;
  const win = new BrowserWindow({ show: false, width: 1600, height: 1000, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'persist:machine' } });
  const wc = win.webContents; let errors = 0;
  wc.on('console-message', d => { if (d.level === 'error') { errors++; log('page error:', d.message.slice(0, 400)); } });
  wc.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/api/update*'] }, (_d, cb) => cb({ cancel: true }));
  await win.loadURL(url);
  const run = s => wc.executeJavaScript(s), sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (e, what = e, secs = 60) => { for (let i = 0; i < secs * 5; i++) { if (await run(`Boolean(${e})`)) return; await sleep(200); } throw new Error(`Timed out waiting for: ${what}`); };
  const shot = async n => { await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'); wc.invalidate(); await sleep(1200); fs.writeFileSync(path.join(outDir, n + '.png'), (await wc.capturePage()).toPNG()); log('shot', n); };
  const helpers = `window.q = s => document.querySelector(s); window.button = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t); true`;
  await until("document.querySelector('#reviewJob')?.onclick"); await run(helpers);
  await run("q('#ribbon [data-t=Setup]').click(); button('Machine').click()"); await until("q('#mWizard')"); await shot('0-machine-setup');
  await run("q('#mWizard').click()"); await until("q('.mwiz')"); await shot('1-import');
  wc.debugger.attach('1.3');
  await run("q('.mwiz .drop-zone').click()");
  const { root } = await wc.debugger.sendCommand('DOM.getDocument'), { nodeId } = await wc.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#fileInput' });
  await wc.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files: [path.resolve(file)] });
  await sleep(2500); await shot('1b-reading');
  await until("q('.mwiz-tree')", 'machine read', 180); log('machine read');
  await shot('2-parts');
  if (useAI) {
    await run(`q('.mwiz textarea').value = "The panels should be 30% see-through with an on/off button, same button for the table frame. The spoilboard is 18 mm thick, it runs grblHAL and the spindle goes from 6000 to 24000 rpm."; q('.mwiz form').requestSubmit()`);
    await until("!q('.mwiz-log .msg.sys') && q('.mwiz-log .msg:last-child').classList.contains('ai')", 'AI answer', 240);
    log('AI:', await run("q('.mwiz-log .msg:last-child').innerText")); await shot('2b-ai');
  }
  await run("button('3. Motion').click()"); await sleep(300); await shot('3-motion');
  await run(`for (const [a, f] of [['x', 1], ['y', 0], ['z', 0]]) { const i = q('.mwiz-axis[data-x="' + a + '"] [type=range]'); i.value = f ? i.max : i.min; i.dispatchEvent(new Event('input')); }`); await shot('3b-moved');
  await run("button('4. Bed & limits').click()"); await shot('4-bed');
  await run("button('5. Check').click()"); log('check:', (await run("q('.mwiz-body').innerText")).replace(/\n+/g, ' | ')); await shot('5-check');
  await run("button('Save machine').click()"); await until("!q('.mwiz')", 'saved', 60); await shot('6-saved');
  log('buttons:', await run("q('#viewToggles').innerText"));
  // restart: it comes back from the cache
  await sleep(1000); const t1 = Date.now(); await win.loadURL(url); await until("document.querySelector('#reviewJob')?.onclick"); await run(helpers); log(`restart took ${Date.now() - t1} ms`);
  log('after restart:', await run("q('#viewToggles').innerText"));
  await run("button('Try the demo part').click()"); await until("!button('Try the demo part') && button('Face')"); await sleep(1500);
  await run("button('Face').click()"); await until("q('#cycleTime').innerText.includes('Total cycle time')");
  await run("q('[data-v=\"machine\"]').click()"); await shot('7-with-part');
  await run("q('#simSpeed').value = 1; button('Simulate all operations').click()"); await sleep(2500);
  await run("q('#simPlay').click(); q('#simSlider').value = 400; q('#simSlider').dispatchEvent(new Event('input'))"); await shot('8-simulating');
  await run("[...document.querySelectorAll('.machine-part')].forEach(b => b.click())"); await shot('9-buttons-off');
  log('envelope:', await run("q('#envCheck').innerText"), '| fps:', await run("new Promise(r => { let n = 0, t = performance.now(); const f = () => { n++; performance.now() - t > 2000 ? r(Math.round(n / 2)) : requestAnimationFrame(f); }; f(); })"));
  log(errors ? `${errors} page error(s)` : 'no page errors');
  app.exit(errors ? 1 : 0);
}).catch(e => { console.error(e); app.exit(1); });
