// A view cube like the one in CAD programs: it turns with the 3D camera, a click looks from that side,
// a drag orbits. Drawn with CSS 3D transforms, so it costs nothing while the view stands still.
import * as THREE from 'three';

const E = 1e-6;          // OrbitControls can't stand exactly on the pole; this is its own margin
const TURN_MS = 250;
const HALF = 26;         // half the cube's edge in px (matches viewcube.css)
const DRAG = 0.012;      // radians per px dragged

// name, the way it faces, and which world directions are "right" and "down" on its label
const FACES = [
  ['top', [0, 0, 1], [1, 0, 0], [0, -1, 0]],
  ['front', [0, -1, 0], [1, 0, 0], [0, 0, -1]],
  ['right', [1, 0, 0], [0, 1, 0], [0, 0, -1]],
  ['back', [0, 1, 0], [-1, 0, 0], [0, 0, -1]],
  ['left', [-1, 0, 0], [0, -1, 0], [0, 0, -1]],
  ['bottom', [0, 0, -1], [1, 0, 0], [0, 1, 0]],
];
const zoneOf = ([x, y, z]) => [z > 0 ? 'top' : z < 0 ? 'bottom' : '', y < 0 ? 'front' : y > 0 ? 'back' : '', x > 0 ? 'right' : x < 0 ? 'left' : ''].filter(Boolean).join('-');

// Unit direction from the point looked at to the camera, for a zone such as 'top' or 'top-front-right'.
export function dirOf(zone) {
  const v = [0, 0, 0];
  for (const part of String(zone).split('-')) {
    const f = FACES.find(f => f[0] === part);
    if (!f) throw new Error(`Unknown view: ${zone}`);
    f[1].forEach((n, i) => { v[i] += n; });
  }
  const l = Math.hypot(...v);
  return v.map(n => n / l);
}

// The camera's quaternion as the CSS matrix3d (column by column) that turns the cube the same way.
// World to view, with y flipped because CSS counts downwards.
export function cubeMatrix({ x, y, z, w }) {
  const right = [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)];
  const up = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
  const back = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
  return [0, 1, 2].flatMap(i => [right[i], -up[i], back[i], 0]).concat(0, 0, 0, 1);
}
const css = m => `matrix3d(${m.map(n => +n.toFixed(6) || 0).join(',')})`;

const make = (tag, cls, parent, attrs = {}) => {
  const e = document.createElement(tag); e.className = cls;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.appendChild(e); return e;
};

export class ViewCube {
  constructor(viewer, host) {
    this.viewer = viewer;
    const root = this.el = make('div', 'vcube', host, { role: 'group', 'aria-label': 'View cube' });
    this.box = make('div', 'vcube-box', root);
    for (const [name, n, right, down] of FACES) {
      const face = make('div', 'vcube-face', this.box, { 'data-face': name });
      face.style.transform = css([...right, 0, ...down, 0, ...n, 0, ...n.map(v => v * HALF), 1]);
      // 3 x 3 zones per face: the middle is the face, the rim its edges and corners
      for (const j of [-1, 0, 1]) for (const i of [-1, 0, 1]) {
        const zone = zoneOf(n.map((v, k) => v + i * right[k] + j * down[k]));
        const mid = !i && !j;
        const cell = make(mid ? 'button' : 'div', 'vcube-cell', face, mid
          ? { type: 'button', 'data-zone': zone, 'aria-label': `Look from the ${name}` }
          : { 'data-zone': zone, 'aria-hidden': 'true' });
        if (mid) cell.textContent = name.toUpperCase();
      }
    }
    this.home = make('button', 'vcube-home', root, { type: 'button', 'aria-label': 'Home view', title: 'Home view' });
    this.home.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M2 7.5 8 2.5l6 5M3.8 6.8V13h3V9.5h2.4V13h3V6.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/></svg>';
    // names the face that has the keyboard, which may be on the far side of the cube
    this.tip = make('div', 'vcube-tip', root, { 'aria-hidden': 'true' });

    root.addEventListener('click', e => this._click(e));
    root.addEventListener('pointerdown', e => this._down(e));
    root.addEventListener('pointermove', e => this._move(e));
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) root.addEventListener(t, () => this._up());
    // an edge or corner lights up on every face it touches
    const light = zone => { for (const c of this.box.querySelectorAll('.vcube-cell')) c.classList.toggle('hot', c.dataset.zone === zone); };
    root.addEventListener('pointerover', e => light(e.target.dataset?.zone));
    root.addEventListener('pointerleave', () => light());
    root.addEventListener('focusin', e => { this.tip.textContent = e.target.matches('.vcube-cell:focus-visible') ? e.target.textContent : ''; });
    root.addEventListener('focusout', () => { this.tip.textContent = ''; });

