// The page's Content Security Policy must allow its own import map (by hash) and nothing inline besides.
// Run: node test/csp.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const html = fs.readFileSync('public/index.html', 'utf8');
const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
assert.ok(csp, 'index.html has a Content-Security-Policy');
const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1];
assert.ok(!/[\r\n]/.test(map), 'import map stays on one line (its hash must not depend on line endings)');
const hash = `'sha256-${crypto.createHash('sha256').update(map).digest('base64')}'`;
assert.ok(csp.includes(hash), `CSP must list the import map hash ${hash}`);
assert.ok(!/unsafe-inline/.test(/script-src[^;]*/.exec(csp)[0]), 'no inline scripts allowed');
assert.equal((html.match(/<script(?![^>]*\bsrc=)(?![^>]*importmap)/g) || []).length, 0, 'no other inline scripts');
for (const f of fs.readdirSync('public/js', { recursive: true }).filter(f => f.endsWith('.js')))
  assert.ok(!/\son[a-z]+="/.test(fs.readFileSync(`public/js/${f}`, 'utf8')), `${f}: inline event handler attributes are blocked by the CSP`);
console.log('CSP tests passed');
