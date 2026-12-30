import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createFake } from '../scripts/fake-ncsender.mjs';
import { postProcess } from '../public/js/post.js';
import { parseFirmware, mapToMachine, diffMachine, applyMachine } from '../public/js/ncsender.js';
import { validateHost, validatePort, busyReason } from '../server/ncsender.js';
import { startServer } from '../server/index.js';

// parseFirmware shapes
const a = parseFirmware({ board: 'B', settings: { 110: '5000', '$111': { value: '4000' }, 999: 'abc' } });
assert.deepEqual(a.settings, { 110: 5000, 111: 4000 });
assert.equal(a.board, 'B');
const b = parseFirmware({ settings: [{ id: 110, value: '100' }, { key: '$111', value: 200 }, { setting: '112', value: 'x' }] });
assert.deepEqual(b.settings, { 110: 100, 111: 200 });
const c = parseFirmware({ groups: [{ name: 'g', settings: [{ id: '120', value: '500' }] }], settings: [{ name: 'g2', settings: [{ id: 121, value: '7' }] }] });
assert.deepEqual(c.settings, { 120: 500, 121: 7 });

// mapToMachine
const fw = parseFirmware({ board: 'BlackBox X32', protocol: 'grblHAL', settings: { 110: 5000, 111: 4000, 112: 1500, 120: 500, 121: 400, 122: 200, 11: 0.01, 130: 330, 131: 320, 132: 150, 30: 24000, 31: 8000, 13: 0, 22: 7, 341: 3 } });
const cur = { name: 'Generic CNC router', limits: { maxFeedXY: 3000, maxFeedZ: 1000, rapid: 3000, maxRPM: 24000, minRPM: 0, controller: 'grbl' }, accel: { x: 500, y: 500, z: 500 }, junction: 0.01, envelope: { max: [300, 320, 100] } };
const m = mapToMachine(fw, cur);
assert.equal(m.limits.maxFeedXY, 4000); assert.equal(m.limits.rapid, 4000);
assert.equal(m.limits.maxFeedZ, 1500); assert.equal(m.limits.maxRPM, 24000); assert.equal(m.limits.minRPM, 8000);
assert.equal(m.limits.controller, 'grblHAL');
assert.deepEqual(m.accel, { x: 500, y: 400, z: 200 });
assert.equal(m.junction, 0.01); assert.deepEqual(m.envelopeMax, [330, 320, 150]);
assert.equal(m.name, 'BlackBox X32');
assert.equal(m.info.toolChange, 3); assert.equal(m.info.homing, 7); assert.equal(m.info.inchReports, 0);
assert.match(m.info.toolChangeText, /sensor at the G59\.3 position/);
assert.equal(mapToMachine(fw, { ...cur, name: 'Mine' }).name, undefined);
const sparse = mapToMachine(parseFirmware({ settings: { 112: 900 } }), cur);
assert.deepEqual(Object.keys(sparse.limits), ['maxFeedZ', 'controller']); assert.equal(sparse.limits.controller, 'grbl');
assert.equal(sparse.accel, undefined); assert.equal(sparse.envelopeMax, undefined);

// diffMachine / applyMachine
const d = diffMachine(cur, m);
const keys = d.map(x => x.key).sort();
assert.deepEqual(keys, ['envelope.max.0', 'envelope.max.2', 'accel.y', 'accel.z', 'limits.controller', 'limits.maxFeedXY', 'limits.maxFeedZ', 'limits.minRPM', 'limits.rapid', 'name'].sort());
const x = d.find(r => r.key === 'envelope.max.0');
assert.deepEqual([x.label, x.from, x.to, x.unit], ['X travel', 300, 330, 'mm']);
assert.equal(diffMachine(cur, { junction: 0.01 + 1e-9 }).length, 0);
const cp = structuredClone(cur);
{ // a work area that doesn't start at 0 (CAD machine): travel is compared and applied as a size
  const c = { ...cur, envelope: { min: [309.8, 146.9, 928.7], max: [639.8, 480.7, 1063.7] } }, p = mapToMachine({ settings: { 130: 330, 132: 120 } }, c), dd = diffMachine(c, p).filter(r => r.key.startsWith('envelope'));
  assert.deepEqual(dd.map(r => [r.key, r.from, r.to]), [['envelope.max.2', 135, 120]]);
  assert.deepEqual(applyMachine(structuredClone(c), p, ['envelope.max.2']).envelope.max, [639.8, 480.7, 1048.7]);
}
applyMachine(cp, m, ['envelope.max.0', 'accel.z', 'name']);
assert.deepEqual(cp.envelope.max, [330, 320, 100]); assert.equal(cp.accel.z, 200); assert.equal(cp.accel.y, 500); assert.equal(cp.name, 'BlackBox X32'); assert.equal(cp.limits.maxFeedXY, 3000);

