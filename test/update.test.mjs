import assert from 'node:assert/strict';
import http from 'node:http';

process.env.DATUM_UPDATE_ALLOW_HTTP_LOCAL = '1';
delete process.env.PORTABLE_EXECUTABLE_FILE;
const { compareVersions, isAllowedHost, pickAssets, updatePlan, DEFAULT_API } = await import('../server/update.js');
const { startServer } = await import('../server/index.js');

// updates come from the repository's permanent number: an account name can change hands
assert.match(DEFAULT_API, /^https:\/\/api\.github\.com\/repositories\/\d+\/releases\/latest$/);

// compareVersions
assert.equal(compareVersions('1.7.1', '1.7.0'), 1);
assert.equal(compareVersions('1.7.0', '1.7.0'), 0);
assert.equal(compareVersions('v1.8.0', '1.7.9'), 1);
assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
assert.equal(compareVersions('1.2.3', 'v1.2.4'), -1);
assert.equal(compareVersions('2.0.0-beta.1', '2.0.0'), -1);
assert.equal(compareVersions('2.0.0', '2.0.0-rc.1'), 1);
assert.equal(compareVersions('2.0.0-beta.2', '2.0.0-beta.10'), -1);
assert.equal(compareVersions('2.0.0-alpha', '2.0.0-beta'), -1);
assert.equal(compareVersions('1.2', '1.2.0'), 0);

const both = pickAssets([{ name: 'Datum-CAM-2.1.0-portable.exe' }, { name: 'Datum-CAM-Setup-2.1.0.exe' }]);
assert.equal(both.setup.name, 'Datum-CAM-Setup-2.1.0.exe');
assert.equal(both.portable.name, 'Datum-CAM-2.1.0-portable.exe');
assert.deepEqual(updatePlan('portable', both, '2.1.0', '2.1.0'), {
  available: false, canAutoUpdate: true, useInstaller: true, installOffer: true,
});
assert.deepEqual(updatePlan('installed', both, '2.1.0', '2.0.0'), {
  available: true, canAutoUpdate: true, useInstaller: true, installOffer: false,
});
assert.equal(updatePlan('portable', both, '2.1.0', '2.2.0').installOffer, false);
const portableOnly = pickAssets([both.portable]);
assert.equal(updatePlan('installed', portableOnly, '2.1.0', '2.0.0').canAutoUpdate, false);
assert.equal(updatePlan('portable', portableOnly, '2.1.0', '2.0.0').useInstaller, false);

// isAllowedHost
for (const u of ['https://github.com/a/b', 'https://api.github.com/x', 'https://objects.githubusercontent.com/y', 'https://release-assets.githubusercontent.com/z'])
  assert.equal(isAllowedHost(u), true, u);
for (const u of ['http://github.com/a', 'https://evil.com/x', 'https://github.com.evil.com/x', 'https://notgithub.com', 'https://evilgithubusercontent.com/x', 'ftp://github.com', 'junk', 'http://localhost:1/x', 'http://example.com'])
  assert.equal(isAllowedHost(u), false, u);
assert.equal(isAllowedHost('http://127.0.0.1:5000/x'), true);
delete process.env.DATUM_UPDATE_ALLOW_HTTP_LOCAL;
assert.equal(isAllowedHost('http://127.0.0.1:5000/x'), false);
process.env.DATUM_UPDATE_ALLOW_HTTP_LOCAL = '1';

// fake release server
let release = null;
const fake = http.createServer((q, r) => {
  if (!release) { r.statusCode = 500; return r.end('boom'); }
  r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(release));
}).listen(0, '127.0.0.1');
await new Promise(r => fake.once('listening', r));
const api = `http://127.0.0.1:${fake.address().port}/latest`;
process.env.DATUM_UPDATE_API = api;

const appPort = await startServer(0);
const check = async () => (await fetch(`http://127.0.0.1:${appPort}/api/update/check?force=1`)).json();
const asset = v => ({ name: `Datum-CAM-${v}-portable.exe`, size: 1234, browser_download_url: `https://github.com/x/y/releases/download/v${v}/Datum-CAM-${v}-portable.exe` });

