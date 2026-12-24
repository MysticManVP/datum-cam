// Cutting load over the simulated job: a small strip in the simulation bar, and a big one to scroll and zoom through.
// 100 % is the most the cutter should take (load.js works it out while the toolpath is made). An estimate, not a measurement.
const NONE = -1; // no estimate: drilling, tapping, threading, chamfers

// entries: what is simulated; tl: its Timeline; traceOf(entry): [position, load, ...], position = move number + how far along it.
// Returns the highest load in each of n equal slices of time, the operations and the heaviest spots. null: nothing to show.
export function loadSeries(entries, tl, traceOf, n = 40000) {
  const total = tl.total, bins = new Float32Array(n).fill(0), ops = [];
  if (!(total > 0) || !tl.length) return null;
  const put = (a, b, v) => { const j = Math.min(n - 1, Math.max(0, Math.ceil(b / total * n) - 1)); for (let i = Math.min(n - 1, Math.max(0, Math.floor(a / total * n))); i <= j; i++) if (v > bins[i] || (v === NONE && bins[i] === 0)) bins[i] = v; };
  let any = false;
  for (let k = 0; k < tl.length;) {
    const ei = tl.ei[k], first = k, tr = traceOf(entries[ei]);
    while (k < tl.length && tl.ei[k] === ei) k++;
    const from = tl.t0[first], to = tl.t1[k - 1];
    ops.push({ ei, name: entries[ei].op.name, from, to, known: !!tr?.length });
    if (!tr?.length) { put(from, to, NONE); continue; }
    any = true;
    let q = first, last = from;
    for (let i = 0; i < tr.length; i += 2) {
      const mv = Math.max(0, Math.ceil(tr[i]) - 1), u = tr[i] - mv;
      while (q < k - 1 && tl.mi[q] / 4 < mv) q++;
      const t = tl.mi[q] / 4 > mv ? tl.t0[q] : tl.t0[q] + (tl.t1[q] - tl.t0[q]) * Math.min(1, u);
      if (tr[i + 1] > 0 && t > last) put(last, t, tr[i + 1]);
      if (t > last) last = t;
    }
  }
  if (!any) return null;
  let peak = 0; for (const v of bins) if (v > peak) peak = v;
  // the heaviest spots, well apart
  const spots = [], gap = Math.max(1, Math.round(n / 40)), order = [...bins.keys()].filter(i => bins[i] > 0.2 && bins[i] >= (bins[i - 1] ?? 0) && bins[i] >= (bins[i + 1] ?? 0)).sort((a, b) => bins[b] - bins[a] || a - b);
  for (const i of order) { if (spots.length >= 5) break; if (spots.every(s => Math.abs(s.i - i) >= gap)) spots.push({ i, t: (i + 0.5) / n * total, load: bins[i] }); }
  return { bins, n, total, peak, ops, spots, at: t => bins[Math.min(n - 1, Math.max(0, Math.floor(t / total * n)))], opAt: t => ops.find(o => t <= o.to) || ops.at(-1) };
}

export const percent = v => v === NONE ? 'no estimate' : `${Math.round(v * 100)}%`;
const nice = s => [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].find(v => v >= s) || 14400;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };

