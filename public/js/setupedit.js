// Placing the part in its plate, and clamps and keep-out zones, by dragging: in the 3D view and on the small map in the Setup
// panel. Both hand over a point in mm from the front-left corner of the stock; the rules (snapping, sizes) are in setupgeo.js.
import * as THREE from 'three';
import { stockAround, marginsOf, dragPart, dragFixture, resizeFixture, grips, fixtureClash, MIN_SIZE } from './setupgeo.js';

const CURSOR = { w: 'ew-resize', e: 'ew-resize', n: 'ns-resize', s: 'ns-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', h: 'ns-resize' };
const f1 = v => String(Math.round(v * 10) / 10);

export class SetupEditor {
  /** app: { viewer, stock(), bounds(), fixtures(), canEdit(), cutter(), clearance(), select(i), live(), done(kind), add(f) } */
  constructor(app) {
    Object.assign(this, { app, sel: null, hover: null, drag: null, partMode: false, draw: false });
    const el = this.el = app.viewer.renderer.domElement;
    this.ray = new THREE.Raycaster();
    this.tip = document.createElement('div'); this.tip.className = 'drag-tip hidden'; el.parentElement.appendChild(this.tip);
    el.addEventListener('pointerdown', e => this.down3d(e), true);
    el.addEventListener('pointermove', e => this.move3d(e), true);
    el.addEventListener('pointerup', e => this.up3d(e), true);
    el.addEventListener('pointercancel', e => this.up3d(e, true), true);
    document.addEventListener('keydown', e => this.key(e), true);
  }
  box() { return stockAround(this.app.bounds(), this.app.stock()); }
  size() { const b = this.box(); return [b.xmax - b.xmin, b.ymax - b.ymin]; }
  fixture(i = this.sel) { return i === null ? null : this.app.fixtures()[i] || null; }
  pick(i) { if (this.sel === i) return; this.sel = i; this.app.select(i); this.show(); }
  reset() { this.cancel(); this.sel = this.hover = null; this.partMode = this.draw = false; this.el.style.cursor = ''; this.show(); }

  // ---- one drag, wherever it comes from. p: mm from the corner of the stock
  begin(kind, p, { i = null, grip = '' } = {}) {
    const s = this.app.stock(), b = this.app.bounds(), m = marginsOf(b, this.box()), f = i === null ? null : this.app.fixtures()[i];
    this.drag = { kind, i, grip, p0: [...p], moved: false, at0: [m.left, m.front], f0: f && { ...f }, s0: s.at ? [...s.at] : null };
  }
  update(p, { fine = false, snap = 3, dz = 0 } = {}) {
    const d = this.drag; if (!d) return;
    if (!d.moved && Math.hypot(p[0] - d.p0[0], p[1] - d.p0[1]) < 0.3 && Math.abs(dz) < 0.3) return;
    d.moved = true; const size = this.size(), dx = p[0] - d.p0[0], dy = p[1] - d.p0[1]; this.lines = [];
    if (d.kind === 'part') {
      const s = this.app.stock(), r = dragPart(this.app.bounds(), s, [d.at0[0] + dx, d.at0[1] + dy], { gap: this.app.gap?.() ?? 5, snap: fine ? 0 : snap, fine });
      s.at = r.at; const m = marginsOf(this.app.bounds(), this.box());
      this.text = `left ${f1(m.left)} · right ${f1(m.right)} · front ${f1(m.front)} · back ${f1(m.back)} mm`;
    } else {
      const f = this.app.fixtures()[d.i]; if (!f) return this.cancel();
      const others = this.app.fixtures().filter((o, k) => k !== d.i);
      if (d.kind === 'move') { const r = dragFixture(d.f0, d.f0.x + dx, d.f0.y + dy, { size, others, snap, fine }); f.x = r.x; f.y = r.y; this.lines = r.lines; this.text = `X ${f1(f.x)}  Y ${f1(f.y)} mm`; }
      else if (d.grip === 'h') { f.h = Math.max(1, fine ? Math.round((d.f0.h + dz) * 10) / 10 : Math.round(d.f0.h + dz)); this.text = `${f1(f.h)} mm high`; }
      else { Object.assign(f, resizeFixture(d.f0, d.grip, p, { size, snap, fine })); this.text = `${f1(f.w)} × ${f1(f.l)} mm`; }
      const c = this.clash(f); if (c) this.text += c === 'part' ? ' · on the part' : ' · in the cutter’s way';
    }
    this.app.live(d.kind); this.show();
  }
  end() {
    const d = this.drag; this.drag = null; this.lines = []; this.tip.classList.add('hidden'); if (!d) return false;
    if (d.kind === 'draw') { const f = this.app.fixtures()[d.i]; this.draw = false; if (!d.moved || f.w < MIN_SIZE || f.l < MIN_SIZE) { this.app.fixtures().splice(d.i, 1); this.sel = null; } this.app.done('fixture'); return true; }
    this.show(); if (d.moved) this.app.done(d.kind === 'part' ? 'part' : 'fixture'); return d.moved;
  }
  cancel() {
    const d = this.drag; if (!d) return; this.drag = null; this.lines = []; this.tip.classList.add('hidden');
    if (d.kind === 'part') this.app.stock().at = d.s0; else if (d.kind === 'draw') { this.app.fixtures().splice(d.i, 1); this.sel = null; } else if (this.app.fixtures()[d.i]) Object.assign(this.app.fixtures()[d.i], d.f0);
    this.app.live(d.kind); this.show();
  }
  clash(f) { return f.kind === 'keep-out' || f.enabled === false ? null : fixtureClash(f, this.app.bounds(), this.box(), this.app.cutter(), this.app.clearance()); }

