// Read-only bridge to an ncSender (grblHAL sender) on this PC or LAN.
// Only ever loads a program (never starts it) and reads status/settings/tools. Checked against ncSender v2.0.271:
// port 8090, no key or pairing from other computers, programs up to 200 MB. ncSender itself loads over a running job,
// so that check is made here.
import express from 'express';
import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';

const DEFAULT_PORT = 8090;
const LOAD_TIMEOUT = 120000; // ncSender writes and times the whole program before it answers
const REFRESH_TIMEOUT = 60000; // a first read of every setting from the controller is slow

export function isPrivateAddress(ip) {
  if (ip === '::1') return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return false;
}

// Resolves to the host string to use, or throws Error with a plain message.
export async function validateHost(host) {
  host = String(host ?? '').trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host) throw new Error('Enter the address of the computer running ncSender.');
  if (host === 'localhost' || net.isIP(host)) {
    if (host === 'localhost' || isPrivateAddress(host)) return host;
    throw new Error('Only computers on your own network can be used.');
  }
  if (!/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(host) || host.length > 253)
    throw new Error('That address does not look right.');
  let addrs;
  try { addrs = await dns.lookup(host, { all: true }); } catch { throw new Error(`Can't find a computer named "${host}" on your network.`); }
  if (!addrs.length || !addrs.every(a => isPrivateAddress(a.address))) throw new Error('Only computers on your own network can be used.');
  return host;
}

export function validatePort(p) {
  if (p === undefined || p === null || p === '') return DEFAULT_PORT;
  const n = Number(p);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('The port must be a number between 1 and 65535.');
  return n;
}

const baseUrl = (host, port) => `http://${host.includes(':') ? `[${host}]` : host}:${port}`;
const unreachable = (host, port) => `ncSender isn't answering at ${host}:${port} — is it running and on the same network?`;

async function nc(host, port, path, { method = 'GET', body, headers, timeout = 5000 } = {}) {
  const r = await fetch(baseUrl(host, port) + path, { method, body, headers, signal: AbortSignal.timeout(timeout), redirect: 'error' });
  return r;
}

// ncSender's errors are {"error":"..."}, or a bare JSON string
async function errorText(r) {
  const b = await r.json().catch(() => null);
  const t = typeof b === 'string' ? b : b?.error;
  return typeof t === 'string' && t ? `: ${t.slice(0, 200)}` : '';
}

async function getJson(host, port, path, timeout) {
  const r = await nc(host, port, path, { timeout });
  if (!r.ok) throw Object.assign(new Error(`ncSender replied with an error (${r.status}) for ${path}${await errorText(r)}`), { http: true, status: r.status });
  return r.json();
}

// null when this ncSender doesn't have the address
const getOptional = (host, port, path) => getJson(host, port, path).catch(e => { if (e.status === 404) return null; throw e; });

// Why a new program must not be loaded now, or '' when it may. state: GET /api/server-state
export function busyReason(state) {
  const job = state?.jobLoaded?.status;
  if (job === 'running' || job === 'paused') return `a job is ${job}`;
  if (!state?.machineState?.connected) return '';
  const sender = String(state.senderStatus || ''), machine = String(state.machineState.status || '').toLowerCase();
  if (['running', 'hold', 'door', 'tool-changing', 'probing'].includes(sender) || /^(run|hold|door|tool)/.test(machine)) return 'the machine is busy';
  return '';
}

// grblHAL's own tool sensor lines. ncSender numbers every line it sends, so "$TLR" is rejected, and it drops a tool
// change to the tool it believes is loaded, so the first tool would not be measured.
const OWN_SENSOR = /^[ \t]*(?:N\d+[ \t]*)?(?:\$TLR\b|M61[ \t]*Q0\b)/im;
// Written by our post for both sensor choices; without the line above it means ncSender's plugin does the measuring
const PLUGIN_SENSOR = /^\(.*The other tools are measured on the sensor\.\)/m;

async function target(req, src) {
  const host = await validateHost(src.host ?? 'localhost');
  const port = validatePort(src.port);
  return { host, port };
}

const router = express.Router();

function wrap(fn) {
  return async (req, res) => {
    let t;
    try { t = await target(req, req.method === 'POST' ? (req.body || {}) : req.query); }
    catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
    try { res.json(await fn(t, req)); }
    catch (e) {
      const slow = e.name === 'TimeoutError' && `ncSender at ${t.host}:${t.port} took too long to answer. Look at ncSender before trying again.`;
      res.json({ ok: false, error: e.http ? e.message : slow || unreachable(t.host, t.port) });
    }
  };
}

