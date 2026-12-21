// Splitting a job into several G-code files: which operations go in which file, what the files are called, and a run
// sheet to go with them. No DOM, so Node can test it.

// Safe on every controller, SD card and file system: plain letters, digits, dots and dashes.
export const slug = (s, max = 32) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[Øø]/g, 'D').replace(/°/g, 'deg').replace(/×/g, 'x')
  .replace(/[^A-Za-z0-9.]+/g, '-').slice(0, max).replace(/^[-.]+|[-.]+$/g, '');

// 6mm-flat, 6mm-bull-R1, 90deg-vbit, M5x0.8-tap, 5mm-drill (0.25in-flat for inch programs)
export function toolSlug(tool, units = 'mm') {
  const n = v => String(+Number(v).toFixed(3)), size = units === 'inch' ? `${+(tool.diameter / 25.4).toFixed(4)}in` : `${n(tool.diameter)}mm`;
  if (tool.type === 'tap') return `M${n(tool.diameter)}${tool.pitch ? 'x' + n(tool.pitch) : ''}-tap`;
  if (['vbit', 'chamfer', 'spot'].includes(tool.type)) return `${n(tool.angle || 90)}deg-${tool.type}`;
  if (tool.type === 'bull') return `${size}-bull-R${n(tool.cornerRadius || 0)}`;
  return `${size}-${tool.type === 'thread' ? 'threadmill' : slug(tool.type)}`;
}

// Group entries [{ op, tool }] into files: a new one whenever `split(previous, next)` says so. Program steps without a
// tool (pause, message, own G-code) stay with the operation before them; ones at the very start go with the first.
export function groupEntries(entries, split) {
  const groups = []; let first = [];
  for (const e of entries) {
    const g = groups.at(-1);
    if (!e.tool) { (g ? g.list : first).push(e); continue; }
    if (g && !split(g.main, e)) g.list.push(e);
    else { groups.push({ main: e, tool: e.tool, list: [...first, e] }); first = []; }
  }
  return groups;
}
export const perTool = entries => groupEntries(entries, (a, b) => a.tool.number !== b.tool.number);
export const perOperation = entries => groupEntries(entries, () => true);

// <job>[_S1-<setup>]_<run order>_<operation>_T<tool>_<cutter>.<ext>, so sorting by name is the order to run them.
// setups: [{ name, entries, … }]; returns [{ name, title, setup, group }] in run order.
export function operationFiles(setups, { job, ext, units }) {
  const all = setups.flatMap((setup, s) => perOperation(setup.entries).map(group => ({ setup, s, group })));
  const width = Math.max(2, String(all.length).length), base = slug(job, 40) || 'program';
  return all.map(({ setup, s, group }, i) => {
    const nr = String(i + 1).padStart(width, '0'), op = slug(group.main.op.name) || slug(group.main.op.type) || 'operation';
    const side = setups.length > 1 ? `_S${s + 1}${slug(setup.name, 20) ? '-' + slug(setup.name, 20) : ''}` : '';
    return { name: `${base}${side}_${nr}_${op}_T${group.tool.number}_${toolSlug(group.tool, units)}.${ext}`, title: `${job} ${i + 1}/${all.length} ${group.main.op.name}`, setup, group };
  });
}

// The run sheet: what to run, in order, and what to do before each file.
export function runSheet(files, { job, fmtTime, note }) {
  const secs = f => f.group.list.reduce((a, e) => a + (e.op.stats?.seconds || 0), 0);
  const lines = [`${job}: run order`, `${files.length} files, about ${fmtTime(files.reduce((a, f) => a + secs(f), 0))} of cutting`, '', 'Run the files in this order. Later files expect the material earlier ones removed to be gone.', ''];
  let tool = null, setup = null;
  files.forEach((f, i) => {
    if (f.setup !== setup && files.some(x => x.setup !== f.setup)) lines.push(`== ${f.setup.name} (${f.setup.workOffset || 'G54'}) ==`, setup ? 'Turn the part or change the setup, then set X, Y and Z zero for it.' : 'Set X, Y and Z zero for this setup.', '');
    const change = tool !== f.group.tool.number || f.setup !== setup;
    lines.push(`${String(i + 1).padStart(2)}. ${f.name}`, `    ${change ? `Load T${f.group.tool.number} ${f.group.tool.name || toolSlug(f.group.tool)}${i && f.setup === setup ? note : ''}` : `Same tool (T${f.group.tool.number})`}   about ${fmtTime(secs(f))}`, '');
    tool = f.group.tool.number; setup = f.setup;
  });
  return lines.join('\r\n');
}
