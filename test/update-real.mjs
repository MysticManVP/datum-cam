// Real update test with built exes from dist\, against a release server on 127.0.0.1. Run before each release, after npm run dist:
//   node test/update-real.mjs [oldVersion] [newVersion]      (default: the two newest in dist)
// It installs and uninstalls Datum CAM, so it refuses to run where Datum CAM or its profile already exists.
// Not part of npm test. The restarted app has no test hooks (it is started through WMI), so it asks GitHub for updates as usual.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const repo = path.dirname(path.dirname(self));
const argv = process.argv.slice(2);
const logArg = argv.find(a => a.startsWith('--log='))?.slice(6);
const versions = argv.filter(a => !a.startsWith('--'));
const PORT = 47831, LOCAL = process.env.LOCALAPPDATA, ROAM = process.env.APPDATA;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const psq = s => String(s).replace(/'/g, "''");
const ps = cmd => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from("$ProgressPreference='SilentlyContinue';" + cmd, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const say = (...a) => { const line = a.join(' '); if (logArg) fs.appendFileSync(logArg, line + '\n'); else console.log(line); };
const wmiStart = cmd => Number(ps(`$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${psq(cmd)}' }; if ($r.ReturnValue) { exit 1 }; $r.ProcessId`));

// Some shells (packaged apps) see their own copy of AppData and the registry. The app's update helper is started
// through WMI and sees the real ones, so the whole test must run there too.
async function privateView() {
  const canary = path.join(LOCAL, `datum-view-check-${process.pid}`), out = path.join(os.tmpdir(), `datum-view-check-${process.pid}.txt`);
  fs.writeFileSync(canary, 'x');
  try {
    wmiStart(`powershell.exe -NoProfile -WindowStyle Hidden -Command "Set-Content -LiteralPath '${psq(out)}' (Test-Path -LiteralPath '${psq(canary)}')"`);
    for (let i = 0; i < 60; i++) { await sleep(500); const t = fs.existsSync(out) && fs.readFileSync(out, 'utf8').trim(); if (t) return t !== 'True'; }
    throw new Error('the WMI check did not answer');
  } finally { fs.rmSync(canary, { force: true }); fs.rmSync(out, { force: true }); }
}

async function relaunchOutside() {
  const log = path.join(os.tmpdir(), `datum-update-real-${process.pid}.log`);
  fs.writeFileSync(log, '');
  const pid = wmiStart(`"${process.execPath}" "${self}" ${versions.join(' ')} "--log=${log}"`);
  console.log(`this shell has a private view of AppData: running through WMI (pid ${pid}), log ${log}`);
  let at = 0;
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let more = true; more;) {
    more = alive();
    await sleep(1000);
    const text = fs.readFileSync(log, 'utf8'); process.stdout.write(text.slice(at)); at = text.length;
  }
  process.exit(/^ALL PASSED$/m.test(fs.readFileSync(log, 'utf8')) ? 0 : 1);
}

/* ---------- what is on the PC ---------- */
const profiles = () => ['Datum CAM', 'datum-cam', 'Vanguard AI', 'AI CAM'].map(n => path.join(ROAM, n)).filter(p => fs.existsSync(p));
const uninstallEntries = () => JSON.parse(ps(`ConvertTo-Json -Compress @(Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall,HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall -EA SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object DisplayName -match 'Datum CAM' | Select-Object DisplayName,DisplayVersion,InstallLocation,QuietUninstallString,UninstallString)`) || '[]');
const shortcuts = () => [path.join(os.homedir(), 'Desktop', 'Datum CAM.lnk'), path.join(ROAM, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Datum CAM.lnk')].filter(p => fs.existsSync(p));
const appDirs = () => [ROAM, LOCAL, path.join(LOCAL, 'Programs')].flatMap(d => fs.existsSync(d) ? fs.readdirSync(d).filter(n => /datum/i.test(n)).map(n => path.join(d, n)) : []);
// Datum CAM processes, leaving out copies run from this project folder
const procs = () => JSON.parse(ps(`ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'Datum CAM.exe' -or $_.Name -like 'Datum-CAM*.exe' } | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath)`) || '[]')
  .filter(p => !String(p.ExecutablePath || '').toLowerCase().startsWith(repo.toLowerCase() + path.sep));
const portFree = port => new Promise(r => { const s = net.createServer().once('error', () => r(false)).listen(port, '127.0.0.1', () => s.close(() => r(true))); });
const installedExe = () => uninstallEntries().length ? [path.join(LOCAL, 'Programs', 'datum-cam'), path.join(LOCAL, 'Programs', 'Datum CAM')].map(d => path.join(d, 'Datum CAM.exe')).find(p => fs.existsSync(p)) : undefined;
const startupLog = () => { try { return fs.readFileSync(path.join(ROAM, 'Datum CAM', 'startup.log'), 'utf8'); } catch { return ''; } };
const version = async (port = PORT) => { try { return (await (await fetch(`http://127.0.0.1:${port}/api/version`, { signal: AbortSignal.timeout(2000) })).json()).version; } catch { return null; } };
async function until(what, fn, seconds = 120) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) { const v = await fn(); if (v) return v; }
  throw new Error('timed out waiting for ' + what);
}

/* ---------- release server ---------- */
let fault = null, files = {}, newVersion = '';
function releaseServer() {
  return new Promise(resolve => {
    const srv = http.createServer((q, r) => {
      const base = `http://127.0.0.1:${srv.address().port}`;
      if (q.url === '/latest') {
        r.setHeader('content-type', 'application/json');
        return r.end(JSON.stringify({ tag_name: 'v' + newVersion, html_url: base, body: 'update test', assets: Object.entries(files).map(([name, f]) => ({
          name, size: f.size, browser_download_url: `${base}/${name}`,
          digest: fault === 'no checksum' ? null : 'sha256:' + (fault === 'wrong checksum' ? '0'.repeat(64) : f.sha) })) }));
      }
      const f = files[q.url.slice(1)];
      if (!f) { r.statusCode = 404; return r.end(); }
      r.writeHead(200, { 'content-length': f.size });
      if (fault === 'broken download') return r.write(fs.readFileSync(f.path).subarray(0, 1 << 20), () => setTimeout(() => r.destroy(), 200));
      fs.createReadStream(f.path).pipe(r);
    }).listen(0, '127.0.0.1', () => resolve(srv));
  });
}

/* ---------- drive the app's own page (DevTools protocol) ---------- */
let api = '', debugNext = 9400 + process.pid % 300;
async function open(exe) {
  const debug = debugNext++;
  const child = spawn(exe, [`--remote-debugging-port=${debug}`], { stdio: 'ignore', env: { ...process.env, DATUM_UPDATE_API: api, DATUM_UPDATE_ALLOW_HTTP_LOCAL: '1' } });
  const page = await until('the window of ' + path.basename(exe), async () => {
    try { return (await (await fetch(`http://127.0.0.1:${debug}/json/list`)).json()).find(t => t.type === 'page' && /^http:\/\/localhost:\d+/.test(t.url)); } catch { return null; }
  });
  const ws = new WebSocket(page.webSocketDebuggerUrl), wait = new Map();
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = e => { const m = JSON.parse(e.data); wait.get(m.id)?.(m); };
  let id = 0;
  const send = (method, params) => new Promise(r => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async js => { const m = await send('Runtime.evaluate', { expression: js, returnByValue: true, awaitPromise: true }); if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.text); return m.result?.result?.value; };
  await until('the page to load', () => run('document.readyState === "complete"'));
  return { child, run, port: Number(new URL(page.url).port) };
}
// close windows the normal way (as the user would), then make sure nothing of ours is left
async function closeAll() {
  for (const p of procs()) try { execFileSync('taskkill', ['/PID', String(p.ProcessId)], { stdio: 'ignore' }); } catch {}
  try { await until('the app to close', () => !procs().length, 30); }
  catch { for (const p of procs()) try { process.kill(p.ProcessId); } catch {} await until('the app to stop', () => !procs().length, 30); }
}
const mark = (app, value) => app.run(`localStorage.setItem('datum.updateTest', ${JSON.stringify(value)}); localStorage.getItem('datum.updateTest')`);
const marked = app => app.run(`localStorage.getItem('datum.updateTest')`);
const pressUpdate = app => app.run(`(async () => {
  for (let i = 0; i < 120 && !document.querySelector('.upd-pill:not(.hidden)'); i++) await new Promise(r => setTimeout(r, 500));
  if (!document.querySelector('.upd-overlay')) document.querySelector('.upd-pill').click();
  document.querySelector('.upd-box button.primary').click(); return true; })()`);

let failed = 0;
const check = (ok, what) => { say((ok ? 'ok    ' : 'FAIL  ') + what); if (!ok) failed++; };

async function badDownloads(app, old) {
  const dir = path.join(os.tmpdir(), 'Datum CAM update');
  for (const f of ['wrong checksum', 'broken download', 'no checksum']) {
    fault = f;
    await app.run(`(() => { const s = document.querySelector('.upd-status'); if (s) s.className = 'upd-status'; })()`);
    await pressUpdate(app);
    const msg = await until('the error for ' + f, () => app.run(`document.querySelector('.upd-status.err')?.textContent || ''`), 180);
    const names = () => fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    for (let i = 0; i < 10 && names().length; i++) await sleep(1000); // Windows can hold a new file for a moment
    const left = names();
    check((await version(app.port)) === old && !left.length, `${f}: app still runs ${old}, leftovers [${left}], says "${msg}"`);
  }
  fault = null;
}

// press Update, then wait for the old copy to quit and the installed new one to answer
async function update(app, old) {
  const before = procs().map(p => p.ProcessId);
  await pressUpdate(app);
  await until('the old copy to quit', () => !procs().some(p => before.includes(p.ProcessId)), 240);
  await until(`${newVersion} to answer on port ${PORT}`, async () => (await version()) === newVersion, 300);
  const log = startupLog();
  check(installedExe() && log.includes(`v${newVersion} mode=installed`), `updated ${old} -> ${newVersion}; restarted copy answers ${newVersion} on ${PORT}, mode=installed`);
  check(uninstallEntries()[0]?.DisplayVersion === newVersion && shortcuts().length === 2, `Windows lists version ${uninstallEntries()[0]?.DisplayVersion}; ${shortcuts().length} shortcuts`);
  await sleep(8000);
  await closeAll();
  const app2 = await open(installedExe());
  check(app2.port === PORT && (await marked(app2)) === 'saved in ' + old, `saved data after the update: ${await marked(app2)} (port ${app2.port})`);
  await closeAll();
}

async function install(setup) {
  execFileSync(setup, ['/S'], { timeout: 300000 });
  return until('the install', installedExe);
}
async function removeAll(made) {
  await closeAll();
  for (const e of uninstallEntries()) {
    const m = /^"([^"]+)"/.exec(e.QuietUninstallString || e.UninstallString || '');
    if (m && m[1].toLowerCase().startsWith(LOCAL.toLowerCase())) { execFileSync(m[1], ['/currentuser', '/S'], { timeout: 300000 }); await until('the uninstall', () => !uninstallEntries().length && !fs.existsSync(m[1]), 180); }
  }
  await sleep(3000);
  for (const d of [...appDirs(), ...made]) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (e) { say('could not remove', d, e.code); }
}

