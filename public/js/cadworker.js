// Reads a STEP machine off the main thread, so the window stays responsive (a big assembly takes half a minute).
// A classic worker: the STEP reader is an older-style script.
/* global importScripts, occtimportjs */
importScripts('/vendor/occt/occt-import-js.js');
self.onmessage = async e => {
  try {
    const { buf, file } = e.data;
    const [lib, M] = await Promise.all([occtimportjs({ locateFile: f => '/vendor/occt/' + f }), import('/js/machinecad.js')]);
    // a machine is scenery: a little coarser than a part keeps the display quick
    const r = lib.ReadStepFile(new Uint8Array(buf), { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.002, angularDeflection: 0.4 });
    if (!r.success) throw new Error('This STEP file could not be read');
    const data = M.machineFromStep(r, new TextDecoder('latin1').decode(buf), file);
    self.postMessage({ data }, data.meshes.flatMap(m => [m.pos.buffer, m.idx.buffer, ...(m.nor ? [m.nor.buffer] : [])]));
  } catch (err) { self.postMessage({ error: err.message || String(err) }); }
};
