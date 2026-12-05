// The run index: every ready-made and hand-checked run gets a permanent number (No. 1, No. 2, ...).
// Run this after build_library.js and curated.js. It only ever ADDS numbers: a run that is already in
// site/data/catalogue.json keeps its number, and runs that drop out of the library stay in the index.
//
// Each run is stored twice:
//  - code: its junction coordinates and length, so it can be rebuilt on any later version of the map data;
//  - shape: a simplified outline of the whole route, so it can still be drawn if it can't be rebuilt.
// When a road or path a run uses is ruled out (tools/ruled_out.json, written by export_graph.py) the run is
// retired: it's kept, with the stretches that are now ruled out and why, but nobody is guided along it.
const { Engine } = require('../site/engine.js');
const fs = require('fs');
const DATA = __dirname + '/../site/data/';
const G = require(DATA + 'graph.json');
const E = Engine(G);
const lib = require(DATA + 'library.json');
const cur = require(DATA + 'curated.json');
const RULED = fs.existsSync(__dirname + '/ruled_out.json') ? require('./ruled_out.json') : [];
const old = fs.existsSync(DATA + 'catalogue.json') ? JSON.parse(fs.readFileSync(DATA + 'catalogue.json')) : { runs: [] };
const dec = d => { const n = [d[0]]; for (let i = 1; i < d.length; i++) n.push(n[i - 1] + d[i]); return n; };
const DIR8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const SAME = 0.97;          // share of edges in common for two runs to count as the same run
const OFF_MAP = 20;         // metres from every usable way before a point of an outline counts as off the map
const today = new Date().toISOString().slice(0, 10);

