/* Background worker: loads the network and route library, answers queries, reports progress. */
importScripts('engine.js');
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
  const G = await fetchJSON('data/graph.json?v=3', 'Loading the street map', 0.8, 0);
  E = RiponEngine.Engine(G);
  const L = await fetchJSON('data/library.json?v=3', 'Loading ready-made runs', 0.2, 0.8);
  const dec = d => { const n = [d[0]]; for (let i = 1; i < d.length; i++) n.push(n[i - 1] + d[i]); return n; };
  LIB = L.routes.map(dec).map(ns => E.fromNodes(ns)).filter(Boolean).map(hs => ({ hs, set: E.edgeSet(hs) }));
  // hand-planned routes (the run club's, and the trail loops) go first, with their names
  try {
    const C = await (await fetch('data/curated.json?v=3')).json();
    C.forEach(c => { const hs = E.fromNodes(dec(c.d)); if (hs) LIB.unshift({ hs, set: E.edgeSet(hs), name: c.name }); });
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
    nLights: st.nLights, nZebra: st.nZebra, nUnc: st.nUnc, nFast: st.nFast, bearing: st.bearing, far: st.far,
    walks: Object.entries(st.walks).filter(([, v]) => v > 300).sort((a, b) => b[1] - a[1]).map(([k]) => k),
    cross, stileLL: stiles, dirs: E.directions(r.hs, st), source: r.source, name: r.name || ''
  };
}

// Each set of filters keeps its own list for the session. "Find different runs" adds new runs to
// the end of that list and never repeats one that's already in it.
const sessions = new Map();
let nextId = 1, cur = null;
const DIFF = 0.6; // two runs are "the same" if 60% or more of the shorter one is shared with the other
function share(a, b) { let i = 0; for (const x of b) if (a.has(x)) i++; return i / Math.min(a.size, b.size); }
// best-scoring runs first, skipping any too like one already in the list or already picked
function pickDifferent(cands, P, have) {
  const out = [];
  for (const r of E.rank(cands, P)) if (have.every(s => share(s, r.set) < DIFF) && out.every(o => share(o.set, r.set) < DIFF)) out.push(r);
  return out;
}

function query(q) {
  const t0 = Date.now();
  const P = E.profile(q.opts);
  let start = 0;
  if (q.start && q.start !== 'lc') {
    start = E.snap(q.start[0], q.start[1], P, 600);
    if (start < 0) {
      const d = RiponEngine.hav(q.start[0], q.start[1], E.lat[0], E.lon[0]);
      return postMessage({ type: 'result', id: q.id, error: d > 8500 ? 'That start is outside the area this site covers (about 9 km around Ripon). Tap somewhere closer in.' : 'No street or path you can use with these filters within 600 m of that point. Tap nearer a road or path.' });
    }
  }
  const key = JSON.stringify([q.opts, start]);
  let ses = sessions.get(key);
  if (ses && !q.fresh) { cur = ses; return send(q, ses, 0, false, t0); }

  // candidates: ready-made runs that fit (leisure centre start only)
  const lib = [];
  if (start === 0) {
    for (const r of LIB) {
      const st = E.evaluate(r.hs, P);
      if (E.fits(r.hs, st, P, P.o.km)) lib.push({ hs: r.hs, set: r.set, st, source: r.name ? 'curated' : 'library', name: r.name, ok: true });
    }
  }
  postMessage({ type: 'progress', stage: 'Checking ready-made runs', frac: 1, eta: 0 });

  if (!ses) {
    // first search with these filters
    let found = lib;
    if (lib.length < 4) {
      const gen = plan(q, start, 0, 1, 1);
      found = found.concat(gen.filter(r => r.ok));
      if (!found.length) found = gen.slice(0, 5); // nothing meets every filter: the closest few
    }
    const list = pickDifferent(found, P, []).slice(0, 8);
    ses = { list, closest: list.length > 0 && !list.some(r => r.ok) };
    list.forEach(r => { r.id = nextId++; });
    sessions.set(key, ses); cur = ses;
    return send(q, ses, 0, false, t0);
  }

  // "Find different runs": keep everything already listed, add up to 8 runs unlike any of them
  cur = ses;
  const avoid = ses.list.map(r => r.set), before = ses.list.length;
  let fresh = pickDifferent(lib, P, avoid);
  // each round turns the shapes to new compass bearings; stop once there are a few new runs
  for (let round = 1; round <= 10 && fresh.length < 4 && Date.now() - t0 < 9000; round++) {
    const gen = plan(q, start, (round * 37 + Math.random() * 20) % 60, round, 10).filter(r => r.ok || ses.closest);
    fresh = pickDifferent(fresh.concat(gen), P, avoid);
  }
  fresh = fresh.slice(0, 8);
  fresh.forEach(r => { r.id = nextId++; });
  ses.list = ses.list.concat(fresh);
  send(q, ses, before, fresh.length === 0, t0);
}

function plan(q, start, off, round, rounds) {
  const P = E.profile(q.opts);
  const gen = E.generate(Object.assign({}, q.opts), start, (done, total, ms) => {
    postMessage({ type: 'progress', stage: rounds > 1 && round > 1 ? `Looking for more different runs (try ${round} of up to ${rounds})` : 'Planning new runs', frac: done / total, eta: done ? ms / done * (total - done) : null });
  }, 15000, off);
  gen.forEach(r => { r.source = 'new'; r.ok = E.fits(r.hs, r.st, P, P.o.km); r.set = r.set || E.edgeSet(r.hs); });
  return gen;
}

function send(q, ses, firstNew, noneNew, t0) {
  const P = E.profile(q.opts);
  const routes = ses.list.map(r => {
    if (!r.packed) r.packed = Object.assign(pack(r, P), { id: r.id, ok: r.ok !== false, misses: r.ok === false ? E.misses(r.hs, r.st, P, P.o.km) : [] });
    return r.packed;
  });
  postMessage({ type: 'result', id: q.id, ms: Date.now() - t0, routes, firstNew, noneNew, fresh: !!q.fresh });
}

onmessage = ev => {
  const m = ev.data;
  if (m.type === 'init') init().catch(e => postMessage({ type: 'error', error: String(e) }));
  if (m.type === 'query') { try { query(m); } catch (e) { postMessage({ type: 'result', id: m.id, error: String(e && e.stack || e) }); } }
};