async function main() {
  const dist = path.join(repo, 'dist');
  const built = fs.readdirSync(dist).map(n => /^Datum-CAM-Setup-(\d+\.\d+\.\d+)\.exe$/.exec(n)?.[1]).filter(Boolean)
    .filter(v => fs.existsSync(path.join(dist, `Datum-CAM-${v}-portable.exe`))).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const [old, next] = versions.length === 2 ? versions : built.slice(-2);
  newVersion = next;

  const found = [...profiles(), ...appDirs(), ...shortcuts(), ...uninstallEntries().map(e => `installed: ${e.DisplayName} ${e.DisplayVersion}`), ...procs().map(p => `running: ${p.Name} (${p.ProcessId})`)];
  if (!(await portFree(PORT))) found.push(`port ${PORT} is in use`);
  if (found.length) { say('REFUSED: Datum CAM is already on this PC or in use; nothing was touched:\n  ' + found.join('\n  ')); process.exit(2); }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'datum-update-real-'));
  const copy = name => { const to = path.join(work, name); fs.copyFileSync(path.join(dist, name), to); return to; };
  const oldSetup = copy(`Datum-CAM-Setup-${old}.exe`), oldPortable = copy(`Datum-CAM-${old}-portable.exe`);
  for (const name of [`Datum-CAM-Setup-${next}.exe`, `Datum-CAM-${next}-portable.exe`]) {
    const p = copy(name);
    files[name] = { path: p, size: fs.statSync(p).size, sha: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') };
  }
  const newPortable = files[`Datum-CAM-${next}-portable.exe`].path;
  const srv = await releaseServer();
  api = `http://127.0.0.1:${srv.address().port}/latest`;
  const made = [work, path.join(os.tmpdir(), 'Datum CAM update')];
  say(`testing ${old} -> ${next}`);

  const step = async (name, fn) => { say('\n' + name); try { await fn(); } catch (e) { check(false, e.message); say(startupLog().trim()); } };
  try {
    await step('(a) installed copy updates itself', async () => {
      const app = await open(await install(oldSetup));
      check((await version(app.port)) === old && app.port === PORT, `installed ${old}, port ${app.port}`);
      await mark(app, 'saved in ' + old);
      await badDownloads(app, old);
      await update(app, old);
    });
    await removeAll([]);

    await step('(b) portable copy becomes an installed one', async () => {
      const app = await open(oldPortable);
      check((await version(app.port)) === old && app.port === PORT && !installedExe(), `portable ${old}, port ${app.port}`);
      await mark(app, 'saved in ' + old);
      await badDownloads(app, old);
      await update(app, old);
    });

    await step('(c) installed and portable at the same time', async () => {
      if (!installedExe()) await install(files[`Datum-CAM-Setup-${next}.exe`].path);
      for (const [first, second, label] of [[installedExe(), newPortable, 'installed then portable'], [newPortable, installedExe(), 'portable then installed'], [installedExe(), oldPortable, `installed then portable ${old}`]]) {
        const app = await open(first);
        await mark(app, 'both ' + label);
        const knocks = () => (startupLog().match(/ second-instance/g) || []).length, n = knocks(); // the first copy logs it
        const other = spawn(second, [], { stdio: 'ignore' });
        await until('the second copy to give up', () => other.exitCode !== null, 180);
        await sleep(2000);
        check(knocks() === n + 1 && (await version(app.port)) !== null && (await marked(app)) === 'both ' + label,
          `${label}: the second copy closed itself; the first stays on port ${app.port} with its data`);
        await closeAll();
      }
    });

    await step(`(d) another program holds port ${PORT}`, async () => {
      if (!installedExe()) await install(files[`Datum-CAM-Setup-${next}.exe`].path);
      let app = await open(installedExe());
      await mark(app, 'on the usual port'); await closeAll();
      const hold = net.createServer(); await new Promise(r => hold.listen(PORT, '127.0.0.1', r));
      app = await open(installedExe());
      say(`note  port ${app.port}: saved data reads ${await marked(app)}`);
      await closeAll(); await new Promise(r => hold.close(r));
      app = await open(installedExe());
      check(app.port === PORT && (await marked(app)) === 'on the usual port', `port free again: port ${app.port}, data back: ${await marked(app)}`);
    });
  } finally {
    srv.closeAllConnections(); srv.close();
    await removeAll(made);
    const left = [...profiles(), ...appDirs(), ...shortcuts(), ...uninstallEntries().map(e => e.DisplayName), ...procs().map(p => `${p.Name} ${p.ProcessId}`), ...made.filter(p => fs.existsSync(p)),
      ...fs.readdirSync(os.tmpdir()).filter(n => /^datum-cam-update-\d+\.ps1$/.test(n))];
    say(`\nleft behind: ${left.length ? left.join(', ') : 'nothing'}`);
  }
  say(failed ? `${failed} FAILED` : 'ALL PASSED');
  process.exit(failed ? 1 : 0);
}

if (process.platform !== 'win32') { console.log('Windows only'); process.exit(2); }
if (!logArg && await privateView()) await relaunchOutside();
else main().catch(e => { say('stopped: ' + (e.stack || e)); process.exit(1); });