function paint(canvas, s, w, h, { from = 0, to = s.total, big = false, now = null, hover = null, time } = {}) {
  const dpr = window.devicePixelRatio || 1, css = getComputedStyle(canvas), col = v => css.getPropertyValue(v).trim();
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  const top = big ? 22 : 2, bottom = big ? 20 : 1, H = h - top - bottom, max = Math.max(1.2, Math.ceil(s.peak * 1.1 * 4) / 4), y = v => top + H * (1 - Math.min(v, max) / max), x = t => (t - from) / (to - from) * w;
  g.font = '11px "IBM Plex Sans", sans-serif';
  if (big) {
    g.strokeStyle = col('--line'); g.fillStyle = col('--muted'); g.lineWidth = 1;
    for (const v of [0, 0.5]) { g.beginPath(); g.moveTo(0, Math.round(y(v)) + 0.5); g.lineTo(w, Math.round(y(v)) + 0.5); g.stroke(); }
    const step = nice((to - from) / Math.max(1, w / 90));
    for (let t = Math.ceil(from / step) * step; t <= to; t += step) { const p = x(t); g.beginPath(); g.moveTo(p, h - bottom); g.lineTo(p, h - bottom + 4); g.stroke(); if (p > 14 && p < w - 14) { g.textAlign = 'center'; g.fillText(time(t), p, h - 5); } }
    g.textAlign = 'left';
    for (const o of s.ops) {
      const a = x(o.from), b = x(o.to); if (b < 0 || a > w) continue;
      if (a > 0) { g.beginPath(); g.moveTo(Math.round(a) + 0.5, 4); g.lineTo(Math.round(a) + 0.5, h - bottom); g.stroke(); }
      const l = Math.max(a, 0) + 5, room = Math.min(b, w) - l - 4; let name = o.name + (o.known ? '' : ' (no estimate)');
      if (room > 24) { while (name.length > 2 && g.measureText(name).width > room) name = name.slice(0, -2).trimEnd() + '…'; if (name.length > 2) g.fillText(name, l, 15); }
    }
  }
  const blue = col('--accent'), red = col('--red'), tops = new Float32Array(Math.ceil(w));
  for (let p = 0; p < tops.length; p++) {
    const i0 = Math.max(0, Math.floor((from + (to - from) * p / w) / s.total * s.n)), i1 = Math.min(s.n - 1, Math.max(i0, Math.ceil((from + (to - from) * (p + 1) / w) / s.total * s.n) - 1));
    let m = NONE; for (let i = i0; i <= i1; i++) if (s.bins[i] > m) m = s.bins[i]; tops[p] = m;
  }
  g.fillStyle = blue; g.globalAlpha = 0.25; for (let p = 0; p < tops.length; p++) if (tops[p] > 0) g.fillRect(p, y(tops[p]), 1, y(0) - y(tops[p])); g.globalAlpha = 1;
  // the outline, red where it is over the limit
  for (const over of [false, true]) {
    g.strokeStyle = over ? red : blue; g.lineWidth = big ? 2 : 1.25; g.lineJoin = 'round'; g.beginPath(); let on = false;
    for (let p = 0; p < tops.length; p++) { const v = tops[p]; if (v < 0 || (over && v <= 1 && !(tops[p + 1] > 1))) { on = false; continue; } on ? g.lineTo(p + 0.5, y(v)) : g.moveTo(p + 0.5, y(v)); on = true; }
    g.stroke();
  }
  g.strokeStyle = red; g.lineWidth = 1; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(0, Math.round(y(1)) + 0.5); g.lineTo(w, Math.round(y(1)) + 0.5); g.stroke(); g.setLineDash([]);
  if (hover !== null) { g.strokeStyle = col('--muted'); g.beginPath(); g.moveTo(x(hover), top); g.lineTo(x(hover), h - bottom); g.stroke(); }
  if (now !== null && now >= from && now <= to) { g.strokeStyle = col('--text'); g.lineWidth = 2; const p = Math.min(w - 1, Math.max(1, x(now))); g.beginPath(); g.moveTo(p, top); g.lineTo(p, h - bottom); g.stroke(); }
  return y;
}

