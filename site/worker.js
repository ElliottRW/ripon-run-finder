/* Background worker: loads the network and route library, answers queries, reports progress. */
importScripts('engine.js');
let E = null, LIB = [], shown = [], lastRanked = [];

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
  if (q.fresh) lastRanked.forEach(r => shown.push(r.set));
  let found = [];
  // 1. ready-made runs (leisure centre start only)
  if (start === 0) {
    for (const r of LIB) {
      const st = E.evaluate(r.hs, P);
      if (E.fits(r.hs, st, P, P.o.km)) found.push({ hs: r.hs, set: r.set, st, source: r.name ? 'curated' : 'library', name: r.name });
    }
  }
  postMessage({ type: 'progress', stage: 'Checking ready-made runs', frac: 1, eta: 0 });
  // 2. not enough? generate new ones here and now
  const unseen = found.filter(r => !shown.some(s => E.overlap(s, r.set) > 0.8)).length;
  if (unseen < 4 || q.fresh) {
    const o = Object.assign({}, q.opts);
    const gen = E.generate(o, start, (done, total, ms) => {
      postMessage({ type: 'progress', stage: 'Planning new runs', frac: done / total, eta: done ? ms / done * (total - done) : null });
    }, 15000, q.fresh ? Math.random() * 30 : 0);
    gen.forEach(r => { r.source = 'new'; r.ok = E.fits(r.hs, r.st, P, P.o.km); });
    found = found.concat(gen.filter(r => r.ok));
    // nothing meets every filter: offer the closest few, and say what they miss
    if (!found.length) found = gen.slice(0, 5);
  }
  found.forEach(r => { if (r.ok === undefined) r.ok = true; });
  let ranked = E.rank(found, P);
  // routes already shown this session go to the back, so asking again gives something different
  const old = r => shown.some(s => E.overlap(s, r.set) > 0.8) ? 1 : 0;
  ranked = ranked.map((r, i) => [r, i]).sort((a, b) => (old(a[0]) - old(b[0])) || a[1] - b[1]).map(x => x[0]).slice(0, 8);
  lastRanked = ranked;
  postMessage({ type: 'result', id: q.id, ms: Date.now() - t0, routes: ranked.map(r => Object.assign(pack(r, P), { old: !!old(r), ok: r.ok, misses: r.ok ? [] : E.misses(r.hs, r.st, P, P.o.km) })) });
}

onmessage = ev => {
  const m = ev.data;
  if (m.type === 'init') init().catch(e => postMessage({ type: 'error', error: String(e) }));
  if (m.type === 'query') { try { query(m); } catch (e) { postMessage({ type: 'result', id: m.id, error: String(e && e.stack || e) }); } }
  if (m.type === 'seen' && lastRanked[m.idx] && !shown.includes(lastRanked[m.idx].set)) shown.push(lastRanked[m.idx].set);
};
