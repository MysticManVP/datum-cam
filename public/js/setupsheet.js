// The printable setup sheet that goes to the machine: a shop form, one page per setup, with a drawing of the part in its
// stock and boxes to fill in by hand. Takes plain data and returns a whole HTML document, so there is no DOM or app state
// here and Node can test it. Lengths come in as mm.

// Anything missing becomes '' so that its cell stays blank or its section is left out.
const text = v => (typeof v === 'string' ? v.trim() : Number.isFinite(v) ? String(v) : '');
const num = v => ((typeof v === 'number' || (typeof v === 'string' && v.trim())) && Number.isFinite(+v) ? +v : null);
const list = v => (Array.isArray(v) ? v.filter(x => x != null && x !== '') : []);
// Names come from files people were sent, so nothing goes in unescaped.
const esc = v => text(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const stop = s => (/[.!?]$/.test(s) ? s : `${s}.`);

const round = (v, places) => String(+v.toFixed(places) || 0);
const unit = units => (units === 'inch' ? 'in' : 'mm');
export const sheetLength = (mm, units) => (num(mm) === null ? '' : `${units === 'inch' ? round(num(mm) / 25.4, 4) : round(num(mm), 3)} ${unit(units)}`);
const bare = (mm, units) => sheetLength(mm, units).split(' ')[0];

function time(seconds) {
  const s = Math.round(num(seconds) ?? 0), two = n => String(n).padStart(2, '0');
  if (s <= 0) return '';
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
const size = (values, units) => (values.every(v => num(v) !== null) ? values.map(v => bare(v, units)).join(' × ') : '');
const toolNo = v => (num(v) === null ? '' : `T${num(v)}`);

const TYPES = { flat: 'flat end mill', ball: 'ball end mill', bull: 'bull nose mill', vbit: 'V-bit', chamfer: 'chamfer mill', spot: 'spot drill', drill: 'drill', tap: 'tap', thread: 'thread mill' };
const KINDS = { clamp: 'Clamp', 'keep-out': 'Keep clear' };

// "8 mm flat" of type flat end mill becomes "8 mm flat end mill"; a name that already says it stays as it is
function toolName(t) {
  const name = text(t.name), type = TYPES[t.type] || text(t.type);
  if (!name || !type) return name || type;
  const low = name.toLowerCase(), [first, ...rest] = type.toLowerCase().split(' ');
  if (low.includes(type.toLowerCase()) || rest.some(w => low.split(/[\s,]+/).includes(w))) return name;
  return low.endsWith(` ${first}`) ? [name, ...rest].join(' ') : `${name}, ${type}`;
}

// A slice can hold a spike: out to a far point and straight back. It has no area, but it would print as a stray line.
export function noSpikes(loop) {
  const q = loop.map(p => [+p[0], +p[1]]);
  for (let i = 0; q.length > 3 && i < q.length;) {
    const a = q[(i || q.length) - 1], b = q[i], c = q[(i + 1) % q.length], u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]], m = Math.hypot(...u) * Math.hypot(...v);
    if (m < 1e-12 || (u[0] * v[0] + u[1] * v[1] < 0 && Math.abs(u[0] * v[1] - u[1] * v[0]) < 0.01 * m)) { q.splice(i, 1); i = Math.max(0, i - 1); } else i++;
  }
  return q;
}

