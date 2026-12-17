// A small made-up gantry machine with known travel, in the format the Fusion export script writes.
import * as THREE from 'three';

export const box = (x0, y0, z0, x1, y1, z1) => {
  const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return { pos: Float32Array.from(g.attributes.position.array), idx: Uint32Array.from(g.index.array) };
};
const merge = (a, b) => ({ pos: Float32Array.from([...a.pos, ...b.pos]), idx: Uint32Array.from([...a.idx, ...[...b.idx].map(i => i + a.pos.length / 3)]) });
// A gantry machine drawn upright: X right, Y back, Z up. Travel by its rails: X 300, Y 400, Z 100.
// turn: how the CAD file's axes are swapped, like a Y-up Fusion design
export const parts = [ // name, parent, shape
  ['Machine', -1], ['Frame:1', 0, box(0, 0, 0, 600, 700, 50)], ['Y axis:1', 0], ['Linear Rail:1', 2, box(20, 100, 50, 40, 600, 70)], ['Linear Rail:2', 2, box(560, 100, 50, 580, 600, 70)],
  ['X Axis:1', 0], ['Linear Block:1', 5, box(10, 100, 60, 50, 200, 90)], ['Linear Block:2', 5, box(550, 100, 60, 590, 200, 90)], ['Beam:1', 5, box(0, 120, 200, 600, 180, 280)], ['Linear Rail:3', 5, box(100, 110, 230, 500, 120, 250)],
  ['Z Axis:1', 0], ['Linear Block:3', 10, box(150, 100, 220, 250, 115, 260)], ['Z Plate:1', 10, box(150, 90, 190, 250, 100, 420)], ['Rails:1', 10, box(190, 80, 200, 210, 90, 400)],
  ['Moving:1', 10], ['Linear Block:4', 14, box(180, 70, 300, 220, 85, 400)], ['Spindle v2:1', 14, merge(box(160, 0, 260, 240, 80, 450), box(190, 30, 230, 210, 50, 262))],
  ['Enclosure:1', 0], ['Panels:1', 17], ['Component1:1', 18, box(-20, -20, 0, -10, 720, 600)], ['Component2:1', 18, box(-20, 720, 0, 620, 730, 600)], ['Table:1', 17, box(0, 0, -800, 600, 700, 0)],
];
export const R0 = { upright: p => p, yUp: ([x, y, z]) => [x, z, -y], upsideDown: ([x, y, z]) => [-x, y, -z], xUp: ([x, y, z]) => [z, x, y] };
export function exported(turn, { joints = [], rigid = [], grounded = [1], up = 'Z' } = {}) {
  const meshes = []; const bytes = []; let end = 0;
  const add = a => { const p = end; bytes.push(new Uint8Array(a.buffer)); end += a.byteLength; return p; };
  parts.forEach(([name, , s], i) => {
    if (!s) return;
    const pos = new Float32Array(s.pos.length); for (let k = 0; k < pos.length; k += 3) pos.set(turn([s.pos[k], s.pos[k + 1], s.pos[k + 2]]), k);
    meshes.push({ node: i, name, nv: pos.length / 3, nt: s.idx.length / 3, pos: add(pos), idx: add(s.idx) });
  });
  const bin = new Uint8Array(end); let o = 0; for (const b of bytes) { bin.set(b, o); o += b.length; }
  const j = { format: 'datum-machine', version: 1, up, nodes: parts.map(([name, parent]) => ({ name, parent })), meshes, joints, rigid, grounded };
  return { 'machine.json': new TextEncoder().encode(JSON.stringify(j)), 'shapes.bin': bin };
}
export const at = n => parts.findIndex(p => p[0] === n);