release = { tag_name: 'v9.9.9', html_url: 'https://github.com/x/y/releases/tag/v9.9.9', body: 'x'.repeat(3000), assets: [{ name: 'other.zip', size: 1 }, asset('9.9.9')] };
let d = await check();
assert.equal(d.available, true); assert.equal(d.latest, '9.9.9'); assert.equal(d.canAutoUpdate, false);
assert.equal(d.size, 1234); assert.equal(d.notes.length, 1500); assert.match(d.url, /releases\/tag/);

const cur = (await import('node:fs')).readFileSync(new URL('../package.json', import.meta.url), 'utf8').match(/"version":\s*"([^"]+)"/)[1];
release = { tag_name: 'v' + cur, html_url: 'u', body: '', assets: [asset(cur)] };
d = await check();
assert.equal(d.available, false); assert.equal(d.current, cur);

// apply without portable build is refused cleanly
const ap = await fetch(`http://127.0.0.1:${appPort}/api/update/apply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
assert.match((await ap.text()), /"type":"error"/);

// failed downloads: a plain message, no installer left behind, and the app keeps running
const { UPDATE_DIR, buildInstallerScript } = await import('../server/update.js');
const fsm = await import('node:fs'), { createHash } = await import('node:crypto');
const payload = Buffer.alloc(200000, 7);
let cut = false;
const files = http.createServer((q, r) => { r.writeHead(200, { 'content-length': payload.length }); if (cut) return r.write(payload.subarray(0, 1000), () => r.destroy()); r.end(payload); }).listen(0, '127.0.0.1');
await new Promise(r => files.once('listening', r));
const setup = digest => ({ name: 'Datum-CAM-Setup-9.9.9.exe', size: payload.length, digest, browser_download_url: `http://127.0.0.1:${files.address().port}/setup` });
process.env.PORTABLE_EXECUTABLE_FILE = 'C:\\nowhere\\Datum-CAM-portable.exe'; // portable mode, so apply runs
for (const [digest, broken, says] of [['sha256:' + '0'.repeat(64), false, /safety check/], [null, false, /no checksum/], ['sha256:' + createHash('sha256').update(payload).digest('hex'), true, /incomplete/]]) {
  cut = broken;
  release = { tag_name: 'v9.9.9', assets: [setup(digest)] };
  const text = await (await fetch(`http://127.0.0.1:${appPort}/api/update/apply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).text();
  assert.match(text, says);
  assert.equal(fsm.existsSync(`${UPDATE_DIR()}/Datum-CAM-Setup.exe`), false);
}
delete process.env.PORTABLE_EXECUTABLE_FILE;
files.closeAllConnections(); files.close();

// an installer that can't run: the old copy is opened again (stand-ins for both; Windows only)
if (process.platform === 'win32') {
  const { execFileSync } = await import('node:child_process');
  const dir = fsm.mkdtempSync((await import('node:os')).tmpdir() + '/datum-upd-test-');
  const bad = `${dir}\\setup.exe`, old = `${dir}\\old.cmd`, ran = `${dir}\\ran.txt`, ps1 = `${dir}\\go.ps1`;
  fsm.writeFileSync(bad, 'not a program');
  fsm.writeFileSync(old, '@echo off\r\necho ok> "%~dp0ran.txt"\r\n');
  fsm.writeFileSync(ps1, '\ufeff' + buildInstallerScript({ pid: 0, setup: bad, app: old }), 'utf8');
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { stdio: 'ignore', timeout: 60000 });
  for (let i = 0; i < 50 && !fsm.existsSync(ran); i++) await new Promise(r => setTimeout(r, 200));
  assert.equal(fsm.existsSync(ran), true, 'old copy reopened');
  assert.equal(fsm.existsSync(bad), false, 'bad installer removed');
  fsm.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

release = null; // API returns 500
d = await check();
assert.equal(d.available, false); assert.ok(d.error);
fake.closeAllConnections();
await new Promise(r => fake.close(r)); // unreachable
d = await check();
assert.equal(d.available, false); assert.ok(d.error);

console.log('update tests passed');
// The app server handle isn't exposed by startServer(), so exit explicitly, but only after
// pending socket closes have finished (avoids a libuv assert on Windows).
process.exitCode = 0;
setTimeout(() => process.exit(0), 100);