export class LoadGraph {
  // strip: the button in the simulation bar; host: where the big one goes; jump(t): show the job at that moment; time(t): as text
  constructor({ strip, host, jump, time }) {
    Object.assign(this, { strip, host, jump, time, s: null, t: 0, big: null, zoom: 1 });
    this.mini = el('canvas'); this.mark = el('i', 'load-now'); this.num = el('span', 'load-num'); const plot = this.plot = el('span', 'load-plot'); plot.append(this.mini, this.mark); strip.append(el('span', 'load-name', 'Load'), plot, this.num);
    strip.onclick = () => this.big ? this.close() : this.open();
    new ResizeObserver(() => this.small()).observe(plot);
    new MutationObserver(() => { this.small(); this.draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && this.big) { e.stopPropagation(); this.close(); } }, true);
  }
  set(series) {
    this.s = series; this.strip.classList.toggle('hidden', !series);
    if (!series) return this.close();
    this.small(); if (this.big) { this.close(); this.open(); }
  }
  small() { const r = this.plot.getBoundingClientRect(); if (this.s && r.width > 4) paint(this.mini, this.s, r.width, r.height); }
  // the simulation is at time t; result: the whole job is shown, so say how high it gets
  at(t, result = false) {
    if (!this.s) return;
    this.t = t; this.mark.style.left = `${100 * t / this.s.total}%`;
    const v = result ? this.s.peak : this.s.at(t);
    this.num.textContent = result ? `peak ${percent(v)}` : percent(v); this.num.classList.toggle('over', v > 1);
    if (!this.big) return;
    const { scroll } = this, W = scroll.clientWidth * this.zoom, x = t / this.s.total * W;
    if (!result && !this.held && (x < scroll.scrollLeft || x > scroll.scrollLeft + scroll.clientWidth * 0.92)) scroll.scrollLeft = x - scroll.clientWidth * 0.1; // keep up with the cutter
    this.draw();
  }
  open() {
    if (!this.s) return;
    const b = this.big = el('div', 'load-big'), head = el('div', 'load-head'), btn = (text, title, fn) => { const x = el('button', 'ghost', text); x.title = title; x.setAttribute('aria-label', title); x.onclick = fn; return x; };
    b.setAttribute('role', 'dialog'); b.setAttribute('aria-label', 'Cutting load');
    this.info = el('span', 'load-info');
    head.append(el('b', '', 'Cutting load'), this.info, btn('−', 'Zoom out', () => this.setZoom(this.zoom / 2)), btn('+', 'Zoom in', () => this.setZoom(this.zoom * 2)), btn('Whole job', 'Show the whole job', () => this.setZoom(1)), btn('✕', 'Close', () => this.close()));
    const body = el('div', 'load-body'); this.axis = el('div', 'load-axis'); this.scroll = el('div', 'load-scroll'); this.scroll.tabIndex = 0;
    this.wide = el('div', 'load-wide'); this.canvas = el('canvas'); this.wide.append(this.canvas); this.scroll.append(this.wide); body.append(this.axis, this.scroll);
    const spots = el('div', 'load-spots'); if (this.s.spots.length) spots.append(el('span', '', 'Heaviest:'));
    for (const p of this.s.spots) { const x = btn(`${this.time(p.t)} · ${percent(p.load)}`, `Show this moment: ${this.s.opAt(p.t).name}`, () => { this.held = false; this.jump(p.t); }); if (p.load > 1) x.classList.add('over'); spots.append(x); }
    b.append(head, body, spots, el('p', 'muted-p', '100% is the most this cutter should take before it bends too far or could break. It is an estimate, so keep listening to the machine. Click the graph to go to that moment. Scroll to move, Ctrl + scroll to zoom.'));
    this.host.append(b); b.style.bottom = `${this.host.getBoundingClientRect().bottom - this.strip.closest('.simbar').getBoundingClientRect().top + 8}px`;
    this.strip.setAttribute('aria-expanded', 'true');
    const timeAt = e => { const r = this.scroll.getBoundingClientRect(); return Math.min(this.s.total, Math.max(0, (this.scroll.scrollLeft + e.clientX - r.left) / (this.scroll.clientWidth * this.zoom) * this.s.total)); };
    this.scroll.onpointermove = e => { this.hover = timeAt(e); this.held = true; this.draw(); };
    this.scroll.onpointerleave = () => { this.hover = null; this.held = false; this.draw(); };
    this.scroll.onclick = e => { if (e.offsetY <= this.scroll.clientHeight) this.jump(timeAt(e)); };
    this.scroll.onscroll = () => this.draw();
    this.scroll.addEventListener('wheel', e => { e.preventDefault(); if (e.ctrlKey) this.setZoom(this.zoom * (e.deltaY < 0 ? 1.5 : 1 / 1.5), timeAt(e), e.clientX - this.scroll.getBoundingClientRect().left); else this.scroll.scrollLeft += e.deltaY || e.deltaX; }, { passive: false });
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(this.scroll);
    this.zoom = 1; this.hover = null; this.setZoom(1);
  }
  setZoom(z, keep = this.t, px = this.scroll.clientWidth / 2) {
    this.zoom = Math.min(256, Math.max(1, z)); this.wide.style.width = `${this.zoom * 100}%`;
    this.scroll.scrollLeft = keep / this.s.total * this.scroll.clientWidth * this.zoom - px; this.draw();
  }
  draw() {
    if (!this.big || !this.s) return;
    const w = this.scroll.clientWidth, h = this.scroll.clientHeight, W = w * this.zoom, s = this.s, from = this.scroll.scrollLeft / W * s.total;
    if (!(w > 0)) return;
    this.canvas.style.width = `${w}px`; this.canvas.style.height = `${h}px`;
    const y = paint(this.canvas, s, w, h, { from, to: from + s.total / this.zoom, big: true, now: this.t, hover: this.hover, time: this.time });
    this.axis.replaceChildren(...[[0, '0%'], [0.5, '50%'], [1, 'Limit 100%']].map(([v, text]) => { const l = el('span', v === 1 ? 'over' : '', text); l.style.top = `${y(v)}px`; return l; }));
    const t = this.hover ?? this.t; this.info.textContent = `${this.time(t)} · ${percent(s.at(t))} · ${s.opAt(t).name}`;
  }
  close() { this.ro?.disconnect(); this.big?.remove(); this.big = null; this.strip.setAttribute('aria-expanded', 'false'); }
}
