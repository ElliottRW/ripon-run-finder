// Pre-generate a varied library of loops from the leisure centre: site/data/library.json
const { Engine } = require('../site/engine.js');
const G = require('../site/data/graph.json');
const fs = require('fs');
const E = Engine(G);
const PROFILES = [
  { night: true, cross: 'min' }, { night: true, cross: 'med' }, { night: true, cross: 'any' },
  { surface: 'road', cross: 'min' }, { surface: 'mixed', cross: 'med' }, { surface: 'mixed', cross: 'min', quiet: true },
  { surface: 'trail', cross: 'any' }, { surface: 'trail', cross: 'med', stiles: 'avoid' },
];
const KMS = []; for (let k = 2; k <= 15; k += 0.5) KMS.push(k);
const lib = []; const t0 = Date.now(); let runs = 0;
for (const km of KMS) for (const p of PROFILES) {
  const o = Object.assign({ km }, p);
  const res = E.generate(o, 0, null);
  // best route in each compass octant first, so the west doesn't crowd out everything else
  const byOct = new Map();
  for (const r of res) { const oc = Math.round(r.st.bearing / 45) % 8; if (!byOct.has(oc)) byOct.set(oc, r); }
  const pick = [...byOct.values()].sort((a, b) => a.st.score - b.st.score).slice(0, 6);
  for (const r of pick) {
    const set = r.set || E.edgeSet(r.hs);
    if (lib.some(x => E.overlap(x.set, set) > 0.85)) continue;
    lib.push({ set, nodes: E.toNodes(r.hs), km: +(r.st.len / 1000).toFixed(2), b: Math.round(r.st.bearing) });
  }
  runs++;
  if (runs % 20 === 0) console.log(`${runs}/${KMS.length * PROFILES.length} runs, ${lib.length} routes, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
// compact: delta-encoded node indices
const routes = lib.map(r => { const d = [r.nodes[0]]; for (let i = 1; i < r.nodes.length; i++) d.push(r.nodes[i] - r.nodes[i - 1]); return d; });
fs.writeFileSync(__dirname + '/../site/data/library.json', JSON.stringify({ v: 1, built: new Date().toISOString().slice(0, 10), start: 0, routes }));
const oct = {}; lib.forEach(r => { const k = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(r.b / 45) % 8]; oct[k] = (oct[k] || 0) + 1; });
console.log('done', lib.length, 'routes in', ((Date.now() - t0) / 1000).toFixed(0), 's; by direction', JSON.stringify(oct));
