// Add more ready-made runs to site/data/library.json WITHOUT dropping any that are already there:
// every existing route is kept (so run numbers and live "same as No. N" matching never regress), then new
// ones are planned at finer distances (every 0.25 km) with the loop shapes turned by several offsets, and any
// that fits its filters and shares less than 85% of its route with a run already held is added.
// Stops at TARGET routes. Run tools/catalogue.js afterwards to give the new runs permanent numbers.
//   node tools/extend_library.js [target=745]
const { Engine } = require('../site/engine.js');
const G = require('../site/data/graph.json');
const fs = require('fs');
const E = Engine(G);
const FILE = __dirname + '/../site/data/library.json';
const TARGET = +process.argv[2] || 745;
const PROFILES = [
  { night: true, cross: 'min' }, { night: true, cross: 'med' }, { night: true, cross: 'any' },
  { surface: 'road', cross: 'min' }, { surface: 'mixed', cross: 'med' }, { surface: 'mixed', cross: 'min', quiet: true },
  { surface: 'trail', cross: 'any' }, { surface: 'trail', cross: 'med', stiles: 'avoid' },
];
const OFFSETS = [20, 40, 10, 30, 50, 5, 25, 45, 15, 35, 55, 0];   // degrees to turn the loop shapes, one pass each
const dec = d => { const n = [d[0]]; for (let i = 1; i < d.length; i++) n.push(n[i - 1] + d[i]); return n; };
const old = JSON.parse(fs.readFileSync(FILE));
const lib = [];   // { set, nodes, km, b }
const oldNos = old.nos || [];
old.routes.forEach(d => {
  const nodes = dec(d), hs = E.fromNodes(nodes);
  if (!hs) { console.log('skipping a stored route that no longer builds'); return; }
  lib.push({ set: E.edgeSet(hs), nodes, km: 0, b: 0, kept: true });
});
console.log(`${lib.length} existing routes kept; target ${TARGET}`);
const t0 = Date.now(); let added = 0, gens = 0;
// One new run per distance step per pass, trying the profiles in a rotating order, so every distance and
// every kind of run (after dark, few crossings, trails ...) gets its share instead of the short ones crowding out the rest.
outer:
for (let pi = 0; pi < OFFSETS.length; pi++) {
  const off = OFFSETS[pi], before = lib.length;
  for (let k = 0, km = 2; km <= 15.001; k++, km += 0.25) {
    let got = false;
    for (let j = 0; j < PROFILES.length && !got; j++) {
      const p = PROFILES[(j + pi + k) % PROFILES.length];
      const o = Object.assign({ km }, p), P = E.profile(o);
      let res; try { res = E.generate(o, 0, null, 15000, off); } catch (e) { continue; }
      gens++;
      res.sort((a, b) => a.st.score - b.st.score);
      for (const r of res) {
        if (!E.fits(r.hs, r.st, P, km)) continue;
        const set = r.set || E.edgeSet(r.hs);
        if (lib.some(x => E.overlap(x.set, set) > 0.85)) continue;
        lib.push({ set, nodes: E.toNodes(r.hs), km: +(r.st.len / 1000).toFixed(2), b: Math.round(r.st.bearing) });
        added++; got = true;
        if (lib.length >= TARGET) break outer;
        break;
      }
    }
    if (k % 10 === 0) console.log(`pass ${pi} off ${off}, ${km.toFixed(2)} km: ${lib.length} routes (+${added}), ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  console.log(`pass ${pi} (off ${off}) added ${lib.length - before}: ${lib.length} routes`);
}
const routes = lib.map(r => { const d = [r.nodes[0]]; for (let i = 1; i < r.nodes.length; i++) d.push(r.nodes[i] - r.nodes[i - 1]); return d; });
// existing routes keep their position, so their numbers in nos still line up; catalogue.js refreshes nos
fs.writeFileSync(FILE, JSON.stringify({ v: old.v, built: new Date().toISOString().slice(0, 10), start: old.start, routes, nos: oldNos }));
console.log(`done: ${lib.length} routes (+${added}) in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
