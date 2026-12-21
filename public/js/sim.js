// Material-removal simulation, page side: SimClient talks to the simulation worker (cam/simworker.js), StockView draws
// the stock it sends back. All the cutting maths is in cam/stockcore.js, cam/simjob.js and cam/stockmesh.js.
import * as THREE from 'three';
import { createCadEdges } from './display/edges.js';

export const COMPARE_LEGEND = [{ label: 'Over-cut', color: '#e0413a' }, { label: 'On size ±0.05', color: '#3fb56b' }, { label: '0.05–0.3 mm left', color: '#e8d23b' }, { label: '0.3–1 mm left', color: '#ef8f2f' }, { label: '> 1 mm left', color: '#9b59d0' }];

// Kept for the whole session, so their shaders are only compiled once.
// polygonOffset pushes the stock back a hair so toolpath lines lying on the surface draw cleanly
const look = { vertexColors: true, alphaTest: 0.01, metalness: 0.05, roughness: 0.5, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
const SURFACE = new THREE.MeshStandardMaterial({ ...look, side: THREE.DoubleSide });
const UNDERSIDE = new THREE.MeshStandardMaterial({ ...look, side: THREE.BackSide }); // only visible from underneath

export class StockView {
  constructor(stock) {
    this.stock = stock;
    this.sphere = new THREE.Box3(new THREE.Vector3(stock.xmin, stock.ymin, stock.zmin), new THREE.Vector3(stock.xmax, stock.ymax, stock.zmax)).getBoundingSphere(new THREE.Sphere());
    this.group = new THREE.Group();
    this.chunks = new Map(); // 'a,b' -> { top, bottom }
    this.walls = null;
    // crisp feature edges (wall rims, outer top edges, corners)
    this.edges = new THREE.Group(); this.edges.name = 'simEdges'; this.edges.userData.fat = true;
    this.below = new THREE.Group(); // undersides, only drawn when looking from below
    this.group.add(this.edges, this.below);
    this.group.userData.edges = this.edges; // the viewer registers this for resolution / colour updates
    const eye = new THREE.Vector3();
    this.group.userData.beforeDraw = camera => { this.below.visible = this.group.worldToLocal(camera.getWorldPosition(eye)).z < stock.zmin; };
    // a solid chunk's underside is one rectangle
    this.flat = new THREE.PlaneGeometry(1, 1);
    const n = this.flat.attributes.position.count, white = lin(0.78, 0.80, 0.83);
    this.flat.setAttribute('color', new THREE.BufferAttribute(new Float32Array(Array.from({ length: n }, () => [...white, 1]).flat()), 4));
  }

  _geo({ pos, nor, col, idx }) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true));
    g.setAttribute('color', new THREE.BufferAttribute(col, 4, true));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    return g;
  }

  // Show a patch from the worker.
  apply(patch) {
    for (const c of patch.chunks) {
      const key = `${c.a},${c.b}`;
      let m = this.chunks.get(key);
      if (!m) { m = {}; this.chunks.set(key, m); }
      if (m.top) { this.group.remove(m.top); m.top.geometry.dispose(); m.top = null; }
      if (m.bottom) { this.below.remove(m.bottom); if (m.bottom.geometry !== this.flat) m.bottom.geometry.dispose(); m.bottom = null; }
      if (c.empty) continue;
      m.top = new THREE.Mesh(this._geo(c), SURFACE);
      m.top.geometry.computeBoundingSphere(); // chunks out of view are not drawn
      m.bottom = this._bottom(c);
      this.group.add(m.top); this.below.add(m.bottom);
    }
    if (patch.walls) {
      if (this.walls) { this.group.remove(this.walls); this.walls.geometry.dispose(); }
      this.walls = new THREE.Mesh(this._geo(patch.walls), SURFACE);
      this.walls.geometry.boundingSphere = this.sphere;
      this.group.add(this.walls);
    }
    if (patch.edges) this._setEdges(patch.edges);
  }

  // opaque underside, a hair below the stock so cut floors that reach the bottom don't flicker through it
  _bottom(c) {
    const { zmin } = this.stock, z = zmin - 0.002, [x0, y0, x1, y1] = c.rect;
    if (!c.under) {
      const m = new THREE.Mesh(this.flat, UNDERSIDE);
      m.scale.set(x1 - x0, y1 - y0, 1); m.position.set((x0 + x1) / 2, (y0 + y1) / 2, z);
      return m;
    }
    const n = c.under.length / 3, pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 4), w = lin(0.78, 0.80, 0.83);
    for (let q = 0; q < n; q++) {
      pos[3 * q] = c.under[3 * q]; pos[3 * q + 1] = c.under[3 * q + 1]; pos[3 * q + 2] = z;
      nor[3 * q + 2] = 1; // turned round automatically when seen from below
      col[4 * q] = w[0]; col[4 * q + 1] = w[1]; col[4 * q + 2] = w[2]; col[4 * q + 3] = c.under[3 * q + 2];
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 4));
    return new THREE.Mesh(g, UNDERSIDE);
  }

  _setEdges(edges) {
    const old = this.edges.children[0], mesh = createCadEdges({ edges }).children[0];
    if (mesh) {
      if (old) { // keep the viewer-managed resolution / width / colour
        const m = mesh.material, o = old.material;
        m.resolution.copy(o.resolution); m.linewidth = o.linewidth; m.color.copy(o.color);
      }
      this.edges.add(mesh);
    }
    if (old) { this.edges.remove(old); old.geometry.dispose(); old.material.dispose(); }
  }

  // Two tiny faces with the stock's materials, for compiling the shaders ahead of time (Viewer.warm).
  static sample() {
    const g = new THREE.PlaneGeometry(1, 1); g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(16).fill(1), 4));
    return new THREE.Group().add(new THREE.Mesh(g, SURFACE), new THREE.Mesh(g, UNDERSIDE));
  }

  dispose() {
    this.group.traverse(o => o.geometry?.dispose());
    this.edges.children[0]?.material.dispose();
    this.flat.dispose();
    this.group.clear(); this.chunks.clear();
  }
}
const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace).toArray();