// host validation
await assert.rejects(validateHost('8.8.8.8'));
await assert.rejects(validateHost('172.32.0.1'));
await assert.rejects(validateHost('bad host!'));
for (const h of ['192.168.1.20', '10.0.0.5', '172.16.5.5', '169.254.1.1', '127.0.0.1', 'localhost', '::1']) assert.equal(await validateHost(h), h);
assert.equal(validatePort(undefined), 8090); assert.throws(() => validatePort(70000)); assert.throws(() => validatePort('abc'));

// the proxy against a fake that answers like ncSender v2.0.271
const fakes = [];
async function fake(o) {
  const app = createFake(o), s = http.createServer(app).listen(0, '127.0.0.1');
  await once(s, 'listening'); fakes.push(s);
  return { ...app.locals, at: app.locals, host: '127.0.0.1', port: s.address().port };
}
const appPort = await startServer(0);
const base = `http://127.0.0.1:${appPort}/api/ncsender`;
const get = async (p, f) => (await fetch(`${base}${p}${p.includes('?') ? '&' : '?'}host=${f.host}&port=${f.port}`)).json();
const post = async (f, content, filename = 't.nc') => (await fetch(base + '/load', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ host: f.host, port: f.port, content, filename }) })).json();

// success
const ok = await fake();
assert.deepEqual((await get('/status', ok)).status, { isConnected: true, connected: true, status: 'Idle', senderStatus: 'idle', job: null, tool: 1 });
const fwr = await get('/firmware?refresh=1', ok);
assert.ok(ok.seen.includes('GET /api/firmware?refresh=true'));
const real = parseFirmware(fwr.firmware), rm = mapToMachine(real, {});
assert.equal(real.version, '1.1f.20250407:'); assert.equal(real.board, 'BlackBox X32'); assert.equal(real.protocol, 'grblhal');
assert.equal(real.settings[341], 0); assert.equal(real.settings[22], 7); assert.equal(rm.info.pulloff, 1); assert.equal(rm.limits.controller, 'grblHAL');
assert.deepEqual(rm.envelopeMax, [330, 330, 150]);
assert.deepEqual((await get('/tools', ok)).tools.map(t => t.number), [1, 7], 'T numbers, not database ids or slots');
assert.deepEqual(await post(ok, 'G0 X1\n', 'a/..\\b\u0001?.nc'), { ok: true });
assert.deepEqual(ok.at.loads, [{ filename: 'a___b__.nc', content: 'G0 X1\n' }]);
assert.ok(!ok.seen.some(x => /job|send-command|start/.test(x)), 'nothing that could start the program');
assert.equal((await post(ok, '')).ok, false);

// big program
const big = 'G1 X10.000 Y10.000 F1000\n'.repeat(1_300_000); // about 30 MB
assert.deepEqual(await post(ok, big), { ok: true }); assert.equal(ok.at.loads.at(-1).content.length, big.length);

// not connected, and settings never read
const off = await fake({ connected: false });
const offSt = (await get('/status', off)).status;
assert.equal(offSt.connected, false); assert.equal(offSt.status, 'disconnected');
assert.equal((await get('/firmware', off)).firmware.protocol, undefined);
const offLoad = await post(off, 'G0 X1\n');
assert.equal(offLoad.ok, true); assert.match(offLoad.warning, /not connected/);
const never = await get('/firmware', await fake({ connected: false, settingsRead: false }));
assert.equal(never.ok, false); assert.match(never.error, /not read your machine/);
assert.deepEqual(parseFirmware({ version: null, firmwareVersion: null, groups: {}, settings: {} }).settings, {});

