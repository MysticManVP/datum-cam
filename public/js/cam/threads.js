// Standard internal threads: major diameter, pitch and tap-drill size (mm). Used to recognise which holes are
// meant to be threaded, and what thread to cut in them, from the hole size alone.
const inch = v => +(v * 25.4).toFixed(4);
export const THREADS = {
  'ISO metric coarse': [
    ['M2', 2, 0.4, 1.6], ['M2.5', 2.5, 0.45, 2.05], ['M3', 3, 0.5, 2.5], ['M4', 4, 0.7, 3.3], ['M5', 5, 0.8, 4.2],
    ['M6', 6, 1, 5], ['M8', 8, 1.25, 6.8], ['M10', 10, 1.5, 8.5], ['M12', 12, 1.75, 10.2], ['M14', 14, 2, 12],
    ['M16', 16, 2, 14], ['M20', 20, 2.5, 17.5], ['M24', 24, 3, 21],
  ],
  'ISO metric fine': [
    ['M8×1', 8, 1, 7], ['M10×1.25', 10, 1.25, 8.8], ['M10×1', 10, 1, 9], ['M12×1.5', 12, 1.5, 10.5], ['M12×1.25', 12, 1.25, 10.8],
    ['M14×1.5', 14, 1.5, 12.5], ['M16×1.5', 16, 1.5, 14.5], ['M20×1.5', 20, 1.5, 18.5], ['M24×2', 24, 2, 22],
  ],
  UNC: [
    ['#4-40', inch(0.112), inch(1 / 40), 2.35], ['#6-32', inch(0.138), inch(1 / 32), 2.85], ['#8-32', inch(0.164), inch(1 / 32), 3.45],
    ['#10-24', inch(0.19), inch(1 / 24), 3.8], ['1/4-20', inch(0.25), inch(1 / 20), 5.1], ['5/16-18', inch(5 / 16), inch(1 / 18), 6.53],
    ['3/8-16', inch(3 / 8), inch(1 / 16), 8], ['1/2-13', inch(0.5), inch(1 / 13), 10.75],
  ],
};
export const THREAD_STANDARDS = Object.keys(THREADS);

// How close a hole must be to a tap-drill size to count as one. Tight on purpose: holes are measured exactly from the
// model, and a plain 10 mm hole must not be taken for an M12 tap drill (10.2 mm).
const tolFor = () => 0.08;

// The standard thread whose tap drill matches this hole, or null. { name, major, pitch, drill }
export function threadForHole(diameter, standard = 'ISO metric coarse') {
  let best = null;
  for (const [name, major, pitch, drill] of THREADS[standard] || THREADS['ISO metric coarse']) {
    const off = Math.abs(diameter - drill);
    if (off <= tolFor(drill) && (!best || off < best.off)) best = { name, major, pitch, drill, off };
  }
  return best && { name: best.name, major: best.major, pitch: best.pitch, drill: best.drill };
}

// Does this hole fit a tap of major diameter D and pitch P (tap drill ≈ D − P for 60° threads)?
export const holeFitsTap = (diameter, D, P) => Math.abs(diameter - (D - P)) <= tolFor(D - P) + 0.05;