// ---- the drawing: the stock from above with the part in it, the clamps and the zero point
const INK = '#111', THIN = '#555';
function drawing(s, units) {
  const W = num(s.stock?.x), L = num(s.stock?.y), d = s.drawing;
  if (!d || !(W > 0) || !(L > 0) || !Array.isArray(d.part) || d.part.length !== 4 || !d.part.every(v => num(v) !== null)) return '';
  // everything is drawn at one size, whatever the size of the stock, so the text and the arrows stay readable
  const k = 306 / Math.max(W, L * 1.7), n = v => +(+v).toFixed(2), X = v => n(v * k), Y = v => n((L - v) * k), w = X(W), l = n(L * k);
  const [x0, y0, x1, y1] = d.part.map(Number), zero = Array.isArray(d.zero) && d.zero.every(v => num(v) !== null) ? d.zero.map(Number) : null;
  const say = (x, y, t, a = 'middle', more = '') => `<text x="${n(x)}" y="${n(y)}" text-anchor="${a}"${more}>${t}</text>`;
  const len = v => (units === 'inch' ? round(v / 25.4, 3) : round(v, 2));
  const tip = (x, y, way) => `<path d="M${n(x)} ${n(y)}${{ l: 'l4 -1.3v2.6z', r: 'l-4 -1.3v2.6z', u: 'l-1.3 4h2.6z', d: 'l-1.3 -4h2.6z' }[way]}" fill="${THIN}"/>`;
  const line = p => `<path d="${p}" stroke="${THIN}" stroke-width=".4" fill="none"/>`;
  // a size along X from a to b at height y; a narrow one gets its number beside it
  const across = (a, b, y, from, side) => {
    if (b - a < 0.05) return '';
    const p = X(a), q = X(b), over = y > from ? 2 : -2, narrow = q - p < Math.max(14, len(b - a).length * 4.8);
    return line(`M${p} ${n(from)}V${n(y + over)}M${q} ${n(from)}V${n(y + over)}M${p} ${n(y)}H${q}`) + (narrow ? '' : tip(p, y, 'l') + tip(q, y, 'r'))
      + (narrow ? say(side === 'l' ? p - 2 : q + 2, y + 3, len(b - a), side === 'l' ? 'end' : 'start') : say((p + q) / 2, y - 1.8, len(b - a)));
  };
  const up = (a, b, x, from) => { const p = Y(b), q = Y(a), over = x > from ? 2 : -2, t = x - 1.8, m = n((p + q) / 2); return line(`M${n(from)} ${p}H${n(x + over)}M${n(from)} ${q}H${n(x + over)}M${n(x)} ${p}V${q}`) + tip(x, p, 'u') + tip(x, q, 'd') + say(t, m, len(b - a), 'middle', ` transform="rotate(-90 ${n(t)} ${m})"`); };
  const path = loops => list(loops).map(noSpikes).map(q => 'M' + q.map(p => `${X(p[0])} ${Y(p[1])}`).join('L') + 'Z').join('');
  const body = list(d.outline).length ? path(d.outline) : `M${X(x0)} ${Y(y0)}H${X(x1)}V${Y(y1)}H${X(x0)}Z`;
  const layers = list(d.steps).map((loops, i, all) => `<path d="${path(loops)}" fill="${['#f0f0f0', '#e6e6e6'][i === all.length - 1 ? 1 : 0]}" fill-rule="evenodd" stroke="${INK}" stroke-width=".7"/>`).join('');
  const holes = list(d.holes).map(h => `<circle cx="${X(h.x)}" cy="${Y(h.y)}" r="${n(h.d / 2 * k)}" fill="#fff" stroke="${INK}" stroke-width=".7"/>`).join('');
  const clamps = list(d.clamps).map(c => `<rect x="${X(c.x)}" y="${Y(+c.y + +c.l)}" width="${X(c.w)}" height="${n(c.l * k)}" fill="${c.kind === 'keep-out' ? 'none' : '#bdbdbd'}" fill-opacity=".75" stroke="${INK}" stroke-width=".8"${c.kind === 'keep-out' ? ' stroke-dasharray="2 1.6"' : ''}/>`).join('');
  const zx = zero && X(zero[0]), zy = zero && Y(zero[1]), far = zero && zx > w - 30, back = zero && zy < 30;
  const mark = zero ? `<path d="M${zx} ${zy}h26M${zx} ${zy}v-26" stroke="${INK}" stroke-width="1.6"/><path d="M${zx + 30} ${zy}l-6 -2.4v4.8zM${zx} ${zy - 30}l-2.4 6h4.8z"/><circle cx="${zx}" cy="${zy}" r="4" fill="#fff" stroke="${INK}" stroke-width="1.6"/><path d="M${zx} ${zy - 4}a4 4 0 0 1 4 4h-4zM${zx} ${zy + 4}a4 4 0 0 1 -4 -4h4z"/>
    <g font-weight="600" stroke="#fff" stroke-width="2.4" paint-order="stroke" stroke-linejoin="round">${say(zx + 27, zy - 5, 'X', 'start')}${say(zx + 3.5, zy - 25, 'Y', 'start')}</g>` : '';
  // clamps that stick out of the stock need room, and the sizes go outside them
  const out = list(d.clamps).reduce((o, c) => ({ l: Math.max(o.l, -X(c.x)), r: Math.max(o.r, X(+c.x + +c.w) - w), t: Math.max(o.t, -Y(+c.y + +c.l)), b: Math.max(o.b, Y(c.y) - l) }), { l: 0, r: 0, t: 0, b: 0 });
  const top = -10 - Math.max(out.t, back ? 24 : 0), left = -12 - out.l, right = w + 18 + Math.max(out.r, far ? 20 : 0), low = l + 13 + out.b;
  const where = zeroText(s), box = [left - 24, top - 11, right - left + 40, low - top + (where ? 30 : 20)].map(n);
  return `<svg class="plan" role="img" aria-label="The stock and the part from above" viewBox="${box.join(' ')}" font-size="9" fill="${INK}">
<rect width="${w}" height="${l}" fill="none" stroke="${INK}" stroke-width=".8" stroke-dasharray="6 3"/>
<path d="${body}" fill="${layers ? '#fafafa' : '#eee'}" fill-rule="evenodd"/>${layers}<path d="${body}" fill="none" stroke="${INK}" stroke-width="1.1"/>${holes}${clamps}
${across(0, W, top, 0)}${across(0, x0, low, l, 'l')}${across(x0, x1, low, Y(y0))}${across(x1, W, low, l, 'r')}${up(0, L, left, 0)}${y1 - y0 < L - 0.05 ? up(y0, y1, right, X(x1)) : ''}
${mark}${where ? say(0, low + 13, `${[esc(s.workOffset), 'zero'].filter(Boolean).join(' ')}: ${esc(where.charAt(0).toLowerCase() + where.slice(1))}`, 'start', ' font-weight="600"') : ''}</svg>`;
}

