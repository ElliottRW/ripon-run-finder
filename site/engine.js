/* Ripon run generator: route engine.
   Runs in the browser (Web Worker) and in Node (tools/build_library.js).
   Data: site/data/graph.json, exported from OpenStreetMap by tools/export_graph.py. */
(function (root) {
  'use strict';
  const R = 6371000, D2R = Math.PI / 180;
  function hav(la1, lo1, la2, lo2) {
    const a = Math.sin((la2 - la1) * D2R / 2) ** 2 + Math.cos(la1 * D2R) * Math.cos(la2 * D2R) * Math.sin((lo2 - lo1) * D2R / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  // ---------- profiles: filters -> costs
  const TKM = { // multiplier per trail-kind, by surface preference
    trail: { 'pavement': 1, 'trail': .75, 'town path': .75, 'path?': 1.7, 'main road': 1.8, 'town road': 1.3, 'fast lane': 3, 'lane': 1.6, 'service': 1.2, 'quiet road': 1, 'quiet lane': 1.25, 'residential': 1 },
    mixed: { 'pavement': 1, 'trail': 1, 'town path': 1, 'path?': 1.8, 'main road': 1.6, 'town road': 1.2, 'fast lane': 2.6, 'lane': 1.4, 'service': 1.1, 'quiet road': 1, 'quiet lane': 1.1, 'residential': 1 },
    road: { 'pavement': 1, 'trail': 1, 'town path': 1, 'path?': 1.8, 'main road': 1.6, 'town road': 1.2, 'fast lane': 2.5, 'lane': 1.4, 'service': 1.1, 'quiet road': 1, 'quiet lane': 1.1, 'residential': 1 }
  };
  // metres-equivalent penalty for each crossing. Zebras are the easiest (traffic stops for you), then lights (you wait
  // for the green man), then a marked crossing point (no priority, wait for a gap), then no crossing point at all.
  const CROSS = {
    min: { zeb: 60, sig: 250, mark: 400, unc: 900, fast: 1600, mouth: 350 },
    med: { zeb: 15, sig: 70, mark: 120, unc: 220, fast: 700, mouth: 90 },
    any: { zeb: 0, sig: 0, mark: 5, unc: 15, fast: 250, mouth: 0 }
  };
  const DIRS = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };

  function normOpts(o) {
    o = Object.assign({ km: 5, night: false, cross: 'med', surface: 'mixed', stiles: 'ok', quiet: false, dir: 'any' }, o || {});
    if (o.night) o.surface = 'road';
    return o;
  }

  function Engine(G) {
    const N = G.lat.length;
    const lat = new Float64Array(N), lon = new Float64Array(N);
    let a = 0, b = 0;
    for (let i = 0; i < N; i++) { a += G.lat[i]; b += G.lon[i]; lat[i] = a / 1e6; lon[i] = b / 1e6; }
    const W = G.ways.length;
    const wRid = new Int32Array(W), wCls = new Int8Array(W), wTk = new Int8Array(W), wLight = new Int8Array(W), wFlags = new Int32Array(W), wWalk = new Int32Array(W);
    G.ways.forEach((w, i) => { wRid[i] = w[0]; wCls[i] = w[1]; wTk[i] = w[2]; wLight[i] = w[3]; wFlags[i] = w[4]; wWalk[i] = w[5]; });
    const footCls = new Set(['footway', 'path', 'track', 'bridleway', 'cycleway', 'pedestrian', 'steps'].map(c => G.cls.indexOf(c)));
    const stepsCls = G.cls.indexOf('steps'), trunkCls = G.cls.indexOf('trunk');
    const busyCls = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link'].map(c => G.cls.indexOf(c)));
    const E = G.edges.length / 3;
    const eA = new Int32Array(E), eB = new Int32Array(E), eW = new Int32Array(E), eLen = new Float32Array(E);
    for (let e = 0; e < E; e++) {
      eA[e] = G.edges[3 * e]; eB[e] = G.edges[3 * e + 1]; eW[e] = G.edges[3 * e + 2];
      eLen[e] = hav(lat[eA[e]], lon[eA[e]], lat[eB[e]], lon[eB[e]]);
    }
    // CSR adjacency of half-edges: h = 2e (A->B), 2e+1 (B->A)
    const deg = new Int32Array(N + 1);
    for (let e = 0; e < E; e++) { deg[eA[e] + 1]++; deg[eB[e] + 1]++; }
    for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
    const adjH = new Int32Array(2 * E), fill = deg.slice(0, N);
    for (let e = 0; e < E; e++) { adjH[fill[eA[e]]++] = 2 * e; adjH[fill[eB[e]]++] = 2 * e + 1; }
    const hTo = h => (h & 1) ? eA[h >> 1] : eB[h >> 1];
    const hFrom = h => (h & 1) ? eB[h >> 1] : eA[h >> 1];
    const nodeKind = new Uint8Array(N); // 1 lights, 2 zebra, 3 marked crossing point (no lights or zebra)
    G.sig.forEach(i => nodeKind[i] = 1); G.zebra.forEach(i => { if (!nodeKind[i]) nodeKind[i] = 2; });
    (G.marked || []).forEach(i => { if (!nodeKind[i]) nodeKind[i] = 3; });
    const KIND = [null, 'sig', 'zeb', 'mark'];
    const barrier = new Uint8Array(N); // 1 stile, 2 gate
    G.stile.forEach(i => barrier[i] = 1); G.gate.forEach(i => { if (!barrier[i]) barrier[i] = 2; });
    const busyAt = new Map();
    G.busy.forEach(r => { const l = []; for (let k = 1; k < r.length; k += 4) l.push([r[k], r[k + 1], r[k + 2], r[k + 3]]); busyAt.set(r[0], l); });

    // ---------- per-profile way costs
    function profile(o) {
      o = normOpts(o);
      const mult = new Float32Array(W);
      for (let w = 0; w < W; w++) {
        const f = wFlags[w], tk = wTk[w] >= 0 ? G.tk[wTk[w]] : null;
        let m;
        if (o.night) {
          if (!(f & 1) || wCls[w] === trunkCls) m = Infinity;
          else m = [1, 3, 8][wLight[w]];
          if (m < Infinity && tk === 'fast lane') m *= 2;
        } else {
          if (!tk) m = Infinity;
          else if (o.surface === 'road' && (f & 16)) m = Infinity;
          else { m = TKM[o.surface][tk]; if (o.surface === 'trail' && (f & 4) && (tk === 'trail' || tk === 'town path')) m *= .9; }
        }
        if (m < Infinity && wCls[w] === stepsCls) m = o.stiles === 'avoid' ? Infinity : m * 1.6;
        if (m < Infinity && o.quiet && (tk === 'main road' || tk === 'town road' || tk === 'fast lane')) m *= tk === 'town road' ? 1.6 : 2.2;
        mult[w] = m;
      }
      // joining or leaving a main road often means crossing it (unseen until the route is evaluated), so it costs a little
      const onoff = { min: o.night ? 180 : 120, med: 40, any: 0 }[o.cross];
      return { o, mult, cross: CROSS[o.cross], turn: o.night ? 30 : 15, onoff, stileBlock: o.stiles === 'avoid', stilePen: o.night ? 0 : 50 };
    }

    // ---------- crossing check at node n, coming in on way w1, leaving on w2
    function crossAt(n, w1, w2, P, list) {
      const rs = busyAt.get(n); if (!rs) return 0;
      const r1 = footCls.has(wCls[w1]) ? -1 : wRid[w1], r2 = footCls.has(wCls[w2]) ? -1 : wRid[w2];
      let pen = 0, seen = null;
      for (const [rid, , fast, dg] of rs) {
        if (rid === r1 || rid === r2) continue;
        if (seen) { if (seen.includes(rid)) continue; seen.push(rid); } else seen = [rid];
        // a main road that only ends here is a side-road mouth: you may or may not cross it
        const k = nodeKind[n] ? KIND[nodeKind[n]] : dg < 2 ? 'mouth' : fast ? 'fast' : 'unc';
        pen += P ? P.cross[k] : 0;
        if (list) list.push({ n, kind: k, road: G.names[rid] || 'a main road' });
      }
      return pen;
    }

    // ---------- road crossings, following which pavement you're on
    // At every junction the route passes, the main-road arms are laid out by compass bearing. Getting from the
    // pavement you arrive on to the one you leave on means crossing every arm in between, going round whichever
    // way is cheaper. A small dynamic programme picks the side of the road for the whole route that needs the
    // fewest (and safest) crossings, and lists them.
    const armsAt = new Map();
    (G.arms || []).forEach(r => { const l = []; for (let k = 1; k < r.length; k += 3) l.push({ rid: r[k], fast: r[k + 1], b: r[k + 2] }); armsAt.set(r[0], l); });
    const CG = 0.001, ctrlGrid = new Map();
    for (const n of G.sig.concat(G.zebra, G.marked || [])) { const k = Math.floor(lat[n] / CG) + ',' + Math.floor(lon[n] / CG); if (!ctrlGrid.has(k)) ctrlGrid.set(k, []); ctrlGrid.get(k).push(n); }
    function crossingKind(n, rid, fast) {
      if (nodeKind[n]) return KIND[nodeKind[n]];
      // lights, a zebra or a marked crossing on the same road within 40 m of the junction count as crossing there (the nearest one)
      let best = 0, bd = 40; const gy = Math.floor(lat[n] / CG), gx = Math.floor(lon[n] / CG);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const m of ctrlGrid.get((gy + dy) + ',' + (gx + dx)) || []) {
        const d = hav(lat[n], lon[n], lat[m], lon[m]);
        if (d < bd && (busyAt.get(m) || []).some(x => x[0] === rid)) { bd = d; best = nodeKind[m]; }
      }
      return best ? KIND[best] : fast ? 'fast' : 'unc';
    }
    const KC = { zeb: 1, sig: 3, mark: 4, unc: 5, fast: 12 };   // the same order, for choosing which pavement to be on
    const crossMemo = new WeakMap();   // a route's crossings don't depend on the filters, so work them out once
    const angClose = (x, y) => Math.abs(((x - y) + 540) % 360 - 180) < 4;
    function crossings(hs, cum) {
      const K = hs.length; if (K < 2) return [];
      let cost = [0, 0]; const back = [];
      const quiet = w => footCls.has(wCls[w]) ? 0 : 0.5;
      for (let i = 1; i < K; i++) {
        const n = hFrom(hs[i]), wA = eW[hs[i - 1] >> 1], wB = eW[hs[i] >> 1], raw = armsAt.get(n);
        if (!raw) {   // no main road here: switching pavements just means crossing the quiet street you're on
          const c = Math.min(quiet(wA), quiet(wB));
          const nc = [Math.min(cost[0], cost[1] + c), Math.min(cost[1], cost[0] + c)];
          back.push([[cost[0] <= cost[1] + c ? 0 : 1, []], [cost[1] <= cost[0] + c ? 1 : 0, []]]); cost = nc; continue;
        }
        const pv = hFrom(hs[i - 1]), nx = hTo(hs[i]);
        const A = bearing(lat[n], lon[n], lat[pv], lon[pv]), B = bearing(lat[n], lon[n], lat[nx], lon[nx]);
        const arms = []; let gotA = false, gotB = false;
        for (const a of raw) {
          let role = 0;
          if (!gotA && a.rid === wRid[wA] && !footCls.has(wCls[wA]) && angClose(a.b, A)) { role = 1; gotA = true; }
          else if (!gotB && a.rid === wRid[wB] && !footCls.has(wCls[wB]) && angClose(a.b, B)) { role = 2; gotB = true; }
          const kind = crossingKind(n, a.rid, a.fast);
          arms.push({ b: a.b, role, c: KC[kind], ev: { n, kind, road: G.names[a.rid] || 'a main road', at: cum[i] } });
        }
        if (!gotA) arms.push({ b: A, role: 1, c: quiet(wA), ev: null });
        if (!gotB) arms.push({ b: B, role: 2, c: quiet(wB), ev: null });
        arms.sort((x, y) => x.b - y.b);
        const m = arms.length, iA = arms.findIndex(a => a.role === 1), iB = arms.findIndex(a => a.role === 2);
        const md = k => ((k % m) + m) % m;
        // sector j lies clockwise of arm j. Arriving: right-hand pavement = anticlockwise of the arm you came in on.
        const secIn = [md(iA - 1), iA], secOut = [iB, md(iB - 1)];
        const move = (p, q) => {
          let c1 = 0; const e1 = []; for (let j = p; j !== q;) { j = md(j + 1); c1 += arms[j].c; if (arms[j].ev) e1.push(arms[j].ev); }
          let c2 = 0; const e2 = []; for (let j = p; j !== q; j = md(j - 1)) { c2 += arms[j].c; if (arms[j].ev) e2.push(arms[j].ev); }
          return c1 <= c2 ? [c1, e1] : [c2, e2];
        };
        const nc = [Infinity, Infinity], bk = [null, null];
        for (let so = 0; so < 2; so++) for (let si = 0; si < 2; si++) {
          const [c, ev] = move(secIn[si], secOut[so]);
          if (cost[si] + c < nc[so]) { nc[so] = cost[si] + c; bk[so] = [si, ev]; }
        }
        back.push(bk); cost = nc;
      }
      let s = cost[0] <= cost[1] ? 0 : 1; const out = [];
      for (let i = back.length - 1; i >= 0; i--) { const [si, ev] = back[i][s]; for (let k = ev.length - 1; k >= 0; k--) out.push(ev[k]); s = si; }
      return out.reverse();
    }

    // ---------- Dijkstra over half-edges (edge-state, so turns and crossings can be costed)
    const H = 2 * E;
    const dist = new Float64Array(H).fill(Infinity), phys = new Float32Array(H), prev = new Int32Array(H).fill(-1);
    const touched = []; let heapK = new Float64Array(1024), heapV = new Int32Array(1024), hn = 0;
    function push(k, v) {
      if (hn >= heapK.length) { const nk = new Float64Array(hn * 2); nk.set(heapK); heapK = nk; const nv = new Int32Array(hn * 2); nv.set(heapV); heapV = nv; }
      let i = hn++;
      while (i > 0) { const p = (i - 1) >> 1; if (heapK[p] <= k) break; heapK[i] = heapK[p]; heapV[i] = heapV[p]; i = p; }
      heapK[i] = k; heapV[i] = v;
    }
    function pop() {
      const v = heapV[0], k = heapK[0]; hn--;
      if (hn > 0) {
        const lk = heapK[hn], lv = heapV[hn]; let i = 0;
        for (;;) { let c = 2 * i + 1; if (c >= hn) break; if (c + 1 < hn && heapK[c + 1] < heapK[c]) c++; if (heapK[c] >= lk) break; heapK[i] = heapK[c]; heapV[i] = heapV[c]; i = c; }
        heapK[i] = lk; heapV[i] = lv;
      }
      popK = k; return v;
    }
    let popK = 0;
    function reset() { for (const h of touched) { dist[h] = Infinity; prev[h] = -1; } touched.length = 0; hn = 0; }
    function relax(h, d, ph, from) {
      if (d < dist[h]) { if (dist[h] === Infinity) touched.push(h); dist[h] = d; phys[h] = ph; prev[h] = from; push(d, h); }
    }
    // returns list of half-edges from src to target, or null
    function shortest(src, target, P, used, budget) {
      reset(); budget = budget || 20000;
      for (let k = deg[src]; k < deg[src + 1]; k++) {
        const h = adjH[k], e = h >> 1, w = eW[e], m = P.mult[w];
        if (m === Infinity) continue;
        const to = hTo(h); if (P.stileBlock && barrier[to] === 1) continue;
        relax(h, eLen[e] * (m + (used ? used[e] : 0)), eLen[e], -1);
      }
      let found = -1;
      while (hn > 0) {
        const h = pop(); if (popK > dist[h]) continue;
        const n = hTo(h);
        if (n === target) { found = h; break; }
        if (phys[h] > budget) continue;
        const win = eW[h >> 1];
        for (let k = deg[n]; k < deg[n + 1]; k++) {
          const h2 = adjH[k]; if ((h2 >> 1) === (h >> 1)) continue;
          const e = h2 >> 1, w = eW[e], m = P.mult[w]; if (m === Infinity) continue;
          const to = hTo(h2); if (P.stileBlock && barrier[to] === 1) continue;
          let c = eLen[e] * (m + (used ? used[e] : 0));
          if (wRid[w] !== wRid[win]) { c += P.turn; if (busyCls.has(wCls[w]) !== busyCls.has(wCls[win]) && !footCls.has(wCls[w]) && !footCls.has(wCls[win])) c += P.onoff; }
          if (busyAt.has(n)) c += crossAt(n, win, w, P, null);
          if (barrier[n] === 1) c += P.stilePen; else if (barrier[n] === 2) c += 5;
          relax(h2, popK + c, phys[h] + eLen[e], h);
        }
      }
      if (found < 0) return null;
      const out = []; for (let h = found; h >= 0; h = prev[h]) out.push(h);
      return out.reverse();
    }

    function route(wps, P) {
      const used = new Float32Array(E); let hs = [];
      for (let i = 0; i + 1 < wps.length; i++) {
        const leg = shortest(wps[i], wps[i + 1], P, used, 25000);
        if (!leg) return null;
        for (const h of leg) used[h >> 1] = 4;
        hs = hs.concat(leg);
      }
      return despur(hs);
    }
    // remove out-and-back spurs (< 1.5 km) that routing through a waypoint can leave
    function despur(hs) {
      let changed = true;
      while (changed) {
        changed = false;
        const pos = new Map();
        for (let j = 0; j <= hs.length; j++) {
          const n = j === 0 ? hFrom(hs[0]) : hTo(hs[j - 1]);
          if (pos.has(n) && j - pos.get(n) >= 2) {
            const i = pos.get(n), seg = hs.slice(i, j), cnt = new Map(); let L = 0;
            for (const h of seg) { cnt.set(h >> 1, (cnt.get(h >> 1) || 0) + 1); L += eLen[h >> 1]; }
            if (L < 1500 && [...cnt.values()].every(v => v === 2)) { hs = hs.slice(0, i).concat(hs.slice(j)); changed = true; break; }
          }
          pos.set(n, j);
        }
      }
      return hs;
    }

    // ---------- what a route is like
    function bearing(la1, lo1, la2, lo2) {
      const y = Math.sin((lo2 - lo1) * D2R) * Math.cos(la2 * D2R), x = Math.cos(la1 * D2R) * Math.sin(la2 * D2R) - Math.sin(la1 * D2R) * Math.cos(la2 * D2R) * Math.cos((lo2 - lo1) * D2R);
      return (Math.atan2(y, x) / D2R + 360) % 360;
    }
    function evaluate(hs, P) {
      const st = { len: 0, lit: 0, tagged: 0, unknown: 0, unlit: 0, off: 0, green: 0, country: 0, paved: 0, main: 0, fastLane: 0, rep: 0, stiles: 0, gates: 0, cross: [], walks: {}, cum: [0] };
      const seen = new Set();
      const n0 = hFrom(hs[0]);
      let far = 0, farN = n0;
      for (let i = 0; i < hs.length; i++) {
        const h = hs[i], e = h >> 1, w = eW[e], L = eLen[e], f = wFlags[w], tk = wTk[w] >= 0 ? G.tk[wTk[w]] : '';
        st.len += L; st.cum.push(st.len);
        if (wLight[w] === 0) st.lit += L; else if (wLight[w] === 1) st.unknown += L; else st.unlit += L;
        if (f & 2) st.tagged += L; if (f & 16) st.off += L; if (f & 4) st.green += L; if (!(f & 8)) st.country += L; if (f & 32) st.paved += L;
        if (tk === 'main road' || tk === 'town road') st.main += L; if (tk === 'fast lane' || tk === 'lane') st.fastLane += L;
        if (wWalk[w] >= 0) { const k = G.walks[wWalk[w]]; st.walks[k] = (st.walks[k] || 0) + L; }
        if (seen.has(e)) st.rep += L; seen.add(e);
        const n = hTo(h);
        const d = hav(lat[n0], lon[n0], lat[n], lon[n]); if (d > far) { far = d; farN = n; }
        if (i > 0) {
          const m = hFrom(h);
          if (barrier[m] === 1) st.stiles++; else if (barrier[m] === 2) st.gates++;
        }
      }
      let cx = crossMemo.get(hs); if (!cx) { cx = crossings(hs, st.cum); crossMemo.set(hs, cx); }
      st.cross = cx.map(c => Object.assign({}, c));
      st.cross.forEach(c => c.ends = c.at < 400 || c.at > st.len - 400);
      const mid = st.cross.filter(c => !c.ends);
      st.nLights = mid.filter(c => c.kind === 'sig').length; st.nZebra = mid.filter(c => c.kind === 'zeb').length; st.nMarked = mid.filter(c => c.kind === 'mark').length;
      st.nUnc = mid.filter(c => c.kind === 'unc').length; st.nFast = mid.filter(c => c.kind === 'fast').length;
      st.far = far; st.bearing = bearing(lat[n0], lon[n0], lat[farN], lon[farN]);
      if (P) st.score = score(st, P);
      return st;
    }
    function score(st, P) {
      const o = P.o, L = st.len, c = P.cross;
      let s = st.nLights * c.sig + st.nZebra * c.zeb + st.nMarked * c.mark + st.nUnc * c.unc + st.nFast * c.fast + st.rep * 1.5;
      if (o.night) s += st.unknown * 2 + st.unlit * 8;
      else {
        if (o.surface === 'trail') s += -0.6 * (st.off + 0.4 * st.green) + 2.5 * st.fastLane;
        else if (o.surface === 'mixed') s += -0.2 * st.green + 1.5 * st.fastLane;
        else s += 1.2 * st.fastLane;
        s += 30 * st.stiles;
      }
      if (o.quiet) s += st.main * 0.8;
      return s / L;
    }
    // distance: within about 6% of the distance picked (at least 250 m either way), or, for a range (o.kmMax), from the
    // shortest to the longest with the same leeway at each end. Crossing limits follow the run's own length within a range.
    const lenTol = L => Math.max(250, L * 0.06);
    function lenOk(len, o, km) {
      if (o.kmMax > o.km) return len >= o.km * 1000 - lenTol(o.km * 1000) && len <= o.kmMax * 1000 + lenTol(o.kmMax * 1000);
      return Math.abs(len - km * 1000) <= lenTol(km * 1000);
    }
    const limKm = (len, o, km) => o.kmMax > o.km ? Math.min(o.kmMax, Math.max(o.km, len / 1000)) : km;
    function limits(km) { return { minUnc: Math.max(2, Math.round(km / 4)), minStops: Math.max(4, Math.round(km / 2)), medStops: Math.max(8, Math.round(km)) }; }
    function misses(hs, st, P, km) {
      const o = P.o, out = [];
      if (!lenOk(st.len, o, km)) out.push(`it's ${(st.len / 1000).toFixed(1)} km`);
      if (hs.some(h => P.mult[eW[h >> 1]] === Infinity)) out.push(o.night ? 'it uses footpaths, or roads with no pavement that are not safe after dark' : 'it uses footpaths or tracks');
      if (o.night && (st.unlit > 0 || st.unknown > 0.2 * st.len)) out.push(`${Math.round((st.unknown + st.unlit) / 100) / 10} km has no lighting record or is unlit`);
      const stops = st.nLights + st.nMarked + st.nUnc + st.nFast, lim = limits(limKm(st.len, o, km));   // zebras don't count: traffic stops for you
      if (o.cross === 'min' && (st.nFast > 0 || st.nUnc > lim.minUnc || stops > lim.minStops)) out.push(`it has ${stops} road crossings besides zebras${st.nFast ? ', including a fast road with no crossing point' : ''}`);
      if (o.cross === 'med' && (st.nFast > 1 || stops > lim.medStops)) out.push(`it has ${stops} road crossings besides zebras${st.nFast > 1 ? ', including ' + st.nFast + ' fast roads with no crossing point' : ''}`);
      if (o.surface === 'trail' && st.off < 0.3 * st.len) out.push('less than a third is off-road');
      if (o.quiet && st.main > 0.2 * st.len) out.push('more than a fifth is on main roads');
      if (o.dir !== 'any' && Math.abs(((st.bearing - DIRS[o.dir]) + 540) % 360 - 180) > 50) out.push('it heads a different way');
      if (P.stileBlock && st.stiles) out.push('it has stiles');
      return out;
    }
    // does a (library) route satisfy the filters?
    function fits(hs, st, P, km) {
      const o = P.o;
      if (!lenOk(st.len, o, km)) return false;
      for (const h of hs) if (P.mult[eW[h >> 1]] === Infinity) return false;
      if (P.stileBlock && st.stiles) return false;
      if (o.night && (st.unlit > 0 || st.unknown > 0.2 * st.len)) return false;
      const stops = st.nLights + st.nMarked + st.nUnc + st.nFast, lim = limits(limKm(st.len, o, km));   // zebras don't count: traffic stops for you
      if (o.cross === 'min' && (st.nFast > 0 || st.nUnc > lim.minUnc || stops > lim.minStops)) return false;
      if (o.cross === 'med' && (st.nFast > 1 || stops > lim.medStops)) return false;
      if (o.surface === 'trail' && st.off < 0.3 * st.len) return false;
      if (o.quiet && st.main > 0.2 * st.len) return false;
      if (o.dir !== 'any' && Math.abs(((st.bearing - DIRS[o.dir]) + 540) % 360 - 180) > 50) return false;
      return true;
    }

    // ---------- snapping
    const GRID = 0.004, grid = new Map();
    for (let i = 0; i < N; i++) { const k = Math.floor(lat[i] / GRID) + ',' + Math.floor(lon[i] / GRID); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }
    function snap(la, lo, P, maxd) {
      maxd = maxd || 800; let best = -1, bd = Infinity;
      const gy = Math.floor(la / GRID), gx = Math.floor(lo / GRID), r = Math.ceil(maxd / 250);
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const l = grid.get((gy + dy) + ',' + (gx + dx)); if (!l) continue;
        for (const i of l) {
          if (i === 0) continue;
          let ok = 0; for (let k = deg[i]; k < deg[i + 1]; k++) if (P.mult[eW[adjH[k] >> 1]] < Infinity) ok++;
          if (ok < 2) continue;
          const d = hav(la, lo, lat[i], lon[i]); if (d < bd) { bd = d; best = i; }
        }
      }
      return bd <= maxd ? best : -1;
    }
    function dest(la, lo, brg, d) {
      const l1 = la * D2R, o1 = lo * D2R, b = brg * D2R, dr = d / R;
      const l2 = Math.asin(Math.sin(l1) * Math.cos(dr) + Math.cos(l1) * Math.sin(dr) * Math.cos(b));
      const o2 = o1 + Math.atan2(Math.sin(b) * Math.sin(dr) * Math.cos(l1), Math.cos(dr) - Math.sin(l1) * Math.sin(l2));
      return [l2 / D2R, o2 / D2R];
    }

    // ---------- loop generation (calls onProgress(done, total) as it goes)
    function plan(o, startNode, off) {
      off = off || 0;
      const P = profile(o), L = P.o.km * 1000;
      const brgs = [];
      if (P.o.dir === 'any') for (let b = 0; b < 360; b += 30) brgs.push(b + off);
      else for (let d = -30; d <= 30; d += 15) brgs.push(DIRS[P.o.dir] + d + off / 3);
      const shapes = [];
      if (P.o.dir === 'any') for (let b = 15; b < 360; b += 30) brgs.push(b + off);
      for (const b of brgs) { shapes.push({ b, spread: 70, wp: 2 }); shapes.push({ b, spread: 0, wp: 1 }); shapes.push({ b, spread: 110, wp: 2 }); }
      // figure-of-eight: two smaller loops from the start, useful for lit town runs and longer distances
      if (P.o.dir === 'any') for (let b = 0; b < 180; b += 30) shapes.push({ b: b + off, spread: 60, wp: 4 });
      if (P.o.dir === 'any' && P.o.km >= 8) for (let b = 0; b < 120; b += 30) shapes.push({ b: b + off, spread: 50, wp: 6 });
      return { P, L, shapes, startNode, tries: 3 };
    }
    function generate(o, startNode, onProgress, deadlineMs, off) {
      const pl = plan(o, startNode, off), P = pl.P, L = pl.L, total = pl.shapes.length * pl.tries;
      const s0 = startNode == null ? 0 : startNode;
      const out = [], near = []; let done = 0; const t0 = Date.now();
      for (let si = 0; si < pl.shapes.length; si++) {
        const sh = pl.shapes[si];
        let scale = sh.wp === 1 ? L / 2.5 : L / (3 * 1.3) * (sh.spread > 90 ? .85 : 1);
        let tries = 0;
        for (; tries < pl.tries; tries++) {
          const wps = [s0];
          if (sh.wp === 1) { const p = dest(lat[s0], lon[s0], sh.b, scale); const n = snap(p[0], p[1], P); if (n < 0) break; wps.push(n); }
          else if (sh.wp === 6) {
            const r = scale * 0.5, ns = [];
            for (const c of [sh.b, sh.b + 120, sh.b + 240]) for (const d of [-25, 25]) { const p = dest(lat[s0], lon[s0], c + d, r); ns.push(snap(p[0], p[1], P)); }
            if (ns.some(n => n < 0)) break;
            wps.push(ns[0], ns[1], s0, ns[2], ns[3], s0, ns[4], ns[5]);
          }
          else if (sh.wp === 4) {
            const r = scale * 0.62, ns = [];
            for (const bb of [sh.b - 30, sh.b + 30, sh.b + 150, sh.b + 210]) { const p = dest(lat[s0], lon[s0], bb, r); ns.push(snap(p[0], p[1], P)); }
            if (ns.some(n => n < 0)) break;
            wps.push(ns[0], ns[1], s0, ns[2], ns[3]);
          }
          else {
            const p1 = dest(lat[s0], lon[s0], sh.b - sh.spread / 2, scale), p2 = dest(lat[s0], lon[s0], sh.b + sh.spread / 2, scale);
            const n1 = snap(p1[0], p1[1], P), n2 = snap(p2[0], p2[1], P); if (n1 < 0 || n2 < 0 || n1 === n2) break; wps.push(n1, n2);
          }
          wps.push(s0);
          const hs = route(wps, P); done++;
          if (onProgress) onProgress(done, total, Date.now() - t0);
          if (!hs || !hs.length) break;
          const st = evaluate(hs, P);
          if (Math.abs(st.len - L) <= Math.max(200, L * 0.05)) { out.push({ hs, st }); break; }
          if (Math.abs(st.len - L) <= Math.max(400, L * 0.1)) near.push({ hs, st });
          scale *= Math.max(0.5, Math.min(1.8, L / st.len));
        }
        done = (si + 1) * pl.tries; if (onProgress) onProgress(done, total, Date.now() - t0);
        if (deadlineMs && Date.now() - t0 > deadlineMs) break;
      }
      const best = rank(out, P);
      return best.length ? best : rank(near, P);   // nothing close enough: offer the nearest distances found
    }
    function edgeSet(hs) { const s = new Set(); for (const h of hs) s.add(h >> 1); return s; }
    function overlap(a, b) { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i); }
    function rank(list, P, avoid) {
      list.forEach(r => { r.set = r.set || edgeSet(r.hs); if (r.st.score == null) r.st.score = score(r.st, P); });
      list.sort((a, b) => a.st.score - b.st.score);
      const keep = [];
      const rng = P.o.kmMax > P.o.km;   // a range: a loop 10% longer or shorter is another choice, even on the same streets
      for (const r of list) if (keep.every(k => overlap(k.set, r.set) < 0.6 || (rng && Math.abs(k.st.len - r.st.len) > 0.1 * Math.min(k.st.len, r.st.len))) && !(avoid || []).some(s => overlap(s, r.set) > 0.8)) keep.push(r);
      return keep;
    }

    // ---------- turn-by-turn
    function directions(hs, st) {
      const segs = [];
      for (let i = 0; i < hs.length; i++) {
        const w = eW[hs[i] >> 1];
        let nm = G.names[wRid[w]];
        if (!nm) nm = wWalk[w] >= 0 ? G.walks[wWalk[w]] : (wFlags[w] & 16) ? (G.cls[wCls[w]] === 'track' ? 'track' : 'footpath') : 'lane';
        if (segs.length && segs[segs.length - 1].nm === nm) segs[segs.length - 1].j = i;
        else segs.push({ nm, i, j: i });
      }
      const out = [];
      for (const s of segs) {
        const L = st.cum[s.j + 1] - st.cum[s.i];
        if (L < 40 && out.length) continue;
        let txt;
        if (!out.length) txt = 'Start on ' + s.nm;
        else {
          const h = hs[s.i], p1 = hFrom(h), p2 = hTo(h);
          let k = s.i - 1, p0 = hFrom(hs[k]);
          while (k > 0 && hav(lat[p0], lon[p0], lat[p1], lon[p1]) < 25) { k--; p0 = hFrom(hs[k]); }
          const a1 = bearing(lat[p0], lon[p0], lat[p1], lon[p1]), a2 = bearing(lat[p1], lon[p1], lat[p2], lon[p2]);
          const ang = ((a2 - a1) + 540) % 360 - 180, sd = ang > 0 ? 'right' : 'left', A = Math.abs(ang);
          txt = (A < 25 ? 'Straight on' : A < 60 ? 'Bear ' + sd : A > 140 ? 'Sharp ' + sd : sd[0].toUpperCase() + sd.slice(1)) + ' onto ' + s.nm;
        }
        out.push({ at: st.cum[s.i], txt, len: L });
      }
      return out;
    }
    function coords(hs) { const c = [[lat[hFrom(hs[0])], lon[hFrom(hs[0])]]]; for (const h of hs) c.push([lat[hTo(h)], lon[hTo(h)]]); return c; }
    // ---------- run codes: a route as the coordinates of its junctions, so it survives rebuilds of the map data
    // (node numbers change every rebuild, coordinates don't). Between two junctions the route follows the only
    // chain of plain path or street that joins them; where that's ambiguous an extra point is kept.
    const nDeg = n => deg[n + 1] - deg[n];
    let coordIdx = null;
    function nodeAt(la, lo) {
      if (!coordIdx) { coordIdx = new Map(); for (let i = 0; i < N; i++) coordIdx.set(Math.round(lat[i] * 1e6) + ',' + Math.round(lon[i] * 1e6), i); }
      const k = coordIdx.get(Math.round(la * 1e6) + ',' + Math.round(lo * 1e6));
      if (k !== undefined) return k;
      // not exact (the map data was refreshed): nearest node within 8 m
      let best = -1, bd = 8; const gy = Math.floor(la / GRID), gx = Math.floor(lo / GRID);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const i of grid.get((gy + dy) + ',' + (gx + dx)) || []) {
        const d = hav(la, lo, lat[i], lon[i]); if (d < bd) { bd = d; best = i; }
      }
      return best;
    }
    function chain(a, b) {   // shortest run of half-edges from a to b passing only through plain (2-way) nodes
      let best = null, bl = Infinity;
      for (let k = deg[a]; k < deg[a + 1]; k++) {
        let h = adjH[k], cur = hTo(h), path = [h], len = eLen[h >> 1], steps = 0;
        while (cur !== b && nDeg(cur) === 2 && steps++ < 5000) {
          let nh = -1; for (let q = deg[cur]; q < deg[cur + 1]; q++) if ((adjH[q] >> 1) !== (h >> 1)) nh = adjH[q];
          if (nh < 0) break;
          h = nh; path.push(h); len += eLen[h >> 1]; cur = hTo(h);
        }
        if (cur === b && len < bl) { bl = len; best = path; }
      }
      return best;
    }
    const same = (x, y) => x && x.length === y.length && x.every((v, i) => v === y[i]);
    function encPoly(pts) {   // Google polyline format, 6 decimal places
      let out = '', pla = 0, plo = 0;
      const enc = v => { v = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
      for (const [la, lo] of pts) { const a = Math.round(la * 1e6), b = Math.round(lo * 1e6); out += enc(a - pla) + enc(b - plo); pla = a; plo = b; }
      return out;
    }
    function decPoly(s) {
      const pts = []; let i = 0, la = 0, lo = 0;
      const dec = () => { let r = 0, sh = 0, c; do { c = s.charCodeAt(i++) - 63; r |= (c & 0x1f) << sh; sh += 5; } while (c >= 0x20 && i <= s.length); return (r & 1) ? ~(r >> 1) : r >> 1; };
      while (i < s.length) { la += dec(); lo += dec(); pts.push([la / 1e6, lo / 1e6]); }
      return pts;
    }
    function toCode(hs) {
      const ns = toNodes(hs), keep = [0], last = ns.length - 1;
      let i = 0;
      while (i < last) {
        let j = i + 1; while (j < last && nDeg(ns[j]) === 2) j++;
        if (same(chain(ns[i], ns[j]), hs.slice(i, j))) { keep.push(j); i = j; }
        else { keep.push(i + 1); i = i + 1; }
      }
      let len = 0; for (const h of hs) len += eLen[h >> 1];
      return encPoly(keep.map(k => [lat[ns[k]], lon[ns[k]]])) + '.' + Math.round(len);   // the length lets us spot a changed map
    }
    // returns { hs, exact } or null. exact = the route is the same length as when the code was made.
    let P0 = null;
    function fromCode(code) {
      const m = /^([?-~]+)\.(\d+)$/.exec(String(code || '').trim());
      if (!m) return null;
      let pts; try { pts = decPoly(m[1]); } catch (e) { return null; }
      if (pts.length < 2 || pts.some(p => !isFinite(p[0]) || !isFinite(p[1]))) return null;
      const ns = pts.map(p => nodeAt(p[0], p[1]));
      if (ns.some(n => n < 0)) return null;
      const hs = [];
      for (let i = 0; i + 1 < ns.length; i++) {
        let c = chain(ns[i], ns[i + 1]);
        // a junction appeared or went since the code was made: take the shortest way between the two points
        if (!c) { P0 = P0 || profile({ km: 5, surface: 'mixed', cross: 'any' }); c = shortest(ns[i], ns[i + 1], P0, null, 3000); }
        if (!c) return null;
        hs.push(...c);
      }
      let len = 0; for (const h of hs) len += eLen[h >> 1];
      return { hs, exact: Math.abs(len - +m[2]) <= Math.max(15, 0.003 * len) };
    }

    // encode/decode a route as a node list (for the library)
    function toNodes(hs) { const n = [hFrom(hs[0])]; for (const h of hs) n.push(hTo(h)); return n; }
    function fromNodes(ns) {
      const hs = [];
      for (let i = 0; i + 1 < ns.length; i++) {
        const a = ns[i], b = ns[i + 1]; let best = -1, bl = Infinity;
        for (let k = deg[a]; k < deg[a + 1]; k++) { const h = adjH[k]; if (hTo(h) === b && eLen[h >> 1] < bl) { bl = eLen[h >> 1]; best = h; } }
        if (best < 0) return null; hs.push(best);
      }
      return hs;
    }

    return { N, lat, lon, profile, generate, evaluate, score, fits, misses, limits, rank, directions, coords, toNodes, fromNodes, toCode, fromCode, encPoly, decPoly, snap, edgeSet, overlap, normOpts, nodeKind, barrier, hTo, hFrom, eW, wFlags, G };
  }

  const api = { Engine, normOpts, hav };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RiponEngine = api;
})(typeof self !== 'undefined' ? self : this);