  // ---- 3D
  aim(e) {
    const r = this.el.getBoundingClientRect(), v = this.app.viewer; v.camera.updateMatrixWorld(); v.setupGroup.updateWorldMatrix(true, false);
    this.ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), v.camera);
    return this.ray.ray.clone().applyMatrix4(v.setupGroup.matrixWorld.clone().invert());
  }
  onPlane(ray, z) { const p = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), new THREE.Vector3()); if (!p) return null; const b = this.box(); return [p.x - b.xmin, p.y - b.ymin]; }
  top(f) { const b = this.box(); return f.kind === 'keep-out' ? b.zmax + 0.5 : b.zmax + Number(f.h || 0); }
  px(x, y, z) { // a point (mm from the corner of the stock) on the screen
    const b = this.box(), r = this.el.getBoundingClientRect(), v = this.app.viewer, p = v.setupGroup.localToWorld(new THREE.Vector3(b.xmin + x, b.ymin + y, z)).project(v.camera);
    return [r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height];
  }
  handles() {
    const f = this.fixture(); if (!f || f.enabled === false) return [];
    const z = this.top(f), out = grips(f).map(g => ({ ...g, z }));
    if (f.kind !== 'keep-out') out.push({ id: 'h', x: +f.x + f.w / 2, y: +f.y + f.l / 2, z }); return out;
  }
  hit(e) {
    const ray = this.aim(e), b = this.box();
    let best = null; for (const h of this.handles()) { const p = this.px(h.x, h.y, h.z), d = Math.hypot(p[0] - e.clientX, p[1] - e.clientY); if (d < 11 && (!best || d < best.d)) best = { kind: 'size', i: this.sel, grip: h.id, z: h.z, d }; }
    if (best) return best;
    let near = null; for (const [i, f] of this.app.fixtures().entries()) {
      if (f.enabled === false) continue;
      const z1 = this.top(f), z0 = f.kind === 'keep-out' ? b.zmin : b.zmax, x = b.xmin + +f.x, y = b.ymin + +f.y, p = ray.intersectBox(new THREE.Box3(new THREE.Vector3(x, y, z0), new THREE.Vector3(x + +f.w, y + +f.l, z1)), new THREE.Vector3());
      if (p) { const d = p.distanceTo(ray.origin); if (!near || d < near.d) near = { kind: 'move', i, z: Math.min(z1, Math.max(z0, p.z)), d }; }
    }
    if (near) return near;
    if (this.partMode && ray.intersectBox(new THREE.Box3(new THREE.Vector3(b.xmin, b.ymin, b.zmin), new THREE.Vector3(b.xmax, b.ymax, b.zmax)), new THREE.Vector3())) { const pb = this.app.bounds(), at = new THREE.Vector3(); if (ray.intersectBox(new THREE.Box3(new THREE.Vector3(pb.xmin, pb.ymin, pb.zmin), new THREE.Vector3(pb.xmax, pb.ymax, pb.zmax)), at)) return { kind: 'part', z: at.z }; }
    return null;
  }
  down3d(e) {
    this._at = [e.clientX, e.clientY]; if (e.button !== 0 || !this.app.canEdit()) return;
    let h;
    if (this.draw) {
      const p = this.onPlane(this.aim(e), this.box().zmax); if (!p) return;
      const q = p.map(v => Math.round(v)); this.app.add({ x: q[0], y: q[1], w: MIN_SIZE, l: MIN_SIZE }); h = { kind: 'draw', i: this.app.fixtures().length - 1, grip: 'ne', z: this.box().zmax }; this.sel = h.i; this._pt = q;
    } else h = this.hit(e);
    if (!h) return;
    e.stopPropagation(); e.preventDefault(); this.z = h.z; this.y0 = e.clientY; this.app.viewer.controls.enabled = false;
    try { this.el.setPointerCapture(e.pointerId); } catch { /* fine without */ }
    if (h.i !== undefined && h.kind !== 'draw') this.pick(h.i);
    const p = h.kind === 'draw' ? this._pt : this.onPlane(this.aim(e), h.z); if (p) this.begin(h.kind, p, h); this.by3d = true;
  }
  move3d(e) {
    if (this.drag && this.by3d) {
      e.stopPropagation(); const per = this.mmPerPx(), p = this.onPlane(this.aim(e), this.z) || this.drag.p0, b0 = this.box();
      if (this.drag.kind === 'draw') { const [a, q] = [this.drag.p0, p], f = this.app.fixtures()[this.drag.i], r = v => Math.round(v), w = this.size(), c = (v, m) => Math.max(0, Math.min(m, r(v))); this.drag.moved = true; Object.assign(f, { x: Math.min(c(a[0], w[0]), c(q[0], w[0])), y: Math.min(c(a[1], w[1]), c(q[1], w[1])), w: Math.abs(c(q[0], w[0]) - c(a[0], w[0])), l: Math.abs(c(q[1], w[1]) - c(a[1], w[1])) }); this.text = `${f1(f.w)} × ${f1(f.l)} mm`; this.app.live('draw'); this.show(); }
      else this.update(p, { fine: e.shiftKey, snap: Math.min(8, 8 * per), dz: (this.y0 - e.clientY) * per });
      if (this.drag?.kind === 'part') { // the plate and the machine move under the part: let the camera go along, so the part follows the mouse
        const b1 = this.box(), v = this.app.viewer, dx = b1.xmin - b0.xmin, dy = b1.ymin - b0.ymin; for (const o of [v.camera.position, v.controls.target]) { o.x += dx; o.y += dy; } v.invalidate();
      }
      this.say(e); return;
    }
    if (e.buttons || !this.app.canEdit()) return;
    const h = this.draw ? null : this.hit(e), key = h ? h.kind + h.i + (h.grip || '') : ''; this.el.style.cursor = this.draw ? 'crosshair' : !h ? '' : h.grip ? CURSOR[h.grip] : 'grab';
    if (key !== this._key) { this._key = key; this.hover = h && h.kind !== 'part' ? h.i : null; this.show(); }
  }
  up3d(e, stop = false) {
    if (!this.by3d) { if (e.button === 0 && this.sel !== null && this.app.canEdit() && this._at && Math.hypot(e.clientX - this._at[0], e.clientY - this._at[1]) < 4) this.pick(null); return; }
    e.stopPropagation(); this.by3d = false; this.app.viewer.controls.enabled = true; try { this.el.releasePointerCapture(e.pointerId); } catch { /* already gone */ }
    if (stop) this.cancel(); else this.end();
  }
  mmPerPx() { const v = this.app.viewer; return 2 * v.camera.position.distanceTo(v.controls.target) * Math.tan(v.camera.fov * Math.PI / 360) / (this.el.clientHeight || 1); }
  say(e) { if (!this.drag?.moved) return; const r = this.el.parentElement.getBoundingClientRect(); this.tip.textContent = this.text || ''; this.tip.style.left = `${e.clientX - r.left + 16}px`; this.tip.style.top = `${e.clientY - r.top + 14}px`; this.tip.classList.remove('hidden'); }
  key(e) {
    if (!this.app.canEdit() || e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    const f = this.fixture(), k = e.key, stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (k === 'Escape' && (this.drag || this.draw || f)) { stop(); if (this.drag) { this.cancel(); this.by3d = false; this.app.viewer.controls.enabled = true; } else if (this.draw) { this.draw = false; this.app.select(this.sel); } else this.pick(null); return; }
    if (!f || this.drag) return;
    if (k === 'Delete' || k === 'Backspace') { stop(); this.app.fixtures().splice(this.sel, 1); this.sel = null; this.app.done('fixture'); return; }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'd') { stop(); this.copy(); return; }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[k]; if (!d || e.ctrlKey || e.altKey) return;
    stop(); const s = e.shiftKey ? 0.1 : 1; f.x = Math.round((+f.x + d[0] * s) * 100) / 100; f.y = Math.round((+f.y + d[1] * s) * 100) / 100; this.app.live('move'); this.show(); this.app.done('nudge');
  }
  copy(i = this.sel) { const f = this.fixture(i); if (!f) return; const [W] = this.size(), x = +f.x + +f.w + 5 + +f.w <= W + +f.w ? +f.x + +f.w + 5 : +f.x - +f.w - 5; this.app.fixtures().push({ ...f, x: Math.round(x * 100) / 100, name: `${f.kind === 'keep-out' ? 'Keep-out' : 'Clamp'} ${this.app.fixtures().length + 1}` }); this.sel = this.app.fixtures().length - 1; this.app.done('fixture'); }

  // the frame, handles and guide lines of the selected clamp
  show() {
    const v = this.app.viewer; if (this.marks) { v.setupGroup.remove(this.marks); this.marks.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); this.marks = null; }
    v.invalidate(); if (!this.app.bounds() || !this.app.canEdit()) return;
    const g = new THREE.Group(), b = this.box(), line = (pts, color) => { const l = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true })); l.renderOrder = 20; g.add(l); };
    const frame = (f, color) => { const x0 = b.xmin + +f.x, y0 = b.ymin + +f.y, x1 = x0 + +f.w, y1 = y0 + +f.l, z = this.top(f); line([x0, y0, z, x1, y0, z, x1, y0, z, x1, y1, z, x1, y1, z, x0, y1, z, x0, y1, z, x0, y0, z], color); };
    const h = this.hover !== null && this.hover !== this.sel ? this.fixture(this.hover) : null; if (h) frame(h, 0xffffff);
    const f = this.fixture(); if (f && f.enabled !== false) {
      frame(f, 0x3d9bff); const hs = this.handles();
      for (const [size, color] of [[13, 0x1b6fd0], [8, 0xffffff]]) { const p = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(hs.flatMap(q => [b.xmin + q.x, b.ymin + q.y, q.z]), 3)), new THREE.PointsMaterial({ color, size: size * v.renderer.getPixelRatio(), sizeAttenuation: false, depthTest: false, transparent: true })); p.renderOrder = 21 + (size < 10); g.add(p); }
    }
    for (const [ax, t] of this.lines || []) line(ax === 'x' ? [b.xmin + t, b.ymin - 15, b.zmax, b.xmin + t, b.ymax + 15, b.zmax] : [b.xmin - 15, b.ymin + t, b.zmax, b.xmax + 15, b.ymin + t, b.zmax], 0x3ddc84);
    if (g.children.length) { this.marks = g; v.setupGroup.add(g); }
  }

  // ---- the map in the panel: the plate from above, front at the bottom. outline: loops of the part [[x, y], ...]
  mapSvg(outline) {
    const b = this.box(), pb = this.app.bounds(), [W, L] = this.size(), fx = this.app.fixtures(), all = [[0, 0], [W, L], ...fx.flatMap(f => [[+f.x, +f.y], [+f.x + +f.w, +f.y + +f.l]]), [pb.xmin - b.xmin, pb.ymin - b.ymin], [pb.xmax - b.xmin, pb.ymax - b.ymin]];
    const pad = Math.max(W, L) * 0.055, x0 = Math.min(...all.map(p => p[0])) - pad, x1 = Math.max(...all.map(p => p[0])) + pad, y0 = Math.min(...all.map(p => p[1])) - pad, y1 = Math.max(...all.map(p => p[1])) + pad;
    const X = v => +v.toFixed(2), Y = v => +(-v).toFixed(2), dx = -b.xmin, dy = -b.ymin, sw = Math.max(x1 - x0, y1 - y0) / 260;
    const path = outline?.length ? outline.map(l => 'M' + l.map(p => `${X(p[0] + dx)} ${Y(p[1] + dy)}`).join('L') + 'Z').join('') : `M${X(pb.xmin + dx)} ${Y(pb.ymin + dy)}H${X(pb.xmax + dx)}V${Y(pb.ymax + dy)}H${X(pb.xmin + dx)}Z`;
    const fixed = this.app.stock().mode === 'fixed';
    return `<svg class="plate-map" viewBox="${X(x0)} ${Y(y1)} ${X(x1 - x0)} ${X(y1 - y0)}" style="--sw:${sw.toFixed(3)}" role="img" aria-label="The stock from above">
      <rect class="pm-stock" x="0" y="${Y(L)}" width="${X(W)}" height="${X(L)}"/><path class="pm-part ${fixed ? 'move' : ''}" data-map="part" d="${path}" fill-rule="evenodd"/>
      ${fx.map((f, i) => `<rect class="pm-fx ${f.kind === 'keep-out' ? 'zone' : ''} ${f.enabled === false ? 'off' : ''} ${i === this.sel ? 'sel' : ''} ${this.clash(f) ? 'bad' : ''}" data-map="fx" data-i="${i}" x="${X(+f.x)}" y="${Y(+f.y + +f.l)}" width="${X(+f.w)}" height="${X(+f.l)}"/>`).join('')}
      ${this.fixture() ? grips(this.fixture()).map(h => `<rect class="pm-grip" data-map="grip" data-g="${h.id}" style="cursor:${CURSOR[h.id]}" x="${X(h.x - 4 * sw)}" y="${X(-h.y - 4 * sw)}" width="${X(8 * sw)}" height="${X(8 * sw)}"/>`).join('') : ''}
      <text class="pm-t" x="${X(W / 2)}" y="${X(pad * 0.5 + 5 * sw)}" text-anchor="middle" font-size="${X(9 * sw)}">front</text></svg>`;
  }
  bindMap(host, outline) {
    const draw = () => { host.innerHTML = this.mapSvg(outline); }; draw(); this.redrawMap = draw;
    const at = (e, m) => { const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m); return [p.x, -p.y]; };
    host.onpointerdown = e => {
      const t = e.target.closest('[data-map]'), kind = t?.dataset.map; if (e.button !== 0) return;
      if (!t) return this.pick(null); if (kind === 'part' && this.app.stock().mode !== 'fixed') return;
      e.preventDefault(); const m = host.querySelector('svg').getScreenCTM().inverse(), per = Math.abs(m.a); // (the scale of the moment the drag starts)
      const i = kind === 'fx' ? Number(t.dataset.i) : this.sel; if (kind === 'fx') this.pick(i);
      const go = ev => { this.update(at(ev, m), { fine: ev.shiftKey, snap: 6 * per }); }, off = ev => { removeEventListener('pointermove', go); removeEventListener('pointerup', off); removeEventListener('pointercancel', off); if (ev.type === 'pointercancel') this.cancel(); else this.end(); };
      this.begin(kind === 'part' ? 'part' : kind === 'fx' ? 'move' : 'size', at(e, m), { i: kind === 'part' ? null : i, grip: t.dataset.g || '' });
      addEventListener('pointermove', go); addEventListener('pointerup', off); addEventListener('pointercancel', off);
    };
  }
}
