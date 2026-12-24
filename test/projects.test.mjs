// The projects panel's list: folders, search, order, cleaning what was saved, and the little pictures.
// Run: node test/projects.test.mjs
import assert from 'node:assert/strict';
import { cleanIndex, arrange, ago, isOpen, drawThumb } from '../public/js/projectpanel.js';

const P = cleanIndex({ folders: [{ id: 'f1', name: 'Lathe' }, { id: 'f2', name: 'Brackets', shut: 1 }, { id: 'f1', name: 'double' }, null], list: [{ id: 'a', name: 'Plate 10', folder: 'f1', at: 5 }, { id: 'b', name: 'Plate 2', folder: 'f1', at: 9, open: false }, { id: 'c', name: '', folder: 'gone' }, { id: 'a', name: 'double' }, { name: 'no id' }, 7] });
assert.deepEqual(P.folders, [{ id: 'f1', name: 'Lathe' }, { id: 'f2', name: 'Brackets', shut: true }]);
assert.deepEqual(P.list, [{ id: 'a', name: 'Plate 10', folder: 'f1', at: 5 }, { id: 'b', name: 'Plate 2', folder: 'f1', at: 9, open: false }, { id: 'c', name: 'Project' }]);
assert.deepEqual(cleanIndex(null), { list: [], folders: [] }); assert.deepEqual(P.list.map(isOpen), [true, false, true], 'projects from older versions keep their tab');
const show = o => arrange(P, o).map(g => [g.folder?.name || '-', g.items.map(p => p.id).join('')]);
assert.deepEqual(show(), [['Brackets', ''], ['Lathe', 'ba'], ['-', 'c']]); assert.deepEqual(show({ sort: 'name' })[1], ['Lathe', 'ba'], '2 before 10');
assert.deepEqual(show({ find: 'plate 1' }), [['Lathe', 'a'], ['-', '']]); assert.deepEqual(show({ find: 'lathe' })[0], ['Lathe', 'ba'], 'a folder name finds what is in it');
const now = 1e12; assert.deepEqual([0, 30e3, 5 * 60e3, 3 * 3600e3, 30 * 3600e3, 3 * 86400e3].map((d, i) => ago(i ? now - d : 0, now)), ['', 'just now', '5 min ago', '3 h ago', 'yesterday', '3 days ago']);
const t = drawThumb(Float32Array.from([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 0, 0, 10, 10, 0, 0, 10, 0]), 96, 72), solid = t.filter((v, i) => i % 4 === 3 && v).length; assert.ok(solid > 800 && solid < 96 * 72 * 0.7, `covers ${solid} pixels`); assert.equal(t[3], 0, 'clear corners');
console.log('projects panel tests passed');
