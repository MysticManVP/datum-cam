// Loads a public web page in a hidden, locked-down window and returns its HTML. Used for shop pages that need scripts to
// show the product. Its own memory-only session: no cookies or logins from the app, no downloads, no pop-ups, no permissions.
import { BrowserWindow, session } from 'electron';
import { checkLink } from '../server/toolpage.js';

let count = 0;
export async function browse(link) {
  const ses = session.fromPartition(`toolpage-${++count}`); // no "persist:", so it is gone when the window closes
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', e => e.preventDefault());
  const known = new Map(); // host -> allowed (public address)
  ses.webRequest.onBeforeRequest(async (d, cb) => {
    try {
      const u = new URL(d.url);
      if (['data:', 'blob:'].includes(u.protocol)) return cb({});
      if (['image', 'media', 'font'].includes(d.resourceType)) return cb({ cancel: true });
      if (!known.has(u.host)) known.set(u.host, checkLink(u.origin.replace(/^ws/, 'http')).then(() => true, () => false));
      cb({ cancel: !(await known.get(u.host)) });
    } catch { cb({ cancel: true }); }
  });
  const win = new BrowserWindow({ show: false, width: 1280, height: 1600, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.setAudioMuted(true);
    const loaded = win.loadURL(link).catch(e => { if (e.code !== 'ERR_ABORTED') throw e; });
    await Promise.race([loaded, new Promise(r => setTimeout(r, 25000))]);
    await new Promise(r => setTimeout(r, 2500)); // scripts fill in the specs after loading
    return await Promise.race([win.webContents.executeJavaScript('document.documentElement.outerHTML.slice(0, 6000000)'), new Promise((_, no) => setTimeout(() => no(new Error('The shop took too long to answer.')), 10000))]);
  } finally { if (!win.isDestroyed()) win.destroy(); }
}
