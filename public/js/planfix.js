// Plan check: after the AI plans a job, the job is simulated. If the simulation finds problems, they go back to the AI
// for a fix, and the fixed job is simulated again. A fix is only kept if it is measurably better, so the loop can
// never make a job worse. No DOM or app state here, so Node can test it.

export const MAX_FIXES = 2;
// Smaller patches of leftover than this are not worth an AI request (grid noise, corners a round tool can't reach).
export const MIN_SPOT = { depth: 0.15, volume: 3 };

// The job in numbers. report: what the simulation returned; failed: operations without a toolpath; travel: strings from
// travelCheck such as "Z- by 4.0".
export function scoreOf(report, { failed = 0, travel = [], ignoreLeftover = false } = {}) {
  let depth = 0;
  for (const [, g] of report.gouges) depth = Math.max(depth, g.depth);
  return {
    hard: {
      failed, clamps: report.clamps.length, holders: report.holder.length, shanks: report.shank.length, gouges: report.gouges.size,
      travel: travel.reduce((sum, t) => sum + (Number(/by ([\d.]+)/.exec(t)?.[1]) || 1), 0),
    },
    depth, leftover: ignoreLeftover ? 0 : report.spots?.volume || 0,
  };
}

// Is job a better than job b? Nothing dangerous may get worse, in any category: a fix that swaps a gouge for a clamp hit
// is not a fix. After that: fewer conflicts, then shallower gouges, then clearly less leftover stock.
export function improves(a, b) {
  const keys = Object.keys(b.hard), slack = k => k === 'travel' ? 0.05 : 0;
  if (keys.some(k => a.hard[k] > b.hard[k] + slack(k)) || a.depth > b.depth + 0.05) return false;
  if (keys.some(k => a.hard[k] < b.hard[k] - slack(k))) return true;
  if (a.depth < b.depth * 0.9) return true;
  return a.leftover < b.leftover * 0.9;
}

// Leftover stock as plain sentences with positions, biggest first.
export function leftoverIssues(spots) {
  const f = (v, d = 1) => v.toFixed(d);
  return (spots?.list || []).filter(s => s.max >= MIN_SPOT.depth && s.volume >= MIN_SPOT.volume).map(s => ({
    kind: 'leftover',
    text: `Material left on ${s.wall ? 'a wall' : 'the part surface'}, up to ${f(s.max, 2)} mm ${s.wall ? 'thick' : 'high'}, between X${f(s.x[0])}–${f(s.x[1])} and Y${f(s.y[0])}–${f(s.y[1])}, where the part surface is at Z${f(s.z[0])}${s.z[1] - s.z[0] > 0.1 ? `–${f(s.z[1])}` : ''}. About ${Math.round(s.volume)} mm³.`,
  }));
}

// Only edits this loop may make: change the plan's own operations, add cutting operations and, only if
// the user allowed new cutters, add a tool for them.
// Deleting is left out on purpose: dropping an operation would "fix" its conflicts by not machining the part.
export function allowedActions(actions, editable, { maxAdds = 6, newTools = false } = {}) {
  let adds = 0;
  return (Array.isArray(actions) ? actions : []).filter(a => {
    if (a?.action === 'update') return editable.has(a.id);
    if (a?.action === 'add') return !!a.op?.type && ++adds <= maxAdds;
    return newTools && a?.action === 'addTool' && !!a.tool;
  });
}

// The loop itself.
//   simulate()               -> { data, score, issues, seconds } for the job as it is now
//   propose(best, history)   -> applies an AI fix to a copy of best; { changed, reply, done }
//   keep(job)                -> puts that job back in the app
//   stopped()                -> the user pressed Stop, or the project changed
// Returns { first, best, rounds: [{ kept, reply, done, error }], stopped, error }. The best job is always the one in place at the end.
export async function checkPlan({ simulate, propose, keep, stopped = () => false, max = MAX_FIXES, status = () => {} }) {
  const out = { first: null, best: null, rounds: [], stopped: false, error: null };
  try {
    out.first = out.best = await simulate();
  } catch (e) {
    if (stopped() || e.cancelled) out.stopped = true; else out.error = e.message;
    return out;
  }
  for (let n = 1; n <= max && out.best.issues.length && !stopped(); n++) {
    const round = { kept: false, reply: '', done: [], error: null };
    try {
      const p = await propose(out.best, out.rounds, n);
      if (stopped()) break;
      Object.assign(round, { reply: p.reply || '', done: p.done || [] });
      if (!p.changed) { out.rounds.push(round); break; } // the AI says the rest is fine or can't be fixed: don't ask again
      const next = await simulate();
      if (stopped()) break;
      round.issues = next.issues;
      if (improves(next.score, out.best.score)) { round.kept = true; out.best = next; }
      out.rounds.push(round);
      status(round.kept ? 'kept' : 'rejected', next, n);
    } catch (e) {
      if (stopped() || e.cancelled) break;
      round.error = e.message; out.rounds.push(round);
      status('error', null, n, e.message);
      break; // no AI answer (offline, usage limit): keep what we have
    }
  }
  out.stopped = stopped();
  keep(out.best);
  return out;
}
