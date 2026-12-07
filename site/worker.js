/* Background worker: loads the network and route library, answers queries, reports progress. */
importScripts('engine.js?v=7');
let E = null, LIB = [];

async function fetchJSON(url, stage, share, base) {
  const res = await fetch(url);
  const total = +res.headers.get('Content-Length') || 0;
  if (!res.body || !total) { const j = await res.json(); postMessage({ type: 'progress', stage, frac: base + share }); return j; }
  const reader = res.body.getReader(); const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    chunks.push(value); got += value.length;
    postMessage({ type: 'progress', stage, frac: base + share * Math.min(1, got / total) });
  }
  const buf = new Uint8Array(got); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
  return JSON.parse(new TextDecoder().decode(buf));
}

async function init() {
  const t0 = Date.now();
  const G = await fetchJSON('data/graph.json?v=5', 'Loading the street map', 0.8, 0);
  E = RiponEngine.Engine(G);
  const L = await fetchJSON('data/library.json?v=7', 'Loading ready-made runs', 0.2, 0.8);
  const dec = d => { const n = [d[0]]; for (let i = 1; i < d.length; i++) n.push(n[i - 1] + d[i]); return n; };
  // each ready-made run carries its permanent number in the run index (data/catalogue.json)
  LIB = L.routes.map((d, i) => ({ hs: E.fromNodes(dec(d)), no: (L.nos || [])[i] || 0 })).filter(r => r.hs).map(r => Object.assign(r, { set: E.edgeSet(r.hs) }));
  // hand-planned routes (the run club's, and the trail loops) go first, with their names
  try {
    const C = await (await fetch('data/curated.json?v=6')).json();
    C.forEach(c => { const hs = E.fromNodes(dec(c.d)); if (hs) LIB.unshift({ hs, set: E.edgeSet(hs), name: c.name, no: c.no || 0 }); });
  } catch (e) {}
  let s = 90, n = -90, we = 180, ea = -180;
  for (let i = 0; i < E.N; i++) { if (E.lat[i] < s) s = E.lat[i]; if (E.lat[i] > n) n = E.lat[i]; if (E.lon[i] < we) we = E.lon[i]; if (E.lon[i] > ea) ea = E.lon[i]; }
  postMessage({ type: 'ready', ms: Date.now() - t0, routes: LIB.length, start: [E.lat[0], E.lon[0]], bounds: [[s, we], [n, ea]] });
}

function pack(r, P) {
  const st = r.st, c = E.coords(r.hs);
  const cross = st.cross.filter(x => x.kind !== 'mouth').map(x => ({ kind: x.kind, road: x.road, at: x.at, ends: x.ends, ll: [E.lat[x.n], E.lon[x.n]] }));
  const stiles = []; for (let i = 0; i + 1 < c.length; i++) { const n = E.hFrom(r.hs[i]); if (i > 0 && E.barrier[n] === 1) stiles.push([E.lat[n], E.lon[n]]); }
  return {
    coords: c, cum: st.cum, len: st.len, lit: st.lit, tagged: st.tagged, unknown: st.unknown, unlit: st.unlit, off: st.off, green: st.green,
    country: st.country, paved: st.paved, fastLane: st.fastLane, main: st.main, rep: st.rep, stiles: st.stiles, gates: st.gates,
    nLights: st.nLights, nZebra: st.nZebra, nMarked: st.nMarked, nUnc: st.nUnc, nFast: st.nFast, bearing: st.bearing, far: st.far,
    walks: Object.entries(st.walks).filter(([, v]) => v > 300).sort((a, b) => b[1] - a[1]).map(([k]) => k),
    cross, stileLL: stiles, dirs: E.directions(r.hs, st), source: r.source, name: r.name || '',
    no: r.no || numberOf(r.set || E.edgeSet(r.hs)), code: E.toCode(r.hs)
  };
}

