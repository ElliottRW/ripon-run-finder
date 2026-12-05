/* Ripon Run Finder: page logic. Routing happens in worker.js so the page never freezes. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const form = $('filters'), go = $('go');
  let ready = false, results = [], idx = 0, seen = new Set(), sid = 0, filling = false, qid = 0, startLL = null, customStart = null, tapMode = false, pending = null;

  // ---------- tabs: "Find a run" and "How it works"
  function showTab() {
    const how = location.hash === '#how';
    $('howPanel').hidden = !how; $('find').hidden = how;
    $('tabHow').classList.toggle('on', how); $('tabFind').classList.toggle('on', !how);
    $('tabHow').toggleAttribute('aria-current', how); $('tabFind').toggleAttribute('aria-current', !how);
    if (how) window.scrollTo(0, 0); else setTimeout(() => map.invalidateSize(), 0);
  }
  $('tabFind').addEventListener('click', e => { e.preventDefault(); history.pushState(null, '', location.pathname + location.search); showTab(); });
  document.querySelector('#howPanel .back').addEventListener('click', e => { e.preventDefault(); history.pushState(null, '', location.pathname + location.search); showTab(); });
  window.addEventListener('hashchange', showTab); window.addEventListener('popstate', showTab);

  // ---------- map
  const map = L.map('map', { zoomControl: true, attributionControl: true }).setView([54.1305, -1.522], 13);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  if (window.ResizeObserver) new ResizeObserver(() => map.invalidateSize()).observe(map.getContainer());
  let startMarker = null;
  function pin(ll, color, size) {
    return L.marker(ll, { icon: L.divIcon({ className: '', html: `<div class="pin" style="width:${size}px;height:${size}px;background:${color}"></div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] }), keyboard: false });
  }
  map.on('click', e => {
    if (!tapMode) return;
    customStart = [e.latlng.lat, e.latlng.lng]; tapMode = false; $('tapHint').hidden = true;
    if (startMarker) startMarker.remove();
    startMarker = pin(customStart, '#16181d', 18).addTo(map);
    search();
  });

  // ---------- busy overlay with progress and time left
  let busyT0 = 0;
  function busy(on, stage, frac, eta) {
    $('busy').hidden = !on; if (!on) return;
    if (stage) $('busyStage').textContent = stage;
    $('busyBar').style.width = Math.round(100 * Math.max(0, Math.min(1, frac || 0))) + '%';
    let t = '';
    if (eta != null && frac < 1) t = eta < 1500 ? 'about a second left' : `about ${Math.ceil(eta / 1000)} seconds left`;
    else if (frac != null) t = Math.round(100 * frac) + '%';
    $('busyEta').textContent = t;
  }

  // ---------- worker
  const worker = new Worker('worker.js?v=13');
  worker.onmessage = ev => {
    const m = ev.data;
    if (m.type === 'progress') busy(true, m.stage, m.frac, m.eta);
    if (m.type === 'ready') {
      ready = true; startLL = m.start; go.disabled = false; go.textContent = 'Find runs';
      map.setMaxBounds(L.latLngBounds(m.bounds).pad(0.15)); map.setMinZoom(11);
      search();
    }
    // more runs found in the background: add them to the end without moving off the current run
    if (m.type === 'more' && m.sid === sid) {
      results = results.concat(m.routes); filling = !m.done;
      if (!$('card').hidden) { runList(false); heading(); }
    }
    if (m.type === 'error') { busy(false); showEmpty('Sorry, the map data could not be loaded. Check your connection and reload the page. (' + m.error + ')'); }
    if (m.type === 'result' && m.id === qid) {
      busy(false); go.disabled = false;
      if (m.error) return showEmpty(m.error);
      results = m.routes; sid = m.sid; filling = !m.done;
      if (!results.length) return showEmpty(opts().night
        ? "No after-dark loop that long. At night runs keep to lit streets with pavements, and around Ripon those make loops of up to about 9.5 km (about 7 km with as few crossings as possible). Try a shorter distance, or run a shorter loop twice."
        : 'No loop matched all of those filters. Try a different distance or direction, or relax the road crossings or surface.');
      idx = 0;
      $('empty').hidden = true; render();
      if (userAsked && window.matchMedia('(max-width: 860px)').matches) map.getContainer().scrollIntoView({ behavior: 'smooth', block: 'start' });
      userAsked = false;
    }
  };
  showTab();
  busy(true, 'Loading the street map', 0);
  worker.postMessage({ type: 'init' });

  // ---------- filters
  function opts() {
    const f = new FormData(form);
    return {
      km: +$('km').value, night: f.get('when') === 'night', cross: f.get('cross'), surface: f.get('surface'),
      dir: $('dir').value, stiles: $('stiles').checked ? 'avoid' : 'ok', quiet: $('quiet').checked
    };
  }
  const pace = () => +$('pace').value;
  const fmtT = m => { const s = Math.round(m / 1000 * pace()); const h = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60); return h ? `${h} h ${mm} min` : `${mm} min`; };
  function syncUI() {
    $('kmOut').textContent = (+$('km').value).toFixed(1).replace('.0', '') + ' km · about ' + fmtT($('km').value * 1000);
    const night = form.elements.when.value === 'night';
    $('nightHint').hidden = !night;
    form.querySelectorAll('input[name=surface]').forEach(i => { i.disabled = night; });
    try { localStorage.setItem('rrf', JSON.stringify(Object.assign(opts(), { pace: pace(), start: $('start').value }))); } catch (e) {}
  }
  try {
    const s = JSON.parse(localStorage.getItem('rrf') || 'null');
    if (s) {
      $('km').value = s.km; form.elements.when.value = s.night ? 'night' : 'day'; form.elements.cross.value = s.cross;
      form.elements.surface.value = s.surface === 'road' && s.night ? 'mixed' : s.surface; $('dir').value = s.dir;
      $('stiles').checked = s.stiles === 'avoid'; $('quiet').checked = s.quiet; if (s.pace) $('pace').value = s.pace;
      if (s.start && s.start !== 'map') $('start').value = s.start;
    }
  } catch (e) {}
  form.addEventListener('input', syncUI); syncUI();
  $('start').addEventListener('change', () => {
    const v = $('start').value;
    if (v === 'map') { tapMode = true; $('tapHint').hidden = false; map.getContainer().scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    else { tapMode = false; $('tapHint').hidden = true; customStart = null; if (startMarker) { startMarker.remove(); startMarker = null; } }
  });
  let userAsked = false;
  form.addEventListener('submit', e => { e.preventDefault(); userAsked = true; search(); });

  function search() {
    if (!ready) return;
    const v = $('start').value;
    if (v === 'map' && !customStart) { tapMode = true; $('tapHint').hidden = false; return; }
    const start = v === 'lc' ? 'lc' : v === 'map' ? customStart : v.split(',').map(Number);
    qid++; go.disabled = true; busy(true, 'Finding runs', 0);
    worker.postMessage({ type: 'query', id: qid, opts: opts(), start });
  }

  // ---------- results
  function showEmpty(msg) { $('card').hidden = true; layer.clearLayers(); const e = $('empty'); e.textContent = msg; e.hidden = false; }
  const km = m => (m / 1000).toFixed(1) + ' km';
  const pct = (a, b) => Math.round(100 * a / b) + '%';
  function render() {
    const r = results[idx], o = opts();
    runList(true);
    seen.add(r.id);
    layer.clearLayers();
    const line = r.coords;
    L.polyline(line, { color: '#fff', weight: 9, opacity: 1 }).addTo(layer);
    L.polyline(line, { color: '#d90f5c', weight: 5, opacity: 1 }).addTo(layer);
    // km markers
    let k = 1;
    for (let i = 1; i < r.cum.length && k * 1000 < r.len - 200; i++) {
      if (r.cum[i] >= k * 1000) {
        const f = (k * 1000 - r.cum[i - 1]) / Math.max(1, r.cum[i] - r.cum[i - 1]);
        const ll = [line[i - 1][0] + f * (line[i][0] - line[i - 1][0]), line[i - 1][1] + f * (line[i][1] - line[i - 1][1])];
        L.marker(ll, { icon: L.divIcon({ className: 'kmicon', html: String(k) }), keyboard: false, interactive: false }).addTo(layer); k++; i--;
      }
    }
    const xi = { sig: '🚦', zeb: '', mark: '', unc: '!', fast: '!' };
    r.cross.filter(c => !c.ends || c.kind === 'fast').forEach(c => {
      L.marker(c.ll, { icon: L.divIcon({ className: 'xicon ' + c.kind, html: xi[c.kind] }), title: crossText(c) }).bindPopup(crossText(c)).addTo(layer);
    });
    r.stileLL.forEach(ll => L.marker(ll, { icon: L.divIcon({ className: 'xicon stile', html: '' }), title: 'Stile' }).bindPopup('Stile').addTo(layer));
    pin(line[0], '#16181d', 18).bindPopup('Start and finish').addTo(layer);
    map.fitBounds(L.latLngBounds(line).pad(0.08));

    $('card').hidden = false;
    heading();
    $('prev').disabled = idx === 0; $('next').disabled = idx === results.length - 1;
    const mid = r.cross.filter(c => !c.ends);
    const noLights = mid.filter(c => c.kind === 'unc' || c.kind === 'fast').length;
    const chips = [];
    chips.push(o.night ? [`Lit or town streets ${pct(r.lit, r.len)}`, r.unknown + r.unlit < 0.05 * r.len ? 'good' : ''] : [`Off-road ${pct(r.off, r.len)}`, '']);
    if (o.night) chips.push([`Lighting recorded ${pct(r.tagged, r.len)}`, '']);
    const nl = mid.filter(c => c.kind === 'sig').length;
    chips.push([nl === 1 ? '1 set of lights' : `${nl} sets of lights`, '']);
    chips.push([noLights ? `${noLights} crossing${noLights > 1 ? 's' : ''} with no crossing point` : 'Every crossing has a crossing point', noLights ? 'bad' : 'good']);
    if (r.stiles) chips.push([`${r.stiles} stile${r.stiles > 1 ? 's' : ''}`, 'bad']);
    if (!o.night && r.green > 0.2 * r.len) chips.push([`Woods, parks or water ${pct(r.green, r.len)}`, 'good']);
    $('chips').innerHTML = chips.map(([t, c]) => `<span class="chip ${c}">${t}</span>`).join('');
    const notes = [];
    mid.forEach(c => notes.push([crossText(c), c.kind === 'unc' || c.kind === 'fast']));
    const ends = r.cross.filter(c => c.ends);
    if (ends.length) notes.push([`Crosses ${[...new Set(ends.map(c => c.road))].join(' and ')} near the start or finish.`, ends.some(c => c.kind === 'fast')]);
    if (r.fastLane > 100) notes.push([`${Math.round(r.fastLane / 10) * 10} m on country lanes with no pavement.`, true]);
    if (o.night && r.unknown > 50) notes.push([`${Math.round(r.unknown / 10) * 10} m of streets with no lighting record.`, true]);
    if (r.rep > 150) notes.push([`Runs ${Math.round(r.rep / 10) * 10} m of the route twice.`, false]);
    if (r.walks.length) notes.push(['Follows: ' + r.walks.slice(0, 4).join('; ') + '.', false]);
    if (r.source === 'new') notes.push(['Planned just now for these filters.', false]);
    if (r.source === 'curated') notes.push(['A hand-checked route, planned and reviewed in detail.', false]);
    if (!r.ok) notes.unshift([`Closest match: no loop met every filter, and this one misses because ${r.misses.join(', and ') || 'of its distance'}.`, true]);
    $('notes').innerHTML = notes.map(([t, w]) => `<li class="${w ? 'w' : ''}">${esc(t)}</li>`).join('');
    $('dirs').innerHTML = r.dirs.map(d => `<li><b>${km(d.at)}</b><span>${esc(d.txt)} <small>(${Math.round(d.len)} m)</small></span></li>`).join('') +
      `<li><b>${km(r.len)}</b><span>Finish</span></li>`;
  }
  function crossText(c) {
    const at = ` at ${km(c.at)}`;
    if (c.kind === 'sig') return `Traffic-light crossing on ${c.road}${at}.`;
    if (c.kind === 'zeb') return `Zebra crossing on ${c.road}${at}.`;
    if (c.kind === 'mark') return `Marked crossing point on ${c.road}${at}. No zebra or lights, so wait for a gap.`;
    if (c.kind === 'fast') return `Crosses ${c.road} with no crossing point where traffic is fast${at}. Take care.`;
    return `Crosses ${c.road} with no crossing point${at}.`;
  }
  const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  // numbered list of every run for these filters; a tick marks ones already looked at
  function heading() {
    const r = results[idx];
    $('rTitle').textContent = r.name ? r.name.replace(/^\d+ /, '') : `Run ${idx + 1} of ${results.length}`;
    $('rSub').textContent = (r.name ? `Run ${idx + 1} of ${results.length} · ` : '') + `${km(r.len)} · about ${fmtT(r.len)}`;
    $('next').disabled = idx === results.length - 1;
  }
  function runList(follow) {
    $('runList').innerHTML = results.map((r, i) => {
      const was = seen.has(r.id) && i !== idx;
      return `<button type="button" class="rpill${i === idx ? ' cur' : ''}${was ? ' seen' : ''}" data-i="${i}" aria-label="Run ${i + 1}, ${km(r.len)}${was ? ', looked at' : ''}"${i === idx ? ' aria-current="true"' : ''}>${was ? '✓ ' : ''}${i + 1}</button>`;
    }).join('');
    const box = $('runList'), cur = box.querySelector('.cur');
    if (cur && follow) box.scrollTop += cur.getBoundingClientRect().top - box.getBoundingClientRect().top - 40; // keep the current run in view
    const nSeen = results.filter((r, i) => seen.has(r.id) && i !== idx).length;
    const n = results.length, s = n === 1 ? '' : 's';
    $('runKey').innerHTML = (filling ? `<i class="minispin" aria-hidden="true"></i>Finding more runs: ${n} so far` : `All ${n} different run${s} for these filters`) +
      (nSeen ? ` · ✓ = looked at` : '');
  }
  $('runList').addEventListener('click', e => { const b = e.target.closest('.rpill'); if (b) { idx = +b.dataset.i; render(); } });
  $('prev').onclick = () => { if (idx > 0) { idx--; render(); } };
  $('next').onclick = () => { if (idx < results.length - 1) { idx++; render(); } };
  $('gpx').onclick = () => {
    const r = results[idx], name = `Ripon ${km(r.len)} run`;
    const pts = r.coords.map(p => `<trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}"/>`).join('');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Ripon Run Finder" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${name}</name></metadata><trk><name>${name}</name><trkseg>${pts}</trkseg></trk></gpx>\n`;
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([xml], { type: 'application/gpx+xml' }));
    a.download = `ripon-${(r.len / 1000).toFixed(1)}km-run.gpx`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  };

  // ---------- follow this run: live position on the route, next turn and progress.
  // The location is only used here in the page; nothing is saved or sent.
  const folLayer = L.layerGroup().addTo(map);
  const RAD = Math.PI / 180, MPD = 6371000 * RAD; // metres per degree of latitude
  const fmtD = m => m < 1000 ? `${Math.max(0, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
  const clock = ms => { const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`; };
  let fol = null;

  function setTurn(main, sub, cls) {
    $('fTurn').textContent = main; $('fTurnDist').textContent = sub || '';
    $('fNext').className = 'fnext' + (cls ? ' ' + cls : '');
  }
  function say(t) {
    if (!$('fVoice').checked || !window.speechSynthesis) return;
    const u = new SpeechSynthesisUtterance(t); u.lang = 'en-GB'; speechSynthesis.cancel(); speechSynthesis.speak(u);
  }
  async function keepAwake() {
    try { if (fol && 'wakeLock' in navigator && !fol.lock) { fol.lock = await navigator.wakeLock.request('screen'); fol.lock.addEventListener('release', () => { if (fol) fol.lock = null; }); } } catch (e) {}
  }
  document.addEventListener('visibilitychange', () => { if (fol && document.visibilityState === 'visible') keepAwake(); });

  function startFollow() {
    const r = results[idx];
    if (!r) return;
    if (!('geolocation' in navigator) || !window.isSecureContext) { alert("This browser can't share your location with the page, so it can't follow the run."); return; }
    const kx = Math.cos(r.coords[0][0] * RAD) * MPD;
    fol = {
      r, kx, xy: r.coords.map(p => [p[1] * kx, p[0] * MPD]), prog: -1, t0: 0, auto: true, spoken: null, ll: null, finished: false, lock: null,
      done: L.polyline([], { color: '#16181d', weight: 5, opacity: 0.55, interactive: false }).addTo(folLayer), me: null, acc: null
    };
    document.body.classList.add('following');
    $('fNext').hidden = false; $('fBar').hidden = false; $('fCentre').hidden = true;
    $('fDone').textContent = '0.0 km'; $('fLeft').textContent = km(r.len); $('fTime').textContent = '0:00';
    setTurn('Finding your location…', 'Allow location if your phone asks');
    map.invalidateSize();
    fol.watch = navigator.geolocation.watchPosition(onFix, onFixErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
    fol.tick = setInterval(() => { if (fol && fol.t0 && !fol.finished) $('fTime').textContent = clock(Date.now() - fol.t0); }, 1000);
    keepAwake();
    if ($('fVoice').checked) say('Following the run.');
  }
  function stopFollow() {
    if (!fol) return;
    navigator.geolocation.clearWatch(fol.watch); clearInterval(fol.tick);
    if (fol.lock) fol.lock.release().catch(() => {});
    if (window.speechSynthesis) speechSynthesis.cancel();
    fol = null; folLayer.clearLayers();
    document.body.classList.remove('following');
    $('fNext').hidden = true; $('fBar').hidden = true;
    map.invalidateSize();
    if (results[idx]) map.fitBounds(L.latLngBounds(results[idx].coords).pad(0.08));
  }

  // Where on the route is this point? Among the stretches close to it, take the first one at or
  // after the progress so far, so out-and-back sections and the shared start and finish work.
  function match(ll) {
    const { xy, r } = fol, cum = r.cum, px = ll[1] * fol.kx, py = ll[0] * MPD, segs = [];
    let best = Infinity;
    for (let i = 0; i + 1 < xy.length; i++) {
      const ax = xy[i][0], ay = xy[i][1], dx = xy[i + 1][0] - ax, dy = xy[i + 1][1] - ay, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      segs.push({ d, a: cum[i] + t * (cum[i + 1] - cum[i]) });
      if (d < best) best = d;
    }
    const near = segs.filter(s => s.d <= (fol.prog < 0 ? best + 10 : Math.max(best + 15, 30)));
    const first = list => list.reduce((p, s) => s.a < p.a ? s : p);
    if (fol.prog < 0) return first(near);
    const ahead = near.filter(s => s.a >= fol.prog - 60);
    return ahead.length ? first(ahead) : near.reduce((p, s) => s.a > p.a ? s : p);
  }
  function distTo(ll, p) { return Math.hypot((ll[1] - p[1]) * fol.kx, (ll[0] - p[0]) * MPD); }

  function onFix(pos) {
    if (!fol) return;
    const c = pos.coords, ll = [c.latitude, c.longitude], r = fol.r;
    fol.ll = ll;
    if (!fol.me) {
      fol.acc = L.circle(ll, { radius: c.accuracy, color: '#1a73e8', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(folLayer);
      fol.me = L.circleMarker(ll, { radius: 9, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1, interactive: false }).addTo(folLayer);
    } else { fol.me.setLatLng(ll); fol.acc.setLatLng(ll).setRadius(c.accuracy); }
    if (fol.auto) map.setView(ll, Math.max(map.getZoom(), 16), { animate: true });
    if (fol.finished) return;

    const m = match(ll), offAt = Math.max(40, Math.min(c.accuracy || 0, 80));
    if (m.d > offAt) {
      if (fol.prog < 0) setTurn('Head to the start', `${fmtD(distTo(ll, r.coords[0]))} away`);
      else {
        setTurn('Off the route', `${fmtD(m.d)} from the pink line. Head back to it.`, 'off');
        if (fol.spoken !== 'off') { fol.spoken = 'off'; say('You are off the route.'); }
      }
      return;
    }
    if (fol.prog < 0) { fol.t0 = Date.now(); say('On the route. Off you go.'); }
    fol.prog = m.a;
    if (fol.spoken === 'off') fol.spoken = null;

    // the part already run, drawn darker
    const cum = r.cum; let i = 0;
    while (i + 1 < cum.length && cum[i + 1] <= m.a) i++;
    const f = i + 1 < cum.length ? (m.a - cum[i]) / Math.max(1e-6, cum[i + 1] - cum[i]) : 0;
    const tip = i + 1 < cum.length ? [r.coords[i][0] + f * (r.coords[i + 1][0] - r.coords[i][0]), r.coords[i][1] + f * (r.coords[i + 1][1] - r.coords[i][1])] : r.coords[i];
    fol.done.setLatLngs(r.coords.slice(0, i + 1).concat([tip]));

    const left = r.len - m.a;
    $('fDone').textContent = km(m.a); $('fLeft').textContent = km(left);
    if (left < 40 && m.a > 0.6 * r.len) {
      fol.finished = true;
      const t = clock(Date.now() - fol.t0);
      $('fTime').textContent = t; $('fLeft').textContent = '0.0 km'; $('fDone').textContent = km(r.len);
      setTurn('Finished!', `${km(r.len)} in ${t}`, 'fin'); say('Run finished. Well done.');
      return;
    }
    const nx = r.dirs.find((d, k) => k > 0 && d.at > m.a + 8);
    if (nx) {
      const togo = nx.at - m.a;
      setTurn(nx.txt, `in ${fmtD(togo)}`);
      if (togo <= 60 && fol.spoken !== nx) { fol.spoken = nx; say(`In ${fmtD(togo).replace(' m', ' metres')}, ${nx.txt}`); }
    } else setTurn('Carry on to the finish', `in ${fmtD(left)}`);
  }
  function onFixErr(e) {
    if (!fol) return;
    if (e.code === 1) setTurn('Location is blocked', 'Allow location for this website in your phone settings, then press Follow this run again.', 'off');
    else if (!fol.ll) setTurn('Still looking for your location…', 'This can take a minute outdoors.');
  }

  $('followBtn').onclick = startFollow;
  $('fStop').onclick = stopFollow;
  $('fCentre').onclick = () => { if (!fol) return; fol.auto = true; $('fCentre').hidden = true; if (fol.ll) map.setView(fol.ll, Math.max(map.getZoom(), 16)); };
  map.on('dragstart', () => { if (fol) { fol.auto = false; $('fCentre').hidden = false; } });
  document.addEventListener('keydown', e => { if (fol && e.key === 'Escape') stopFollow(); });
})();
