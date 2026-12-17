// The Fusion export script: it never changes the design, its file opens in Datum CAM, and the app can install it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';
import { machineFromExport } from '../public/js/machinecad.js';
import { installFusionScript, fusionApiDir } from '../server/fusion.js';

const script = 'fusion/DatumCAMExport/DatumCAMExport.py', src = fs.readFileSync(script, 'utf8');
const code = src.split('\n').map(l => l.replace(/(^|\s)#.*$/, '')).join('\n');
// the only properties it may set are on its own save and progress windows
const sets = [...code.matchAll(/^\s*([A-Za-z_][\w.]*\.\w+)\s*(?:[+\-*/]?=)(?!=)/gm)].map(m => m[1]);
assert.deepEqual([...new Set(sets.map(s => s.split('.')[0]))].sort(), ['dialog', 'progress'], 'sets nothing on the design');
// and nothing that edits, saves or runs commands
assert.doesNotMatch(code, /\.(add|addNew\w*|create(?!FileDialog|ProgressDialog|MeshCalculator)\w*|delete\w*|deleteMe|save|saveAs|close|execute\w*|move\w*|setTransform|activate|capture\w*|snapshots|import\w*|undo)\(/);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'datum-fusion-'));
try {
  const py = ['python', 'python3'].find(p => spawnSync(p, ['--version']).status === 0);
  if (!py) console.log('  (Python not found: skipped running the script)');
  else {
    const out = path.join(tmp, 'm.datummachine'), r = spawnSync(py, ['-B', 'test/fusion_fake.py', out, script], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Saved 2 parts and 2 sliding joint/); assert.match(r.stdout, /Y: 330\.0 mm of travel/); assert.match(r.stdout, /Free: no limits set/);
    const d = machineFromExport(unzipSync(new Uint8Array(fs.readFileSync(out))), 'm.datummachine');
    assert.equal(d.up, 'Y'); assert.deepEqual(d.nodes.map(n => [n.name, n.parent]), [['Test <CNC>', -1], ['Frame', 0], ['Gantry', 0], ['Spindle', 2]]);
    assert.deepEqual(d.meshes[0].box, [[0, 0, 0], [600, 50, 700]], 'centimetres become millimetres');
    assert.deepEqual(d.meshes[1].box, [[100, 200, 300], [180, 460, 380]], 'a part inside an assembly lands where it really is');
    assert.deepEqual(d.joints, [{ name: 'Y', one: 2, two: 1, dir: [0, 0, 1], value: 15, min: 0, max: 330 }, { name: 'Free', one: 3, two: 0, dir: [0, 1, 0], value: 0, min: null, max: null }]);
    assert.deepEqual(d.grounded, [1]); assert.deepEqual(d.rigid, [[1, 2], [2, 1]]);
  }
  // installing: only into an existing Fusion folder
  assert.equal(installFusionScript('.', path.join(tmp, 'no-fusion')).status, 404);
  fs.mkdirSync(path.join(tmp, 'API'));
  assert.equal(installFusionScript('.', path.join(tmp, 'API')).body.ok, true);
  assert.equal(fs.readFileSync(path.join(tmp, 'API/Scripts/DatumCAMExport/DatumCAMExport.py'), 'utf8'), src);
  assert.match(fusionApiDir({ platform: 'win32', env: { APPDATA: 'R' } }), /R.Autodesk.Autodesk Fusion 360.API$/);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log('fusionscript tests passed');