// busy: nothing is loaded and the controller is not asked for its settings
for (const o of [{ job: 'running' }, { job: 'paused' }, { machine: 'Hold' }, { machine: 'Run' }, { job: 'running', connected: false }]) {
  const f = await fake(o), r = await post(f, 'G0 X1\n');
  assert.equal(r.ok, false, JSON.stringify(o)); assert.match(r.error, /^Not sent/); assert.equal(f.at.loads.length, 0);
  await get('/firmware?refresh=1', f);
  assert.ok(f.seen.includes('GET /api/firmware'), 'no refresh while busy');
}
assert.equal(busyReason({ jobLoaded: { status: 'completed' }, machineState: { connected: true, status: 'Idle' }, senderStatus: 'idle' }), '');

// error replies
const failing = async (p, reply) => post(await fake({ fail: { [p]: reply } }), 'G0 X1\n');
assert.match((await failing('/api/gcode-files/load-temp', [500])).error, /refused the program \(error 500\)$/);
assert.match((await failing('/api/gcode-files/load-temp', [400, 'Content and filename are required'])).error, /error 400\): Content and filename/);
assert.match((await failing('/api/gcode-files/load-temp', [413])).error, /too big/);
const unsure = await fake({ fail: { '/api/server-state': [500, { error: 'boom' }] } });
const ur = await post(unsure, 'G0 X1\n');
assert.equal(ur.ok, false); assert.match(ur.error, /boom/); assert.equal(unsure.at.loads.length, 0, 'not loaded when it cannot be told whether a job is running');

// older ncSender: no load-temp, server state or active tool list
const old = await fake({ old: true });
assert.deepEqual(await post(old, 'G0 X1\n'), { ok: true });
assert.deepEqual(old.at.loads, [{ filename: 't.nc', content: 'G0 X1\n', multipart: true }]);
assert.equal((await get('/tools', old)).tools.length, 2);

// tool length sensor programs, as our post writes them
const tool = { number: 1, name: 'flat (6)', type: 'flat', diameter: 6 };
const job = [{ op: { name: 'p', type: 'profile', feeds: { rpm: 10000, feed: 500, plunge: 100 } }, tool, moves: new Float32Array([0, 0, 0, 5, 2, 0, 0, -1, 1, 10, 0, -1]) }];
const code = (by, sensorStart) => postProcess(job, { post: 'grblHAL', units: 'mm', toolChange: 'sensor', sensor: { by, check: true }, sensorStart, safeZ: 10, homed: true });
for (const start of ['zero', 'keep']) { // grblHAL measuring by itself can't go through ncSender
  const f = await fake(), r = await post(f, code('grblhal', start));
  assert.equal(r.ok, false, start); assert.match(r.error, /Sensor is measured by/); assert.equal(f.at.loads.length, 0);
}
const byPlugin = code('ncsender');
assert.deepEqual(await post(ok, byPlugin), { ok: true });
const bare = await fake({ plugins: ['com.example.dustboot'] });
assert.match((await post(bare, byPlugin)).error, /Manual Tool Changer plugin/); assert.equal(bare.at.loads.length, 0);
assert.match((await post(await fake({ tool: 0 }), byPlugin)).warning, /BEFORE you set Z zero/);
assert.deepEqual(await post(await fake({ tool: 0, toolLengthSet: true }), byPlugin), { ok: true });

const bad = await fetch(`${base}/status?host=8.8.8.8`);
assert.equal(bad.status, 400); assert.equal((await bad.json()).ok, false);
const down = await get('/status', { host: '127.0.0.1', port: 1 });
assert.equal(down.ok, false); assert.match(down.error, /isn't answering at 127\.0\.0\.1:1/);

for (const s of fakes) { s.closeAllConnections(); await new Promise(r => s.close(r)); }
console.log('ncsender tests passed');
// The app server handle isn't exposed by startServer(), so exit explicitly, but only after
// pending socket closes have finished (avoids a libuv assert on Windows).
process.exitCode = 0;
setTimeout(() => process.exit(0), 100);