router.get('/status', wrap(async ({ host, port }) => {
  const link = await getJson(host, port, '/api/cnc/status'); // { isConnected, status: the serial/network link }
  const state = await getOptional(host, port, '/api/server-state').catch(() => null);
  const m = state?.machineState, connected = !!link?.isConnected;
  return { ok: true, status: {
    isConnected: connected, connected, status: connected ? m?.status : link?.status,
    senderStatus: state?.senderStatus, job: state?.jobLoaded?.status ?? null, tool: connected ? m?.tool : undefined,
  } };
}));
router.get('/firmware', wrap(async ({ host, port }, req) => {
  let refresh = ['1', 'true'].includes(String(req.query.refresh)); // ncSender refreshes if the word is there at all
  // reading the settings sends commands to the controller, so not in the middle of a job
  if (refresh) refresh = !(await getOptional(host, port, '/api/server-state').then(busyReason, () => 'unknown'));
  const firmware = await getJson(host, port, '/api/firmware' + (refresh ? '?refresh=true' : ''), refresh ? REFRESH_TIMEOUT : 5000);
  if (!Object.keys(firmware?.settings || {}).length) return { ok: false, error: 'ncSender has not read your machine’s settings yet. Connect ncSender to the machine, then try again.' };
  return { ok: true, firmware };
}));
// T numbers are ncSender's toolId ("id" is only its database key, "toolNumber" a slot in a tool changer)
router.get('/tools', wrap(async ({ host, port }) => {
  const list = await getOptional(host, port, '/api/tools/active') ?? await getJson(host, port, '/api/tools');
  return { ok: true, tools: (Array.isArray(list) ? list : []).map(t => ({ ...t, number: t.toolId ?? t.number ?? '?' })) };
}));

router.post('/load', wrap(async ({ host, port }, req) => {
  const { content } = req.body;
  const filename = String(req.body.filename || 'datum-cam.nc').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]|\.\.+/g, '_');
  if (typeof content !== 'string' || !content) return { ok: false, error: 'There is no program to send.' };
  if (OWN_SENSOR.test(content)) return { ok: false, error: 'This program has grblHAL measure the tools itself, which does not work through ncSender. In Settings, set “Sensor is measured by” to ncSender and post again, or run the file from another sender.' };
  const state = await getOptional(host, port, '/api/server-state');
  const busy = busyReason(state);
  if (busy) return { ok: false, error: `Not sent: ncSender says ${busy}. Loading now would replace the program it is running. Send it when the machine has finished.` };
  const byPlugin = PLUGIN_SENSOR.test(content);
  if (byPlugin) {
    const plugins = await getOptional(host, port, '/api/plugins/loaded');
    if (plugins && !plugins.some(p => p.category === 'tool-changer'))
      return { ok: false, error: 'Not sent: this program needs ncSender’s Manual Tool Changer plugin to measure the tools, and no tool changer plugin is turned on in ncSender.' };
  }
  const tooSlow = { method: 'POST', timeout: LOAD_TIMEOUT };
  let r = await nc(host, port, '/api/gcode-files/load-temp', {
    ...tooSlow, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content, filename }),
  });
  if (r.status === 404) {
    const fd = new FormData();
    fd.append('file', new Blob([content], { type: 'text/plain' }), filename);
    r = await nc(host, port, '/api/gcode-files', { ...tooSlow, body: fd });
    if (r.status === 404) return { ok: false, error: "This version of ncSender can't receive programs from other apps. Update ncSender, or save the file and open it there." };
  }
  if (r.status === 413) return { ok: false, error: 'This program is too big for ncSender.' };
  if (!r.ok) return { ok: false, error: `ncSender refused the program (error ${r.status})${await errorText(r)}` };
  const m = state?.machineState;
  if (m && !m.connected) return { ok: true, warning: 'ncSender is not connected to your machine yet.' };
  // With no tool set in ncSender, a Z zero set before measuring is not kept and the cuts would go far too deep
  if (byPlugin && m && !m.tool && !m.toolLengthSet) return { ok: true, warning: 'ncSender shows no tool in the spindle. Set the current tool in ncSender to the first tool of the program BEFORE you set Z zero (set Z zero again if you already did).' };
  return { ok: true };
}));

async function probe(host, port) {
  // lots of programs answer /api/health; only ncSender's status looks like this
  try {
    const r = await fetch(baseUrl(host, port) + '/api/cnc/status', { signal: AbortSignal.timeout(400), redirect: 'error' });
    return r.ok && typeof (await r.json())?.isConnected === 'boolean';
  } catch { return false; }
}

function localSubnets() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/vethernet|virtualbox|vmware|vbox|docker|wsl|loopback|hyper-v|tailscale|zerotier/i.test(name)) continue;
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || !isPrivateAddress(a.address) || a.address.startsWith('169.254.')) continue;
      const pre = a.address.split('.').slice(0, 3).join('.');
      if (!out.find(s => s.pre === pre)) out.push({ pre, own: a.address });
    }
  }
  return out.slice(0, 2);
}

router.get('/discover', async (req, res) => {
  const found = [];
  if (await probe('localhost', DEFAULT_PORT)) found.push({ host: 'localhost', port: DEFAULT_PORT, label: 'This computer' });
  const ips = [];
  for (const s of localSubnets()) for (let i = 1; i < 255; i++) { const ip = `${s.pre}.${i}`; if (ip !== s.own) ips.push(ip); }
  let idx = 0;
  const hits = [];
  await Promise.all(Array.from({ length: 64 }, async () => {
    while (idx < ips.length) { const ip = ips[idx++]; if (await probe(ip, DEFAULT_PORT)) hits.push(ip); }
  }));
  hits.sort((a, b) => a.split('.').map(Number).reduce((x, y) => x * 256 + y) - b.split('.').map(Number).reduce((x, y) => x * 256 + y));
  for (const ip of hits) found.push({ host: ip, port: DEFAULT_PORT, label: ip });
  res.json({ ok: true, found });
});

export default router;
