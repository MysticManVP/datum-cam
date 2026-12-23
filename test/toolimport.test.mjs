// Adding tools from a shop link: when the AI may add cutters, reading pages safely, and checking what it found.
// Run: node test/toolimport.test.mjs
import assert from 'node:assert/strict';
import { wantsNewTool, toolRows, toolsToAdd } from '../public/js/toolimport.js';
import { checkLink, isPrivateAddress, pageText, looksBlocked, readToolPage } from '../server/toolpage.js';
import { TOOL_TYPES, DEFAULT_TOOLS } from '../public/js/tools.js';

// --- the AI only adds a cutter when asked
for (const t of ['add a 3 mm ball end mill to my tools', 'Please add a new cutter for the slot', 'suggest a better bit for this', 'create a tool: 1/4 inch upcut end mill']) assert.equal(wantsNewTool(t), true, t);
for (const t of ['', 'use a 3 mm ball for the dome', 'add a drill operation', 'add tabs to the cut-out', "don't add new cutters", 'never add tools', 'add a toolpath for the pocket', 'add a tool path', 'make it faster', 'no new tools please']) assert.equal(wantsNewTool(t), false, t);

// --- links: public websites only
const at = ip => async () => [{ address: ip }];
assert.equal((await checkLink('shop.example.com/x', at('93.184.216.34'))).href, 'https://shop.example.com/x');
for (const bad of ['http://localhost:5173/', 'http://127.0.0.1/', 'http://[::1]/', 'http://192.168.1.1/', 'http://169.254.169.254/latest', 'file:///c:/x', 'javascript:alert(1)', 'http://a:b@shop.com/', 'http://shop.com:8080/', 'http://2130706433/', 'not a link'])
  await assert.rejects(checkLink(bad, at('93.184.216.34')), undefined, bad);
await assert.rejects(checkLink('https://evil.example.com', at('10.0.0.5')), /public/, 'a public name pointing at the local network');
for (const ip of ['10.1.1.1', '172.20.0.1', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '2002:7f00:1::']) assert.equal(isPrivateAddress(ip), true, ip);
for (const ip of ['8.8.8.8', '2606:4700::1111', '172.32.0.1']) assert.equal(isPrivateAddress(ip), false, ip);

// --- page text
const page = pageText(`<html><head><title>10pc End Mill Set &amp; Case</title><script>var secret = 1</script><script type="application/ld+json">{"@type":"Product","sku":"X1"}</script></head>
<body><table><tr><td>1/4&quot;</td><td>2 flute</td></tr></table><p>Carbide&nbsp;up-cut</p><style>p{}</style></body></html>`);
assert.equal(page.title, '10pc End Mill Set & Case');
assert.match(page.text, /1\/4" \| 2 flute/); assert.match(page.text, /"sku":"X1"/); assert.doesNotMatch(page.text, /secret|p\{\}/);
assert.equal(looksBlocked({ title: 'Robot Check', text: 'x'.repeat(600) }), true);
assert.equal(looksBlocked({ title: 'End mill', text: 'x'.repeat(600) }), false);

// --- fetching: redirects are checked too, a blocked page falls back to the browser window, then to pasting
const realFetch = globalThis.fetch, lookup = async h => [{ address: h === 'inside.example.com' ? '192.168.0.9' : '93.184.216.34' }];
const html = body => new Response(`<title>Bits</title><body>${body}</body>`, { headers: { 'content-type': 'text/html' } });
globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: 'http://inside.example.com/admin' } });
await assert.rejects(readToolPage('https://shop.example.com/a', { lookup }), /not a public website[\s\S]*paste it here/);
globalThis.fetch = async () => html('Please verify you are human. captcha');
await assert.rejects(readToolPage('https://shop.example.com/a', { lookup }), /paste it here/);
assert.equal((await readToolPage('https://www.example.com/a', { lookup, browse: async () => `<title>Set</title><body>${'6 mm end mill '.repeat(60)}</body>` })).host, 'example.com');
globalThis.fetch = async () => html('1/8 inch end mill, 2 flute. '.repeat(30));
assert.match((await readToolPage('https://shop.example.com/a', { lookup, browse: () => assert.fail('not needed') })).text, /1\/8 inch/);
globalThis.fetch = realFetch;

// --- what the AI found: sizes checked, gaps marked, duplicates not ticked
const types = Object.keys(TOOL_TYPES);
const rows = toolRows({ tools: [
  { name: '6 mm flat', type: 'flat', diameter: 6, flutes: 2, fluteLength: 18, shankDiameter: 6, listed: '6x18x50' },
  { name: '1/8" ball\u0007', type: 'ball', diameter: '3.175', flutes: null, fluteLength: 12, shankDiameter: 3.175, stickout: 99 },
  { name: 'V', type: 'vbit', diameter: 6.35, angle: null }, { name: 'odd', type: 'laser', diameter: -4 }, null, 'x',
] }, { types, library: DEFAULT_TOOLS });
assert.equal(rows.length, 4);
assert.deepEqual([rows[0].owned, rows[0].add, rows[0].guessed], [true, false, []], 'already in the library');
assert.deepEqual([rows[1].tool.diameter, rows[1].guessed, rows[1].tool.name, rows[1].tool.stickout, rows[1].add], [3.175, ['flutes'], '1/8" ball', undefined, true]);
assert.ok(rows[2].guessed.includes('angle') && rows[2].tool.angle === 60, 'an estimate, marked as one');
assert.deepEqual([rows[3].tool.type, rows[3].guessed[0]], ['flat', 'diameter']);
assert.deepEqual(toolRows(null, { types }), []);
assert.deepEqual(toolRows({ tools: [{ type: 'face', diameter: 22 }, { type: 'vbit', diameter: 15, angle: 60 }] }, { types }).map(r => r.tool.fluteLength), [6, 13], 'short estimates for wide bits');

let n = 0; const id = () => 'X' + ++n;
const added = toolsToAdd([rows[1].tool, { type: 'flat', name: 'By hand', diameter: '8', flutes: '', fluteLength: '' }], DEFAULT_TOOLS, id);
assert.deepEqual(added.map(t => t.number), [18, 19]);
assert.deepEqual([added[1].diameter, added[1].flutes, added[1].fluteLength, added[1].shankDiameter], [8, 2, 20, 8]);
assert.throws(() => toolsToAdd([rows[3].tool], [], id), /needs a diameter/);
assert.throws(() => toolsToAdd([{ type: 'vbit', name: 'V', diameter: 6 }], [], id), /tip angle/);
assert.throws(() => toolsToAdd([{ type: 'bull', name: 'B', diameter: 6, cornerRadius: 4 }], [], id), /corner radius/);
console.log('tool import tests passed');
