// "Resume from here": the rest of a job as a program of its own. No DOM, so Node can test it.

// job: what is still to run, in order, as [{ op, tool, moves, caps?, cycle? }]; the first one is cut into at move `i`,
// where the tool stands at `at` [x, y, z]. Returns the entries for postProcess. The tool goes over the restart point at
// the safe height, down to just above the stock, and from there at the plunge feed into the cut.
export function restartEntries(job, i, at, { safeZ, stockTop }) {
  const [e, ...later] = job, rest = e.moves.slice(i);
  const above = Math.min(Math.max(safeZ, at[2]), Math.max(at[2], stockTop) + 2);
  const lead = [0, at[0], at[1], Math.max(safeZ, at[2]), 0, at[0], at[1], above, 2, at[0], at[1], at[2]];
  const moves = new Float32Array(lead.length + rest.length);
  moves.set(lead); moves.set(rest, lead.length);
  const first = { ...e, moves };
  delete first.caps;
  const all = e.caps || (e.op.moves === e.moves ? e.op.caps : null); // keep the slowdowns with their moves
  if (all && all.length * 4 === e.moves.length) { first.caps = new Float32Array(3 + rest.length / 4); first.caps.set(all.slice(i / 4), 3); }
  // A tap is written as a cycle for each hole: only the holes that are not finished yet, or it would cut the thread twice.
  const cycle = e.cycle || e.op.cycle;
  if (e.op.type === 'tap' && cycle?.holes) {
    const open = h => { for (let k = 0; k < rest.length; k += 4) if (rest[k] !== 4 && rest[k] !== 0 && Math.hypot(rest[k + 1] - h.x, rest[k + 2] - h.y) < 0.01 && rest[k + 3] <= h.bottom + 0.01) return true; return false; };
    first.cycle = { ...cycle, holes: cycle.holes.filter(open) };
    if (!first.cycle.holes.length) return later;
  }
  return [first, ...later];
}
