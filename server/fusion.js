// Puts the "Export to Datum CAM" script into Fusion's own scripts folder (only when the user clicks the button).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NAME = 'DatumCAMExport', FILES = [`${NAME}.py`, `${NAME}.manifest`];
export function fusionApiDir({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  return platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', 'Autodesk', 'Autodesk Fusion 360', 'API')
    : path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Autodesk', 'Autodesk Fusion 360', 'API');
}
export function installFusionScript(root, apiDir = fusionApiDir()) {
  if (!fs.existsSync(apiDir)) return { status: 404, body: { ok: false, error: 'Fusion was not found on this computer. Open Fusion once, then try again.' } };
  const dir = path.join(apiDir, 'Scripts', NAME);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of FILES) fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(root, 'fusion', NAME, f))); // read + write: also works from inside the packaged app
  return { status: 200, body: { ok: true } };
}