// Each set of filters keeps its own list for the session. The first 8 runs come back straight away;
// after that the worker keeps looking in the background and adds every different run it finds to
// the end of the list, until it stops finding new ones. Nothing in the list is ever repeated.
const sessions = new Map();
let nextId = 1, cur = null, fillTimer = 0;
const DIFF = 0.6;      // two runs are "the same" if 60% or more of the shorter one is shared with the other
const MAX_RUNS = 60;   // enough choice for anyone; later finds score worse anyway
const GIVE_UP = 4;     // background tries in a row that find nothing new
function share(a, b) { let i = 0; for (const x of b) if (a.has(x)) i++; return i / Math.min(a.size, b.size); }
// best-scoring runs first, skipping any too like one already in the list or already picked
// With a range of distances, a loop that's more than 10% longer or shorter counts as different even if it shares the
// same streets: it's another distance to choose from.
function pickDifferent(cands, P, have) {
  const out = [], rng = P.o.kmMax > P.o.km;
  const differs = (a, b) => share(a.set, b.set) < DIFF || (rng && Math.abs(a.st.len - b.st.len) > 0.1 * Math.min(a.st.len, b.st.len));
  for (const r of E.rank(cands, P)) if (have.every(h => differs(h, r)) && out.every(o => differs(o, r))) out.push(r);
  return out;
}

function query(q) {
  const t0 = Date.now();
  clearTimeout(fillTimer);
  const P = E.profile(q.opts);
  let start = 0;
  if (q.start && q.start !== 'lc') {
    start = E.snap(q.start[0], q.start[1], P, 600);
    if (start < 0) {
      cur = null;
      const d = RiponEngine.hav(q.start[0], q.start[1], E.lat[0], E.lon[0]);
      return postMessage({ type: 'result', id: q.id, error: d > 8500 ? 'That start is outside the area this site covers (about 9 km around Ripon). Tap somewhere closer in.' : 'No street or path you can use with these filters within 600 m of that point. Tap nearer a road or path.' });
    }
  }
  const key = JSON.stringify([q.opts, start]);
  let ses = sessions.get(key);
  if (!ses) {
    // ready-made runs that fit (leisure centre start only)
    const lib = [];
    if (start === 0) {
      for (const r of LIB) {
        const st = E.evaluate(r.hs, P);
        if (E.fits(r.hs, st, P, P.o.km)) lib.push({ hs: r.hs, set: r.set, st, source: r.name ? 'curated' : 'library', name: r.name, no: r.no, ok: true });
      }
    }
    postMessage({ type: 'progress', stage: 'Checking ready-made runs', frac: 1, eta: 0 });
    let found = lib, tried = 0;
    if (lib.length < 4) {
      const gen = plan(q.opts, start, 0, true); tried = 1;
      found = found.concat(gen.filter(r => r.ok));
      if (!found.length) found = gen.slice(0, 5); // nothing meets every filter: the closest few
    }
    const ranked = pickDifferent(found, P, []);
    const list = ranked.slice(0, 8);
    list.forEach(r => { r.id = nextId++; });
    ses = { sid: nextId++, opts: q.opts, start, P, list, spare: ranked.slice(8), round: tried, dry: 0, closest: list.length > 0 && !list.some(r => r.ok) };
    ses.done = ses.closest || !list.length;
    sessions.set(key, ses);
  }
  cur = ses;
  postMessage({ type: 'result', id: q.id, ms: Date.now() - t0, sid: ses.sid, routes: ses.list.map(r => packed(r, ses.P)), done: ses.done });
  if (!ses.done) fillTimer = setTimeout(fill, 30);
}

// One background step, then yield so a new search is never kept waiting for long.
function fill() {
  const ses = cur;
  if (!ses || ses.done) return;
  const have = ses.list;
  let add;
  if (ses.spare) { add = pickDifferent(ses.spare, ses.P, have); ses.spare = null; }
  else {
    ses.round++;
    // each round turns the loop shapes to new compass bearings
    const gen = plan(ses.opts, ses.start, (ses.round * 37 + Math.random() * 20) % 60, false, ses.round).filter(r => r.ok);
    add = pickDifferent(gen, ses.P, have);
    ses.dry = add.length ? 0 : ses.dry + 1;
  }
  add = add.slice(0, MAX_RUNS - ses.list.length);
  add.forEach(r => { r.id = nextId++; });
  ses.list = ses.list.concat(add);
  ses.done = ses.dry >= (ses.opts.kmMax > ses.opts.km ? SPREAD.length : GIVE_UP) || ses.list.length >= MAX_RUNS;   // a range gets a full sweep of its distances
  if (add.length || ses.done) postMessage({ type: 'more', sid: ses.sid, routes: add.map(r => packed(r, ses.P)), done: ses.done, total: ses.list.length });
  if (!ses.done && cur === ses) fillTimer = setTimeout(fill, 30);
}