// The simulation worker. One job at a time: starting another replaces it.
export class SimClient {
  constructor() { this.worker = null; this.model = null; this.id = 0; this.wait = null; this.onPatch = null; }

  _start() {
    this.worker = new Worker('/js/cam/simworker.js', { type: 'module' });
    this.worker.onmessage = ({ data: m }) => {
      if (m.id !== this.id) return; // from a job that was replaced
      if (m.type === 'patch') this.onPatch?.(m);
      else if (m.type === 'progress') this.wait?.progress?.(m.fraction);
      else if (m.type === 'result') this._settle('resolve', m);
      else if (m.type === 'error') { console.error('simulation', m.error); this._settle('reject', new Error(m.error)); }
    };
    this.worker.onerror = e => { this._settle('reject', new Error(e.message || 'The simulation stopped')); this.worker?.terminate(); this.worker = null; };
    this.model = null;
  }
  _settle(how, value) { const w = this.wait; this.wait = null; w?.[how](value); }

  // positions: the part's triangle positions, sent again only when `version` changes. Resolves with { report, total, moves }; with view, patches follow.
  run(job, positions, version, { view = false, compare = false, progress } = {}) {
    this.cancel();
    if (!this.worker) this._start();
    if (this.model !== version) { this.worker.postMessage({ cmd: 'model', tris: positions }); this.model = version; }
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.wait = { resolve, reject, progress };
      this.worker.postMessage({ cmd: 'run', id, job, view, compare });
    });
  }
  seek(t, opts = {}) { this.worker?.postMessage({ cmd: 'seek', id: this.id, t, ...opts }); }
  // Drop the current job, whatever it is doing.
  cancel() {
    this.id++;
    this.worker?.postMessage({ cmd: 'stop' });
    this._settle('reject', Object.assign(new Error('Simulation replaced'), { cancelled: true }));
  }
}