    viewer.controls.addEventListener('start', () => this.stop()); // whoever grabs the view wins
    viewer.onView = camera => this.update(camera);
    viewer.camera.updateMatrixWorld();
    this.update(viewer.camera);
  }

  update(camera) {
    const t = css(cubeMatrix(camera.quaternion));
    if (t !== this._t) this.box.style.transform = this._t = t;
  }

  // Stop a turn where it is.
  stop() { cancelAnimationFrame(this._raf); this._raf = 0; }

  // Where the camera is around the target: theta 0 = in front (-Y), phi 0 = straight above.
  _angles() {
    const v = this.viewer.camera.position.clone().sub(this.viewer.controls.target), r = v.length();
    return { r, theta: Math.hypot(v.x, v.y) > r * 1e-9 ? Math.atan2(v.x, -v.y) : 0, phi: Math.acos(THREE.MathUtils.clamp(v.z / r, -1, 1)) };
  }
  _place(r, theta, phi) {
    const { camera, controls } = this.viewer, p = THREE.MathUtils.clamp(phi, E, Math.PI - E), s = Math.sin(p);
    camera.position.set(s * Math.sin(theta), -s * Math.cos(theta), Math.cos(p)).multiplyScalar(r).add(controls.target);
    camera.lookAt(controls.target);
    this.viewer.invalidate();
  }
  // Drop any glide left from an earlier drag (it would pull the view off), and make Z up again: fit() leaves
  // Y up after a top view. At the pole theta 0 then shows +Y up from above, -Y up from below.
  _take() {
    this.stop();
    const { camera, controls } = this.viewer, pos = camera.position.clone(), target = controls.target.clone(), damp = controls.enableDamping;
    controls.enableDamping = false; controls.update(); controls.enableDamping = damp;
    camera.position.copy(pos); controls.target.copy(target); camera.up.set(0, 0, 1); camera.lookAt(target);
  }

  look(zone) {
    const [x, y, z] = dirOf(zone);
    this._take();
    const from = this._angles(), phi = Math.acos(z), theta = x || y ? Math.atan2(x, -y) : 0;
    const turn = Math.atan2(Math.sin(theta - from.theta), Math.cos(theta - from.theta)); // the short way round
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return this._place(from.r, theta, phi);
    const start = performance.now(), { position } = this.viewer.camera;
    let last = position.clone();
    const step = () => {
      // moved by something else (a fit, another button): leave it there
      if (position.distanceTo(last) > from.r * 1e-4) return this.stop();
      const k = Math.min(1, (performance.now() - start) / TURN_MS), a = k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2;
      this._place(from.r, from.theta + turn * a, from.phi + (phi - from.phi) * a);
      last = position.clone();
      this._raf = k < 1 ? requestAnimationFrame(step) : 0;
    };
    this._raf = requestAnimationFrame(step);
  }

  _click(e) {
    const dragged = this._dragged; this._dragged = false;
    if (dragged && e.detail) return; // the end of a drag is not a click (keys have detail 0)
    if (e.target.closest('.vcube-home')) { this._take(); return this.viewer.fit(new THREE.Vector3(1, -1.2, 0.9)); }
    const zone = e.target.closest('.vcube-cell')?.dataset.zone;
    if (zone) this.look(zone);
  }
  _down(e) {
    this._dragged = false;
    if (e.button !== 0 || e.target.closest('.vcube-home')) return;
    this._from = { x: e.clientX, y: e.clientY, id: e.pointerId };
  }
  _move(e) {
    const f = this._from;
    if (!f || e.pointerId !== f.id) return;
    if (!(e.buttons & 1)) return this._up();
    if (!this._dragged) {
      if (Math.hypot(e.clientX - f.x, e.clientY - f.y) <= 4) return;
      this._dragged = true; this._take(); Object.assign(f, this._angles());
      this.el.classList.add('dragging');
      try { this.el.setPointerCapture(f.id); } catch {}
    }
    this._place(f.r, f.theta - (e.clientX - f.x) * DRAG, f.phi - (e.clientY - f.y) * DRAG);
  }
  _up() { this._from = null; this.el.classList.remove('dragging'); }
}