function zeroText(s) {
  const label = text(s.zero?.label), on = ['stock', 'part'].includes(s.zero?.on) ? s.zero.on : '';
  return label && on ? `${label} of the ${on}` : label;
}

// ---- the form
const cell = (label, value, span = 1) => `<div style="grid-column:span ${span}"><small>${label}</small>${esc(value) || '&nbsp;'}</div>`;
// Columns nobody filled in are dropped, but a column to write in stays. Cells arrive already escaped.
function table(title, heads, rows) {
  const used = heads.map((_, i) => i).filter(i => heads[i].write || rows.some(r => r[i]));
  if (!rows.length || !used.some(i => !heads[i].write)) return '';
  const cls = h => (h.right ? ' class="r"' : h.write ? ' class="w"' : '');
  return `<div class="b"><h2>${title}</h2><table><thead><tr>${used.map(i => `<th${cls(heads[i])}>${heads[i].name}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${used.map(i => `<td${cls(heads[i])}>${r[i] || ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const col = (name, more) => ({ name, ...more }), R = { right: true }, WRITE = { write: true };

function page(job, s, i, count) {
  const units = job.units, u = unit(units), feed = v => (num(v) > 0 ? round(units === 'inch' ? num(v) / 25.4 : num(v), units === 'inch' ? 1 : 0) : '');
  const image = /^data:image\/(png|jpeg|webp)[;,]/i.test(text(s.image)) ? `<img src="${esc(s.image)}" alt="Picture of this setup">` : '';
  const plan = drawing(s, units), part = text(s.part?.name).replace(/\.[^.]+$/, '') || text(job.project), name = text(s.name);
  const which = [name && !/^setup \d+$/i.test(name) ? name : '', `setup ${i + 1} of ${count}`].filter(Boolean).join(', ');
  const total = time(s.seconds) || time(list(s.ops).reduce((a, o) => a + (num(o.seconds) ?? 0), 0));
  const seen = new Set(), tools = list(s.tools).filter(t => { const k = `${t.number}|${text(t.name)}`; return !seen.has(k) && seen.add(k); }).map(t => [toolNo(t.number), esc([toolName(t), num(t.flutes) > 0 && `${num(t.flutes)} flute${num(t.flutes) > 1 ? 's' : ''}`, text(t.material), text(t.note)].filter(Boolean).join(', ')),
    num(t.diameter) > 0 ? sheetLength(t.diameter, units) : '', num(t.stickout) > 0 ? sheetLength(t.stickout, units) : '']);
  const ops = list(s.ops).map((o, k) => [String(k + 1), esc(o.name), toolNo(o.tool), num(o.rpm) > 0 ? round(num(o.rpm), 0) : '', feed(o.feed), num(o.depth) === null ? '' : (units === 'inch' ? (num(o.depth) / 25.4).toFixed(4) : num(o.depth).toFixed(3)), time(o.seconds)]);
  const clamps = list(s.clamps).map(c => [esc(c.name), KINDS[c.kind] || esc(c.kind), sheetLength(c.x, units), sheetLength(c.y, units), size([c.w, c.l], units) && `${size([c.w, c.l], units)} ${u}`, num(c.h) > 0 ? sheetLength(c.h, units) : '']);
  const checks = list(s.checks).map(c => [esc(c.name), sheetLength(c.size, units), esc(c.with)]);
  const warnings = list(s.warnings).map(esc).filter(Boolean);
  const notes = [...list(s.notes).map(text).filter(Boolean).map(stop), tools.length > 1 && text(s.toolChange) ? `At each tool change ${text(s.toolChange)}` : ''].filter(Boolean);
  const stock = size([s.stock?.x, s.stock?.y, s.stock?.z], units), rows = r => r.some(c => c);
  return `<section class="sheet">
<header class="b"><h1>Setup sheet</h1><b>${[esc(part), esc(which)].filter(Boolean).join(', ')}</b></header>
<div class="b g">${cell('Job number', '')}${cell('Customer', '', 2)}${cell('Quantity', '')}${cell('Date', job.date)}${cell('Work offset', s.workOffset)}${cell('Material', job.material, 2)}${cell(`Stock, ${u}`, stock, 2)}${cell('Machine', job.machine, 2)}${cell('Program', s.file, 2)}${cell('Zero point', zeroText(s), 2)}${cell('Run time', total)}${cell('Held with', s.held)}</div>
${warnings.length ? `<div class="b warn"><b>Watch out</b><ul>${warnings.map(w => `<li>${w}</li>`).join('')}</ul></div>` : ''}
${plan || image ? `<div class="b dr${plan && image ? '' : ' one'}">${plan}${image}</div>` : ''}
${table('Tools', [col('Tool'), col('Description'), col('Diameter', R), col('Stickout', R), col('Loaded', WRITE)], tools.filter(rows))}
${table('Operations', [col('No.'), col('Operation'), col('Tool'), col('RPM', R), col(`Feed ${u}/min`, R), col('Deepest Z', R), col('Time', R), col('Done', WRITE)], ops.filter(r => rows(r.slice(1))))}
${table('Clamps and areas to keep clear, from the front-left corner of the stock', [col('Name'), col('Kind'), col('X', R), col('Y', R), col('Width × length', R), col('Height', R)], clamps.filter(rows))}
${table('Measured after cutting', [col('Size'), col('Should be', R), col('Measure with'), col('Measured', WRITE), col('OK', WRITE)], checks.filter(rows))}
${notes.length ? `<div class="b no">${notes.map(n => `<p>${esc(n)}</p>`).join('')}</div>` : ''}
<div class="b g sign">${cell('Set up by', '', 2)}${cell('Checked by', '', 2)}${cell('Finished', '', 2)}</div>
</section>`;
}

const FONT = '/vendor/fonts/ibm-plex-sans/files/ibm-plex-sans-latin-';
// Sized so a setup with about 5 tools and 10 operations fits one A4 or Letter page.
const CSS = `${[400, 600].map(w => `@font-face{font-family:'Sheet Plex';font-weight:${w};src:url('${FONT}${w}-normal.woff2') format('woff2')}`).join('\n')}
@page{margin:10mm}
*{box-sizing:border-box;margin:0;padding:0}
body{font:13px/1.32 'Sheet Plex','Segoe UI',Helvetica,Arial,sans-serif;color:#111;background:#fff;font-variant-numeric:tabular-nums;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.sheet+.sheet{break-before:page}
.b{border:1.5px solid #111;break-inside:avoid}
.b+.b{border-top:0}
header{display:flex;justify-content:space-between;align-items:center;gap:20px;padding:7px 12px}
h1{font-size:23px;line-height:1.3;font-weight:600;white-space:nowrap}
header b{font-size:16px;font-weight:600;text-align:right}
header b,.g>div,td,p,li{overflow-wrap:anywhere}
.g{display:grid;grid-template-columns:repeat(6,1fr);overflow:hidden}
.g>div{border-right:.75px solid #111;border-bottom:.75px solid #111;padding:2px 9px 4px;font-size:13.5px;font-weight:600;margin:0 -1px -1px 0;min-width:0}
.g small{display:block;font-weight:400;font-size:10.5px;color:#444}
.sign>div{padding-bottom:9px}
.dr{display:grid;grid-template-columns:1.7fr 1fr}
.dr.one{grid-template-columns:1fr}
.dr svg,.dr img{display:block;width:100%;height:225px;min-width:0}
.dr svg{padding:5px 8px}
.dr img{object-fit:cover}
.dr.one img{object-fit:contain}
.dr svg+img{border-left:.75px solid #111}
h2{background:#e4e4e4;font-size:13px;font-weight:600;padding:2px 10px;border-bottom:.75px solid #111;break-after:avoid}
table{border-collapse:collapse;width:100%}
th,td{border:.75px solid #111;padding:3px 9px;text-align:left;vertical-align:top}
th{font-size:11.5px;font-weight:600}
tr{break-inside:avoid}
tr>:first-child{border-left:0}
tr>:last-child{border-right:0}
thead th{border-top:0}
tbody tr:last-child td{border-bottom:0}
.r{text-align:right;white-space:nowrap}
.w{width:78px}
.no{padding:5px 11px}
.warn{padding:5px 11px;border-left-width:9px}
.warn b{font-weight:600}
.warn ul{padding-left:17px}
@media screen{body{max-width:760px;margin:0 auto;padding:36px 12px}.sheet+.sheet{margin-top:48px}}`;

export function setupSheetHtml(job) {
  const j = job || {}, setups = list(j.setups), title = [text(j.project), 'setup sheet'].filter(Boolean).join(' - ');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
${setups.map((s, i) => page(j, s, num(s.index) ?? i, num(j.count) || setups.length)).join('\n') || '<p>There are no setups to print yet.</p>'}
</body>
</html>`;
}
