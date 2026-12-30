// Pretend ncSender for testing Datum CAM's integration: node scripts/fake-ncsender.mjs [port]
// Answers like ncSender v2.0.271 (addresses, JSON shapes, status codes, error bodies), only as far as Datum CAM uses it.
import express from 'express';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const VALUES = { 11: '0.010', 13: '0', 22: '7', 27: '1.000', 30: '24000', 31: '8000', 110: '5000', 111: '5000', 112: '1500', 120: '500', 121: '500', 122: '200', 130: '330', 131: '330', 132: '150', 341: '0' };
const toolInfo = (id, toolId, toolNumber, name, diameter) => ({ id, toolId, toolNumber, name, type: 'flat', diameter, offsets: { tlo: 0, x: 0, y: 0, z: 0 } });

// o: connected, settingsRead, job ('running' | 'paused' | ...), machine (status word), tool, toolLengthSet, plugins,
// old (no load-temp, server-state, active tools or plugin list), fail ({ path: [status, body] }). Change app.locals to
// alter it while running; app.locals.loads lists what was loaded.
export function createFake(o = {}) {
  const app = express();
  const s = Object.assign(app.locals, { connected: true, settingsRead: true, job: null, machine: 'Idle', tool: 1, toolLengthSet: false, plugins: ['com.ncsender.manualtoolchange'], old: false, fail: {}, loads: [], seen: [] }, o);
  const gone = res => res.status(404).end();
  app.use((q, r, next) => {
    s.seen.push(q.method + ' ' + q.url);
    const f = s.fail[q.path];
    if (!f) return next();
    r.status(f[0]); if (f[1] === undefined) r.end(); else r.json(f[1]);
  });
  app.use(express.json({ limit: '200mb' }));
  app.get('/api/health', (q, r) => r.json({ status: 'ok', timestamp: new Date().toISOString() }));
  app.get('/api/cnc/status', (q, r) => r.json({ isConnected: s.connected, status: s.connected ? 'connected' : 'disconnected' }));
  app.get('/api/server-state', (q, r) => s.old ? gone(r) : r.json({
    machineState: { connected: s.connected, status: s.connected ? s.machine : 'Unknown', tool: s.connected ? s.tool : 0, toolLengthSet: s.toolLengthSet, homed: true },
    senderStatus: !s.connected ? 'connecting' : s.machine === 'Hold' ? 'hold' : s.job === 'running' || s.machine === 'Run' ? 'running' : 'idle',
    greetingMessage: null,
    jobLoaded: s.job ? { filename: 'other.nc', currentLine: 12, totalLines: 900, status: s.job, isTemporary: true } : null,
    displayFirmware: true, displayConfig: false,
  }));
  // Values are text, keyed by setting number. "version" is ncSender's file format, not the controller's firmware.
  // Never read from a controller: empty, with nulls. "protocol" is left out when nothing is connected.
  app.get('/api/firmware', (q, r) => {
    const data = !s.settingsRead ? { version: null, firmwareVersion: null, groups: {}, settings: {} } : {
      version: '1.0', firmwareVersion: '1.1f.20250407:', timestamp: new Date().toISOString(), board: 'BlackBox X32',
      groups: { 9: { id: 9, parentId: 0, name: 'Stepper driver' } },
      settings: Object.fromEntries(Object.entries(VALUES).map(([k, value]) => [k, { id: Number(k), groupId: 9, name: `Setting ${k}`, dataType: 6, value }])),
    };
    if (s.connected) data.protocol = 'grblhal';
    r.json(data);
  });
  const library = () => [toolInfo(41, 1, null, '6mm flat', 6), toolInfo(42, 7, 2, '3mm ball', 3)];
  app.get('/api/tools', (q, r) => r.json(library()));
  app.get('/api/tools/active', (q, r) => s.old ? gone(r) : r.json(library()));
  app.get('/api/plugins/loaded', (q, r) => s.old ? gone(r) : r.json(s.plugins.map(id => ({ id, name: id, category: id.includes('tool') ? 'tool-changer' : 'utility', enabled: true }))));
  // The real one loads even while a job is running
  app.post('/api/gcode-files/load-temp', (q, r) => {
    if (s.old) return gone(r);
    const { content, filename } = q.body || {};
    if (content == null || filename == null) return r.status(400).json('Content and filename are required');
    s.loads.push({ filename, content });
    r.json({ success: true });
  });
  app.post('/api/gcode-files', express.raw({ type: 'multipart/form-data', limit: '200mb' }), (q, r) => {
    const body = q.body?.toString?.() || '', filename = /name="file"; filename="([^"]*)"/.exec(body)?.[1];
    if (!filename) return r.status(400).json({ error: 'No file provided' });
    s.loads.push({ filename, content: body.slice(body.indexOf('\r\n\r\n') + 4, body.lastIndexOf('\r\n--')), multipart: true });
    r.json({ success: true, filename });
  });
  app.use((err, q, r, next) => r.status(err.status || 500).end()); // too big: 413 with nothing in it
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2]) || 8090;
  const app = createFake();
  app.listen(port, '127.0.0.1', () => console.log(`Fake ncSender on http://127.0.0.1:${port}`));
  setInterval(() => { for (const l of app.locals.loads.splice(0)) console.log(`[fake ncSender] loaded "${l.filename}" (${l.content.length} characters)`); }, 500);
}
