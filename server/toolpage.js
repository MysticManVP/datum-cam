// Reads a shop page the user pasted a link to, so the AI can pick the cutter's specs out of its text.
// Only the text is used. The AI that reads it has no web or file access, and nothing is added to the library until
// the user confirms it. Only public http(s) sites are opened: never this computer or the local network.
import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_BYTES = 6e6, MAX_TEXT = 40000;

export function isPrivateAddress(ip) {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) {
    const [a, b] = v4.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19));
  }
  // IPv6: only global addresses (2000::/3), and not the ranges that carry an IPv4 address inside
  return !/^[23][0-9a-f]{3}:/i.test(ip) || /^2002:/i.test(ip) || /^2001:0{0,4}:/i.test(ip);
}

// Throws unless the link is a normal public web address.
export async function checkLink(link, lookup = h => dns.lookup(h, { all: true })) {
  let url;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(link) ? link : 'https://' + link); } catch { throw new Error('That is not a web link.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) throw new Error('Only normal web links work here.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let list;
  if (net.isIP(host)) list = [{ address: host }];
  else {
    if (!host.includes('.')) throw new Error('That is not a public website.');
    try { list = await lookup(host); } catch { throw new Error(`Could not find the website ${host}. Check the link and your internet connection.`); }
  }
  if (!list.length || list.some(a => isPrivateAddress(a.address))) throw new Error('That is not a public website.');
  return url;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', deg: '°', times: '×', frac12: '1/2', frac14: '1/4', frac34: '3/4', Oslash: 'Ø', oslash: 'ø', ndash: '-', mdash: '-' };
const decode = s => s.replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => { const c = parseInt(n, x ? 16 : 10); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ' '; }).replace(/&(\w+);/g, (m, n) => ENT[n] ?? m);

// Page -> { title, text }: the title, structured product data (sizes of each variant are often only there), then the visible text.
export function pageText(html) {
  const title = decode(/<title[^>]*>([^<]*)/i.exec(html)?.[1] || '').trim();
  const meta = [...html.matchAll(/<meta\s[^>]*(?:name|property)=["'](?:description|og:title|og:description)["'][^>]*>/gi)].map(m => decode(/content=["']([^"']*)/i.exec(m[0])?.[1] || ''));
  const data = [...html.matchAll(/<script[^>]*application\/(?:ld\+json|json)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1].trim()).filter(t => /"@type"|variant|sku/i.test(t)).map(t => t.slice(0, 9000));
  const body = decode(html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|svg|noscript|template|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(td|th)>/gi, ' | ').replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d|\/option)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  return { title, text: [title, ...new Set(meta), body.slice(0, MAX_TEXT - 12000), data.join('\n').slice(0, 11000)].filter(Boolean).join('\n').slice(0, MAX_TEXT) };
}

// A robot check or an empty shell instead of the product.
export const looksBlocked = ({ title, text }) => text.length < 400 || (text.length < 4000 && /captcha|robot check|are you a human|access denied|just a moment|verify you are|unusual traffic|enable javascript/i.test(title + ' ' + text));

async function download(link, lookup) {
  let url = await checkLink(link, lookup);
  for (let hop = 0; hop < 6; hop++) {
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000), headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en' } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { r.body?.cancel(); url = await checkLink(new URL(r.headers.get('location'), url).href, lookup); continue; }
    if (!r.ok) { r.body?.cancel(); throw new Error(`The shop answered with an error (${r.status}).`); }
    if (!/html|text\/plain/i.test(r.headers.get('content-type') || '')) { r.body?.cancel(); throw new Error('That link is not a web page.'); }
    const parts = []; let size = 0;
    for await (const c of r.body) { size += c.length; parts.push(c); if (size > MAX_BYTES) break; }
    return Buffer.concat(parts).toString('utf8');
  }
  throw new Error('The link redirects too many times.');
}

const HELP = 'Copy the product description from the page and paste it here instead.';
// browse(url): optional, loads the page in a hidden browser window (desktop app), for shops that build their pages with scripts.
export async function readToolPage(link, { browse, lookup } = {}) {
  const url = await checkLink(link, lookup);
  let page = null, problem = '';
  try { page = pageText(await download(url.href, lookup)); if (looksBlocked(page)) { problem = 'The shop did not show the product page.'; page = null; } }
  catch (e) { problem = e.name === 'TimeoutError' ? 'The shop took too long to answer.' : e.message === 'fetch failed' ? 'Could not reach the shop.' : e.message; }
  if (!page && browse) {
    try { const p = pageText(await browse(url.href)); if (looksBlocked(p)) problem = 'The shop is asking to prove you are human, so the app can’t read this page.'; else page = p; }
    catch (e) { problem = problem || e.message; }
  }
  if (!page) throw new Error(`${problem} ${HELP}`);
  return { ...page, host: url.hostname.replace(/^www\./, '') };
}
