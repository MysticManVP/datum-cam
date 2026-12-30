// Desktop test for the view cube: every face and a corner, distance and target kept, +Y up from above, drag to orbit,
// grabbing the view during a turn, and nothing redrawn while idle. The cube is put into the running app's page with its own viewer.
// Run: npx electron test/desktop-viewcube.mjs [--shots=folder]
import { app, BrowserWindow } from 'electron';
import { startServer } from '../server/index.js';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

app.setPath('userData', fs.mkdtempSync(path.join(app.getPath('temp'), 'datum-viewcube-')));
app.whenReady().then(async () => {
  const port = await startServer(0);
  const win = new BrowserWindow({ show: false, width: 800, height: 560, webPreferences: { backgroundThrottling: false, sandbox: true, partition: 'viewcube' } });
  const wc = win.webContents;
  const errors = [];
  wc.on('console-message', d => { if (d.level === 'error') { errors.push(d.message); console.error('page error:', d.message); } });
  // no usage or update lookups from a test
  wc.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/api/ai/usage*', 'http://127.0.0.1/api/update*'] }, (_d, cb) => cb({ cancel: true }));
  await win.loadURL(`http://127.0.0.1:${port}`);
  const run = s => wc.executeJavaScript(s), settle = ms => new Promise(r => setTimeout(r, ms));
  const step = msg => console.log('·', msg);
  const shots = (process.argv.find(a => a.startsWith('--shots=')) || '').slice(8);
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const shot = async (name, rect, zoom = 1) => {
    if (!shots) return;
    await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'); wc.invalidate(); await settle(500); await wc.capturePage(); await settle(150);
    let img = await wc.capturePage(rect);
    if (zoom > 1) img = img.resize({ width: img.getSize().width * zoom, quality: 'best' });
    fs.writeFileSync(path.join(shots, name + '.png'), img.toPNG());
  };
  for (let i = 0; !(await run("Boolean(document.querySelector('#reviewJob')?.onclick)")); i++) { assert.ok(i < 100, 'app did not start'); await settle(150); }

  await run(`(async () => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/css/viewcube.css' });
    await new Promise((ok, no) => { link.onload = ok; link.onerror = no; document.head.append(link); });
    const THREE = await import('three'), { Viewer } = await import('/js/viewer.js'), mod = await import('/js/viewcube.js');
    const div = (css) => { const d = document.createElement('div'); d.style.cssText = css; return d; };
    const stage = div('position:fixed;inset:0;z-index:1000;background:var(--viewport)'), view = div('position:absolute;inset:0'), host = div('position:absolute;top:40px;right:40px;z-index:2');
    stage.append(view, host); document.body.append(stage);
    const viewer = new Viewer(view);
    viewer.setEffects = () => {}; viewer.effects = false; // the soft shadows only slow the test
    viewer.setPart(new THREE.BoxGeometry(90, 60, 25).toNonIndexed());
    viewer.fit(new THREE.Vector3(1, -1.2, 0.9));
    const cube = new mod.ViewCube(viewer, host);
    const T = window.T = { THREE, viewer, cube, mod, draws: 0 };
    const draw = viewer.draw.bind(viewer); viewer.draw = () => { T.draws++; draw(); };
    T.state = () => { const c = viewer.camera, t = viewer.controls.target, d = c.position.clone().sub(t);
      return { dist: d.length(), dir: d.normalize().toArray(), up: new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion).toArray(), target: t.toArray(), pos: c.position.toArray() }; };
    T.face = n => host.querySelector('button[data-zone="' + n + '"]');
    T.mid = el => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
    T.host = host;
  })()`);
  await run("document.documentElement.dataset.theme = 'dark'; T.viewer.setTheme(true)");
  await settle(600);
  const state = () => run('T.state()');
  // without a graphics card a frame can take half a second, so wait for the turn itself to end
  const turned = async () => { for (let i = 0; await run('Boolean(T.cube._raf)'); i++) { assert.ok(i < 100, 'the turn never ended'); await settle(100); } await settle(100); };
  // the cube follows with the next frame drawn
  const shown = async () => { for (let i = 0; ; i++) { if (await run("(() => { const a = new DOMMatrix(T.cube.box.style.transform).toFloat64Array(), b = T.mod.cubeMatrix(T.viewer.camera.quaternion); return a.every((v, i) => Math.abs(v - b[i]) < 1e-4); })()")) return; assert.ok(i < 100, 'the cube never caught up'); await settle(100); } };
  const until = async (expr, what) => { for (let i = 0; !(await run(expr)); i++) { assert.ok(i < 50, what); await settle(100); } };
  const look = async n => { await run(`T.face('${n}').click()`); await turned(); await shown(); };
  const near = (a, b, t, what) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= t), `${what}: ${a.map(v => v.toFixed(4))}, expected ${b.map(v => v.toFixed(4))}`);
  const kept = (s, was, what) => { near([s.dist], [was.dist], was.dist * 1e-4, what + ' distance'); near(s.target, was.target, 1e-4, what + ' target'); };
  const dirOf = z => run(`T.mod.dirOf(${JSON.stringify(z)})`);
  const rect = { x: 800 - 40 - 92 - 14, y: 26, width: 120, height: 128 };
  const mouse = (type, [x, y], extra) => wc.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
  const press = async p => { mouse('mouseMove', p); await settle(50); mouse('mouseDown', p); await settle(40); mouse('mouseUp', p); await settle(200); await turned(); await shown(); };

  step('26 zones, six named buttons and a home button');
  assert.equal(await run("new Set([...T.host.querySelectorAll('[data-zone]')].map(e => e.dataset.zone)).size"), 26);
  assert.deepEqual(await run("[...T.host.querySelectorAll('button')].map(b => (b.tabIndex === 0 ? '' : '!') + b.getAttribute('aria-label'))"),
    ['top', 'front', 'right', 'back', 'left', 'bottom'].map(n => `Look from the ${n}`).concat('Home view'));
  await shot('iso-dark', rect, 4); await shot('window-dark');

  step('Every face looks from its side, the right way up, at the same distance');
  const start = await state(), ups = { top: [0, 1, 0], bottom: [0, -1, 0] };
  for (const n of ['front', 'top', 'right', 'back', 'bottom', 'left', 'top', 'front', 'bottom', 'top']) {
    await look(n);
    const s = await state();
    near(s.dir, await dirOf(n), 1e-4, n); near(s.up, ups[n] || [0, 0, 1], 1e-4, n + ' up'); kept(s, start, n);
  }
  for (const n of ['front', 'top', 'right', 'back', 'left', 'bottom']) { await look(n); await shot(`${n}-dark`, rect, 4); }
  // a top view made by the app's own button (which leaves Y up) then works the same
  await run("T.viewer.view('top')"); await settle(200); await look('front');
  near((await state()).up, [0, 0, 1], 1e-4, 'front after view(top)');

  step('A real click on a corner gives the iso view; hidden faces take no clicks');
  await run("T.viewer.fit(new T.THREE.Vector3(1, -1.2, 0.9))"); await shown();
  const was = await state();
  assert.deepEqual(await run(`(() => { const seen = new Set(), c = T.mid(T.host.firstChild);
    for (let x = -46; x <= 46; x += 3) for (let y = -46; y <= 46; y += 3) { const f = document.elementFromPoint(c[0] + x, c[1] + y)?.closest('.vcube-face'); if (f) seen.add(f.dataset.face); }
    return [...seen].sort(); })()`), ['front', 'right', 'top']);
  const corner = await run(`T.mid(T.host.querySelector('[data-face="front"] [data-zone="top-front-right"]'))`);
  mouse('mouseMove', corner);
  await until("T.host.querySelectorAll('.hot').length === 3", 'a corner lights up on three faces');
  await shot('hover-corner-dark', rect, 4);
  await press(corner);
  let s = await state(); near(s.dir, await dirOf('top-front-right'), 1e-4, 'corner'); near(s.up.slice(2), [Math.sqrt(2 / 3)], 1e-4, 'corner up'); kept(s, was, 'corner');

  step('Dragging orbits; its release is not a click');
  const centre = await run('T.mid(T.host.firstChild)');
  mouse('mouseMove', centre); await settle(50); mouse('mouseDown', centre);
  for (let i = 1; i <= 6; i++) { mouse('mouseMove', [centre[0] - i * 4, centre[1] + i], { modifiers: ['leftButtonDown'] }); await settle(30); }
  await settle(800); await shown(); const dragged = await state();
  mouse('mouseUp', [centre[0] - 24, centre[1] + 6]); await settle(500);
  const after = await state();
  assert.ok(Math.hypot(...dragged.dir.map((v, i) => v - s.dir[i])) > 0.1, 'the drag turned the view'); kept(dragged, s, 'drag');
  near(after.pos, dragged.pos, 1e-3, 'nothing moved on release');
  await press(await run(`T.mid(T.face('top'))`)); near((await state()).dir, await dirOf('top'), 1e-4, 'the next click works');

  step('The turn is eased, and grabbing the view during it wins');
  // the clock is held so the half-way point can be looked at
  const half = await run(`new Promise(done => { const real = performance.now.bind(performance); let t = real(); performance.now = () => t;
    T.face('front').click(); t += 125; requestAnimationFrame(() => { const s = T.state(); T.viewer.controls.dispatchEvent({ type: 'start' }); performance.now = real; done(s); }); })`);
  const tilt = v => Math.acos(v.dir[2]) * 180 / Math.PI;
  near([tilt(half)], [45], 0.5, 'half way from above to the front');
  await settle(1200); near((await state()).pos, half.pos, 1e-3, 'the turn stopped');

  step('No turning animation with reduced motion');
  near(await run("(() => { const real = matchMedia; window.matchMedia = () => ({ matches: true }); T.face('right').click(); window.matchMedia = real; return T.state().dir; })()"), [1, 0, 0], 1e-5, 'at once');

  step('Home fits the part from the usual corner');
  await run("T.viewer.camera.position.multiplyScalar(3); T.host.querySelector('.vcube-home').click()"); await settle(300);
  s = await state(); const l = Math.hypot(1, 1.2, 0.9); near(s.dir, [1 / l, -1.2 / l, 0.9 / l], 1e-4, 'home'); near(s.target, [0, 0, 0], 0.01, 'home target');

  step('Nothing is redrawn or rewritten while idle');
  await settle(1500);
  const idle = await run("new Promise(r => { let writes = 0; const m = new MutationObserver(l => writes += l.length); m.observe(T.host, { subtree: true, attributes: true, childList: true }); const d = T.draws; setTimeout(() => { m.disconnect(); r({ writes, draws: T.draws - d }); }, 1500); })");
  console.log(`  in 1.5 s: ${idle.writes} changes to the cube, ${idle.draws} heartbeat draws by the viewer`);
  assert.equal(idle.writes, 0); assert.ok(idle.draws <= 3, 'only the slow heartbeat');

  step('Keyboard focus shows the home button and names a face on the far side');
  await run("T.host.querySelector('.vcube-home').blur()");
  wc.focus(); await run("T.face('top').focus()");
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: ['shift'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: ['shift'] }); await settle(80);
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' }); await settle(80);
  for (let i = 0; i < 3; i++) { wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' }); await settle(80); }
  assert.equal(await run("T.host.querySelector('.vcube-tip').textContent"), 'BACK');
  await shot('focus-back-dark', rect, 4);
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' }); wc.sendInputEvent({ type: 'char', keyCode: '\r' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' }); await settle(200); await turned();
  near((await state()).dir, [0, 1, 0], 1e-4, 'Enter on the focused face');

  step('Light theme');
  await run("document.activeElement.blur(); document.documentElement.dataset.theme = 'light'; T.viewer.setTheme(false); T.viewer.fit(new T.THREE.Vector3(1, -1.2, 0.9))");
  mouse('mouseMove', [200, 300]); await settle(200); await shown();
  await shot('iso-light', rect, 4); await shot('window-light');
  const edge = await run(`T.mid(T.host.querySelector('[data-face="front"] [data-zone="top-front"]'))`);
  mouse('mouseMove', edge); await until("T.host.querySelectorAll('.hot').length === 2", 'an edge lights up on two faces'); await shot('hover-edge-light', rect, 4);
  await look('top'); await shot('top-light', rect, 4);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('desktop view cube test passed');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