// target distance for a round of planning: the distance picked, or, for a range, a different point in it each round
const SPREAD = [0.5, 0, 1, 0.25, 0.75, 0.125, 0.875, 0.375, 0.625];
function target(opts, round) {
  const g = Object.assign({}, opts);
  if (opts.kmMax > opts.km) { g.km = Math.round((opts.km + (opts.kmMax - opts.km) * SPREAD[round % SPREAD.length]) * 4) / 4; delete g.kmMax; }
  return g;
}

function plan(opts, start, off, loud, round) {
  const P = E.profile(opts);
  const gen = E.generate(target(opts, round || 0), start, loud ? (done, total, ms) => {
    postMessage({ type: 'progress', stage: 'Planning new runs', frac: done / total, eta: done ? ms / done * (total - done) : null });
  } : () => {}, 15000, off);
  gen.forEach(r => { r.source = 'new'; r.ok = E.fits(r.hs, r.st, P, P.o.km); r.set = r.set || E.edgeSet(r.hs); });
  return gen;
}

function packed(r, P) {
  if (!r.packed) r.packed = Object.assign(pack(r, P), { id: r.id, ok: r.ok !== false, misses: r.ok === false ? E.misses(r.hs, r.st, P, P.o.km) : [] });
  return r.packed;
}

// a run planned on the spot that's the same as one in the index gets that run's number
function numberOf(set) {
  for (const r of LIB) if (r.no && E.overlap(r.set, set) >= 0.97) return r.no;
  return 0;
}

// open one run by its index number or its code (from a saved link), on today's map
let CAT = null;
async function open(m) {
  let hs = null, no = +m.no || 0, name = '', exact = true, retired = '';
  if (no) {
    const r = LIB.find(x => x.no === no);
    if (r) { hs = r.hs; name = r.name || ''; }
    else {
      if (!CAT) CAT = await (await fetch('data/catalogue.json?v=3')).json();
      const c = CAT.runs.find(x => x.no === no);
      if (!c) return postMessage({ type: 'result', id: m.id, error: `There's no run No. ${no} in the index yet.` });
      retired = c.retired || ''; name = c.name || '';
      // a retired run is still shown, as it was, with the stretches now ruled out, but can't be followed
      if (retired && c.shape) return postMessage({ type: 'result', id: m.id, retired: {
        no, name, km: c.km, dir: c.dir, on: c.retiredOn, reason: retired, why: c.why || [], bad: c.bad || [], shape: E.decPoly(c.shape) } });
      const d = !retired && E.fromCode(c.code);
      if (d) { hs = d.hs; exact = d.exact; }
    }
    if (!hs) return postMessage({ type: 'result', id: m.id, error: `Run No. ${no} ${retired || 'no longer fits the map'}, so it has been retired.` });
  } else {
    const d = E.fromCode(m.code);
    if (!d) return postMessage({ type: 'result', id: m.id, error: "That run link doesn't fit today's map. A road or path it used may now be ruled out." });
    hs = d.hs; exact = d.exact;
  }
  const len = E.evaluate(hs, E.profile(m.opts)).len;
  const P = E.profile(Object.assign({}, m.opts, { km: len / 1000, kmMax: 0 }));
  const st = E.evaluate(hs, P);
  const r = { hs, st, set: E.edgeSet(hs), source: 'saved', name, no, ok: true };
  cur = null; clearTimeout(fillTimer);
  postMessage({ type: 'result', id: m.id, sid: -1, opened: true, changed: !exact, done: true,
    routes: [Object.assign(pack(r, P), { id: 'open' + (no || m.code.slice(0, 12)), ok: true, misses: [] })] });
}

onmessage = ev => {
  const m = ev.data;
  if (m.type === 'init') init().catch(e => postMessage({ type: 'error', error: String(e) }));
  if (m.type === 'query') { try { query(m); } catch (e) { postMessage({ type: 'result', id: m.id, error: String(e && e.stack || e) }); } }
  if (m.type === 'open') open(m).catch(e => postMessage({ type: 'result', id: m.id, error: String(e && e.stack || e) }));
};
