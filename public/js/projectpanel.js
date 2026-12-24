// The projects panel on the left: every project on this computer, in folders, with a picture of its part. Tabs are only the
// ones that are open. The list logic has no DOM, so Node can test it.
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

// projects: { list: [{ id, name, folder?, at?, open? }], folders: [{ id, name, shut? }] }, as saved. Drops what makes no sense.
export function cleanIndex(p) {
  const text = v => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60), ids = new Set();
  const folders = (Array.isArray(p?.folders) ? p.folders : []).filter(f => f && typeof f.id === 'string' && f.id && !ids.has(f.id) && ids.add(f.id)).map(f => ({ id: f.id, name: text(f.name) || 'Folder', ...(f.shut ? { shut: true } : {}) }));
  const known = new Set(folders.map(f => f.id)), seen = new Set();
  const list = (Array.isArray(p?.list) ? p.list : []).filter(x => x && typeof x.id === 'string' && x.id && !seen.has(x.id) && seen.add(x.id))
    .map(x => ({ id: x.id, name: text(x.name) || 'Project', ...(known.has(x.folder) ? { folder: x.folder } : {}), ...(Number.isFinite(x.at) ? { at: x.at } : {}), ...(x.open === false ? { open: false } : {}) }));
  return { list, folders };
}
export const isOpen = p => p.open !== false;

// What the panel shows: [{ folder: null | folder, items }], folders by name, then the rest. A search looks everywhere and opens every folder.
export function arrange({ list, folders = [] }, { find = '', sort = 'recent' } = {}) {
  const q = find.trim().toLowerCase(), order = sort === 'name' ? byName : (a, b) => (b.at || 0) - (a.at || 0) || byName(a, b);
  const hit = p => !q || p.name.toLowerCase().includes(q) || (folders.find(f => f.id === p.folder)?.name.toLowerCase().includes(q) ?? false);
  const out = [...folders].sort(byName).map(folder => ({ folder, items: list.filter(p => p.folder === folder.id && hit(p)).sort(order) })).filter(g => !q || g.items.length);
  return [...out, { folder: null, items: list.filter(p => !folders.some(f => f.id === p.folder) && hit(p)).sort(order) }];
}

export function ago(at, now = Date.now()) {
  if (!at) return '';
  const m = Math.floor((now - at) / 60000), d = Math.floor(m / 1440);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : d === 1 ? 'yesterday' : d < 14 ? `${d} days ago` : new Date(at).toLocaleDateString();
}

// A small shaded picture of the part, drawn without the graphics card (the 3D view may be showing something else).
// pos: 9 numbers a triangle. Returns RGBA bytes, w × h.
export function drawThumb(pos, w = 96, h = 72) {
  const px = new Uint8ClampedArray(w * h * 4), depth = new Float32Array(w * h).fill(-Infinity), unit = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
  const dir = unit([1, -1.2, 0.9]), right = unit([-dir[1], dir[0], 0]), up = [dir[1] * right[2] - dir[2] * right[1], dir[2] * right[0] - dir[0] * right[2], dir[0] * right[1] - dir[1] * right[0]], sun = unit([0.5, -0.8, 1.6]);
  const n = pos.length / 3, X = new Float32Array(n), Y = new Float32Array(n), Z = new Float32Array(n); let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) { const a = pos[i * 3], b = pos[i * 3 + 1], c = pos[i * 3 + 2]; X[i] = a * right[0] + b * right[1]; Y[i] = a * up[0] + b * up[1] + c * up[2]; Z[i] = a * dir[0] + b * dir[1] + c * dir[2]; if (X[i] < x0) x0 = X[i]; if (X[i] > x1) x1 = X[i]; if (Y[i] < y0) y0 = Y[i]; if (Y[i] > y1) y1 = Y[i]; }
  const s = Math.min((w - 8) / (x1 - x0 || 1), (h - 8) / (y1 - y0 || 1)), ox = w / 2 - (x0 + x1) / 2 * s, oy = h / 2 + (y0 + y1) / 2 * s;
  for (let t = 0; t + 2 < n; t += 3) {
    const [ax, bx, cx] = [0, 1, 2].map(k => X[t + k] * s + ox), [ay, by, cy] = [0, 1, 2].map(k => oy - Y[t + k] * s), area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const o = t * 3, e = [0, 1, 2].map(k => pos[o + 3 + k] - pos[o + k]), f = [0, 1, 2].map(k => pos[o + 6 + k] - pos[o + k]), nn = unit([e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]]);
    const lit = 0.35 + 0.65 * Math.abs(nn[0] * sun[0] + nn[1] * sun[1] + nn[2] * sun[2]);
    for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= Math.min(h - 1, Math.ceil(Math.max(ay, by, cy))); y++) for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx))); x++) {
      const u = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area, v = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area, q = 1 - u - v;
      if (u < -0.001 || v < -0.001 || q < -0.001) continue;
      const z = u * Z[t] + v * Z[t + 1] + q * Z[t + 2], i = y * w + x; if (z <= depth[i]) continue;
      depth[i] = z; px[i * 4] = 168 * lit; px[i * 4 + 1] = 186 * lit; px[i * 4 + 2] = 204 * lit; px[i * 4 + 3] = 255;
    }
  }
  return px;
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };

export class ProjectPanel {
  // host: the panel; projects: the saved index; icon(name, size): svg; menu(anchor, items); on: what the app does (open, create, rename, …)
  constructor({ host, projects, icon, menu, item, on, thumbOf, partOf }) {
    Object.assign(this, { host, projects, icon, menu, item, on, thumbOf, partOf, find: '', sort: localStorage.getItem('datum.projectSort') === 'name' ? 'name' : 'recent', thumbs: new Map() });
    const head = el('div', 'panel-head'), btn = (ic, title, fn) => { const b = el('button', 'ghost'); b.innerHTML = icon(ic, 16); b.title = title; b.setAttribute('aria-label', title); b.onclick = fn; return b; };
    head.append(el('span', 'pp-title', 'Projects'), btn('plus', 'New project', () => on.create()), btn('folder', 'New folder', () => this.addFolder()), btn('upload', 'Open a project file', () => on.openFile()), btn('close', 'Hide projects', () => on.hide()));
    const tools = el('div', 'pp-tools'); this.input = el('input'); this.input.type = 'search'; this.input.placeholder = 'Search projects'; this.input.setAttribute('aria-label', 'Search projects'); this.input.oninput = () => { this.find = this.input.value; this.draw(); };
    const order = el('select'); order.setAttribute('aria-label', 'Sort projects'); order.innerHTML = '<option value="recent">Recent</option><option value="name">Name</option>'; order.value = this.sort; order.onchange = () => { this.sort = order.value; localStorage.setItem('datum.projectSort', this.sort); this.draw(); };
    tools.append(this.input, order); this.body = el('div', 'pp-list'); host.append(head, tools, this.body);
  }
  addFolder() { const id = this.on.id(); this.projects.folders.push({ id, name: 'New folder' }); this.input.value = this.find = ''; this.on.save(); this.draw(); this.rename(id); }
  picture(id) { // loaded once, then kept
    const box = el('span', 'pp-thumb'); const set = url => { if (url) { const i = el('img'); i.src = url; i.alt = ''; box.replaceChildren(i); } else box.innerHTML = this.icon('cube', 22); };
    if (this.thumbs.has(id)) set(this.thumbs.get(id)); else { set(null); this.thumbOf(id).then(u => { this.thumbs.set(id, u || null); set(u); }).catch(() => {}); }
    return box;
  }
  draw() {
    if (this.host.classList.contains('hidden') || this.editing) return;
    const { projects: P, on } = this, at = this.body.scrollTop, rows = [];
    const row = p => {
      const r = el('div', `pp-item${p.id === P.active ? ' on' : ''}${isOpen(p) ? ' open' : ''}`); r.dataset.id = p.id; r.draggable = true;
      const main = el('button', 'pp-main'), info = el('span', 'pp-info'), name = el('b', 'pp-name', p.name), sub = [ago(p.at), this.partOf(p.id)].filter(Boolean).join(' · ');
      info.append(name, el('small', '', sub || 'Empty')); main.append(this.picture(p.id), info); main.title = p.name; main.onclick = () => on.open(p.id);
      const more = el('button', 'ghost pp-more', '⋯'); more.title = 'More'; more.setAttribute('aria-label', `More for ${p.name}`);
      const menu = anchor => this.menu(anchor, [this.item('folder', 'Open', () => on.open(p.id)), this.item('edit', 'Rename', () => this.rename(p.id)), this.item('copy', 'Duplicate', () => on.duplicate(p.id)),
        ...P.folders.filter(f => f.id !== p.folder).map(f => this.item('folder', `Move to ${f.name}`, () => this.move(p.id, f.id))), ...(p.folder ? [this.item('up', 'Take out of the folder', () => this.move(p.id, null))] : []),
        this.item('save', 'Save as a file', () => on.saveFile(p.id)), ...(isOpen(p) ? [this.item('close', 'Close tab', () => on.close(p.id))] : []), this.item('trash', 'Delete', () => on.remove(p.id))]);
      more.onclick = e => { e.stopPropagation(); menu(more); }; r.oncontextmenu = e => { e.preventDefault(); menu(more); };
      r.ondragstart = e => { e.dataTransfer.setData('text/datum-project', p.id); e.dataTransfer.effectAllowed = 'move'; };
      r.append(main, more); return r;
    };
    const target = (box, folder) => { // projects can be dragged into and out of folders
      const mine = e => [...e.dataTransfer.types].includes('text/datum-project');
      box.ondragover = e => { if (mine(e)) { e.preventDefault(); e.stopPropagation(); box.classList.add('over'); } }; box.ondragleave = e => { if (!box.contains(e.relatedTarget)) box.classList.remove('over'); };
      box.ondrop = e => { if (!mine(e)) return; e.preventDefault(); e.stopPropagation(); box.classList.remove('over'); this.move(e.dataTransfer.getData('text/datum-project'), folder); };
    };
    const groups = arrange(P, { find: this.find, sort: this.sort });
    for (const { folder, items } of groups) {
      const box = el('div', 'pp-group'); target(box, folder?.id ?? null);
      if (folder) {
        const shut = folder.shut && !this.find, h = el('div', `pp-folder${shut ? ' shut' : ''}`); h.dataset.id = folder.id;
        const main = el('button', 'pp-main'); main.setAttribute('aria-expanded', String(!shut)); main.innerHTML = `<span class="chev">▾</span>${this.icon('folder', 16)}`; main.append(el('b', 'pp-name', folder.name), el('small', '', String(items.length)));
        main.onclick = () => { folder.shut ? delete folder.shut : folder.shut = true; on.save(); this.draw(); };
        const more = el('button', 'ghost pp-more', '⋯'); more.title = 'More'; more.setAttribute('aria-label', `More for folder ${folder.name}`);
        more.onclick = e => { e.stopPropagation(); this.menu(more, [this.item('plus', 'New project here', () => on.create(folder.id)), this.item('edit', 'Rename', () => this.rename(folder.id)), this.item('trash', 'Remove folder', () => { for (const p of P.list) if (p.folder === folder.id) delete p.folder; P.folders.splice(P.folders.indexOf(folder), 1); on.save(); this.draw(); }, 'Its projects are kept')]); };
        h.oncontextmenu = e => { e.preventDefault(); more.click(); }; h.append(main, more); box.append(h);
        if (!shut) { if (items.length) box.append(...items.map(row)); else box.append(el('p', 'pp-none', 'Drag projects here')); }
      } else box.append(...items.map(row));
      rows.push(box);
    }
    if (this.find && !groups.some(g => g.items.length)) rows.push(el('p', 'pp-none', 'No project with that name'));
    this.body.replaceChildren(...rows); this.body.scrollTop = at;
  }
  move(id, folder) { const p = this.projects.list.find(x => x.id === id); if (!p) return; if (folder) p.folder = folder; else delete p.folder; this.on.save(); this.draw(); }
  rename(id) {
    const thing = this.projects.list.find(x => x.id === id) || this.projects.folders.find(x => x.id === id), name = this.body.querySelector(`[data-id="${CSS.escape(id)}"] .pp-name`); if (!thing || !name) return;
    const i = el('input', 'pp-edit'); i.value = thing.name; i.maxLength = 60; let done = false;
    const end = keep => { if (done) return; done = true; this.editing = false; if (keep && i.value.trim()) { thing.name = i.value.trim(); this.on.save(); this.on.renamed(); } this.draw(); };
    this.editing = true; const main = name.closest('.pp-main'), open = main.onclick; main.onclick = e => e.preventDefault(); void open; name.replaceWith(i); i.focus(); i.select();
    i.onclick = e => e.stopPropagation(); i.onblur = () => end(true); i.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); }; i.onkeyup = e => { if (e.key === ' ') e.preventDefault(); };
  }
}