// ---------- geometry helpers (metres, on a flat projection, fine at this scale)
const KX = Math.cos(54.13 * Math.PI / 180) * 111320, KY = 111320;
function segDist(p, a, b) {
  const ax = (a[1] - p[1]) * KX, ay = (a[0] - p[0]) * KY, bx = (b[1] - p[1]) * KX, by = (b[0] - p[0]) * KY;
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
function simplify(pts, tol) {   // Douglas-Peucker
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop(); let best = -1, bd = tol;
    for (let k = i + 1; k < j; k++) { const d = segDist(pts[k], pts[i], pts[j]); if (d > bd) { bd = d; best = k; } }
    if (best > 0) { keep[best] = 1; stack.push([i, best], [best, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}
function segGrid(segs) {   // spatial grid of line segments [a, b, payload]
  const g = new Map(), C = 0.002;
  for (const s of segs) {
    for (let y = Math.floor(Math.min(s[0][0], s[1][0]) / C); y <= Math.floor(Math.max(s[0][0], s[1][0]) / C); y++)
      for (let x = Math.floor(Math.min(s[0][1], s[1][1]) / C); x <= Math.floor(Math.max(s[0][1], s[1][1]) / C); x++) {
        const k = y + ',' + x; if (!g.has(k)) g.set(k, []); g.get(k).push(s);
      }
  }
  return p => { let best = Infinity, who = null; const y = Math.floor(p[0] / C), x = Math.floor(p[1] / C);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const s of g.get((y + dy) + ',' + (x + dx)) || []) { const d = segDist(p, s[0], s[1]); if (d < best) { best = d; who = s[2]; } }
    return [best, who]; };
}
const ll = n => [E.lat[n], E.lon[n]];
const graphEdges = []; for (let e = 0; e < G.edges.length / 3; e++) graphEdges.push([ll(G.edges[3 * e]), ll(G.edges[3 * e + 1]), null]);
const nearGraph = segGrid(graphEdges);
const ruledSegs = []; RULED.forEach(w => { for (let i = 0; i + 1 < w.ll.length; i++) ruledSegs.push([w.ll[i], w.ll[i + 1], w]); });
const nearRuled = segGrid(ruledSegs);

// stretches of an outline that are off today's map, and which ruled-out road each one is on. The outline is
// checked every 10 m, since a straight stretch of road has no points in the middle.
function offMap(shape) {
  const probe = [];   // [point, index of the outline segment it's on]
  for (let k = 0; k + 1 < shape.length; k++) {
    const a = shape[k], b = shape[k + 1], n = Math.max(1, Math.ceil(Math.hypot((b[1] - a[1]) * KX, (b[0] - a[0]) * KY) / 10));
    for (let q = 0; q < n; q++) probe.push([[a[0] + (b[0] - a[0]) * q / n, a[1] + (b[1] - a[1]) * q / n], k]);
  }
  if (shape.length) probe.push([shape[shape.length - 1], shape.length - 1]);
  const bad = [], why = [];
  let i = 0;
  while (i < probe.length) {
    if (nearGraph(probe[i][0])[0] <= OFF_MAP) { i++; continue; }
    let j = i; while (j + 1 < probe.length && nearGraph(probe[j + 1][0])[0] > OFF_MAP) j++;
    let road = null;
    for (let k = i; k <= j && !road; k++) { const [d, w] = nearRuled(probe[k][0]); if (d < 30) road = w; }
    const a = probe[i][1], b = Math.min(shape.length - 1, probe[j][1] + 1);   // outline points either side, to draw it
    if (bad.length && bad[bad.length - 1][1] >= a) bad[bad.length - 1][1] = b; else bad.push([a, b]);
    if (road && !why.some(x => x.road === road.road && x.why === road.why)) why.push({ road: road.road, why: road.why });
    i = j + 1;
  }
  return { bad, why };
}
const shapeOf = hs => E.encPoly(simplify(E.coords(hs), 4));

// ---------- what's in the index already, checked against today's map
const runs = old.runs.map(r => {
  const d = E.fromCode(r.code);
  const o = Object.assign({}, r, { hs: d ? d.hs : null, set: d ? E.edgeSet(d.hs) : null, inLib: false });
  const shape = r.shape ? E.decPoly(r.shape) : null;
  const off = shape ? offMap(shape) : { bad: [], why: [] };
  // retire it if it can't be rebuilt, or if part of it now runs along a road that's been ruled out
  if (!d || off.why.length) {
    o.hs = null; o.set = null;
    o.retired = off.why.length ? 'part of it is on ' + off.why.map(w => `${w.road} (${w.why})`).join(' and ') : 'a road or path it used is no longer on the map';
    o.retiredOn = r.retiredOn || today; o.bad = off.bad; o.why = off.why;
  } else { delete o.retired; delete o.retiredOn; delete o.bad; delete o.why; }
  return o;
});
let next = runs.reduce((m, r) => Math.max(m, r.no), 0) + 1;
function find(set) {
  let best = null, bo = SAME;
  for (const r of runs) if (r.set) { const o = E.overlap(r.set, set); if (o >= bo) { bo = o; best = r; } }
  return best;
}
function add(hs, name) {
  const set = E.edgeSet(hs);
  let r = find(set);
  if (!r) { r = { no: next++, added: today }; runs.push(r); }
  Object.assign(r, { hs, set, code: E.toCode(hs), inLib: true });
  if (name) r.name = name;
  return r.no;
}
// hand-checked routes first, then the library, so a fresh index starts No. 1 to 8 with them
cur.forEach(c => { const hs = E.fromNodes(dec(c.d)); c.no = hs ? add(hs, c.name) : undefined; });
const nos = lib.routes.map(d => { const hs = E.fromNodes(dec(d)); return hs ? add(hs) : 0; });

// ---------- a short summary of each run for the index page, worked out on today's map
const pDay = E.profile({ km: 5, surface: 'mixed', cross: 'any' });
for (const r of runs) {
  if (!r.hs) continue;   // retired: keep the summary it had
  r.shape = shapeOf(r.hs);
  const st = E.evaluate(r.hs, pDay), km = st.len / 1000;
  const pN = E.profile({ km, night: true, cross: 'any' });
  const named = {};
  for (const d of E.directions(r.hs, st)) { const nm = d.txt.replace(/^.* onto /, '').replace(/^Start on /, ''); if (!/^(footpath|track|lane|Leisure centre)$/.test(nm)) named[nm] = (named[nm] || 0) + d.len; }
  Object.entries(st.walks).forEach(([w, m]) => { if (m > 300) named[w] = (named[w] || 0) + m * 1.2; });
  Object.assign(r, {
    km: +km.toFixed(2), dir: DIR8[Math.round(st.bearing / 45) % 8], off: Math.round(100 * st.off / st.len),
    night: E.fits(r.hs, E.evaluate(r.hs, pN), pN, km), stiles: st.stiles,
    via: Object.entries(named).sort((a, b) => b[1] - a[1]).slice(0, 2).map(x => x[0]),
    x: { zeb: st.nZebra, sig: st.nLights, mark: st.nMarked, unc: st.nUnc, fast: st.nFast }
  });
}
runs.sort((a, b) => a.no - b.no);
const out = runs.map(r => { const o = Object.assign({}, r); delete o.hs; delete o.set; delete o.lanes; delete o.start; return o; });
fs.writeFileSync(DATA + 'catalogue.json', JSON.stringify({ v: 2, built: today, runs: out }));
lib.nos = nos; fs.writeFileSync(DATA + 'library.json', JSON.stringify(lib));
fs.writeFileSync(DATA + 'curated.json', JSON.stringify(cur));
const ret = runs.filter(r => r.retired), inLib = runs.filter(r => r.inLib).length;
console.log(`index: ${runs.length} runs (No. 1 to ${next - 1}); ${inLib} in today's library, ${runs.length - inLib - ret.length} older but still fine, ${ret.length} retired; ${(fs.statSync(DATA + 'catalogue.json').size / 1024).toFixed(0)} KB`);
ret.filter(r => r.retiredOn === today).forEach(r => console.log(`  retired today: No. ${r.no} (${r.km} km): ${r.retired}`));
